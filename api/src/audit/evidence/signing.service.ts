import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { desc, isNull } from 'drizzle-orm';

import { sealedAt } from '../../crypto/seal';
import { SealService } from '../../crypto/seal.service';
import { DRIZZLE, type Database } from '../../database/database.module';
import {
  signingKeys,
  type PackSignature,
  type SigningAlgorithm,
  type SigningKeyRow,
} from '../../database/schema';

/** A signing key as anyone reading the audit area sees it: never the private half. */
export interface SigningKeyView {
  id: string;
  algorithm: SigningAlgorithm;
  publicPem: string;
  createdAt: string;
  retiredAt: string | null;
}

/**
 * Whether this runtime makes and uses ML-DSA-87 keys: Node on OpenSSL 3.5 or
 * later does; the FIPS base, whose validated provider has no ML-DSA, does not,
 * and its packs carry the ECDSA signature alone.
 */
export function hasMlDsa(): boolean {
  try {
    generateKeyPairSync('ml-dsa-87');
    return true;
  } catch {
    return false;
  }
}

/** SHA-256 of the key's SPKI DER, hex: the key's id, and what an auditor compares. */
export function fingerprint(publicKey: KeyObject): string {
  return createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
}

/**
 * Signs evidence-pack manifests: the exact bytes, nothing canonicalised.
 *
 * - **ES384**, ECDSA on P-384 over SHA-384, DER-encoded, which
 *   `openssl dgst -sha384 -verify key.pem -signature sig manifest.json` checks.
 * - **ML-DSA-87** alongside, where the runtime has it, which
 *   `openssl pkeyutl -verify -pubin -inkey key.pem -rawin -in manifest.json
 *   -sigfile sig` checks on OpenSSL 3.5 or later.
 *
 * Keys are made at first boot and their private halves sealed. Rotating
 * retires the keys in use and makes new ones; a retired key stays listed, so a
 * pack it signed can still be checked by its fingerprint.
 */
@Injectable()
export class SigningService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SigningService.name);
  readonly algorithms: SigningAlgorithm[] = hasMlDsa()
    ? ['ES384', 'ML-DSA-87']
    : ['ES384'];

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly seal: SealService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ensureKeys();
    if (!this.algorithms.includes('ML-DSA-87')) {
      this.logger.warn(
        'This runtime has no ML-DSA: evidence packs carry the ECDSA P-384 signature alone.',
      );
    }
  }

  /**
   * A key in use for every algorithm this runtime signs with, given the keys
   * in use (read here when not). Answers whether it made one.
   */
  async ensureKeys(
    held?: SigningKeyRow[],
    db: Pick<Database, 'select' | 'insert'> = this.db,
  ): Promise<boolean> {
    const inUse = held ?? (await this.inUse(db));
    let made = false;
    for (const algorithm of this.algorithms) {
      if (inUse.some((k) => k.algorithm === algorithm)) continue;
      const { publicKey, privateKey } =
        algorithm === 'ES384'
          ? generateKeyPairSync('ec', { namedCurve: 'P-384' })
          : generateKeyPairSync('ml-dsa-87');
      const id = fingerprint(publicKey);
      // Two API starts racing: the unique index keeps one, and the loser's key
      // was never used.
      await db
        .insert(signingKeys)
        .values({
          id,
          algorithm,
          publicPem: publicKey.export({
            type: 'spki',
            format: 'pem',
          }) as string,
          privateKey: this.seal.seal(
            privateKey.export({ type: 'pkcs8', format: 'der' }),
            sealedAt(signingKeys.privateKey, id),
          ),
        })
        .onConflictDoNothing();
      this.logger.log(`Made the ${algorithm} evidence signing key ${id}`);
      made = true;
    }
    return made;
  }

  /**
   * The keys in use, one for each algorithm this runtime signs with, made
   * where one is missing: one read when they are all there, as they are once
   * the API has started. Read once for a pack: the keys its manifest names
   * are the ones `sign` is handed, so a rotation part way through cannot have
   * the manifest name one key while another signs it.
   */
  async current(): Promise<SigningKeyRow[]> {
    let rows = await this.inUse();
    // Made, or a racing start's kept instead: read again for the one stored.
    if (await this.ensureKeys(rows)) rows = await this.inUse();
    return this.algorithms.map((algorithm) => {
      const key = rows.find((r) => r.algorithm === algorithm);
      if (!key) throw new Error(`No ${algorithm} signing key`);
      return key;
    });
  }

  /** Signs `bytes` with each of `keys`, as `current` answered them. */
  sign(bytes: Buffer, keys: SigningKeyRow[]): PackSignature[] {
    const out: PackSignature[] = [];
    for (const key of keys) {
      const { algorithm } = key;
      const privateKey = createPrivateKey({
        key: this.seal.open(
          key.privateKey,
          sealedAt(signingKeys.privateKey, key.id),
        ),
        format: 'der',
        type: 'pkcs8',
      });
      const signature =
        algorithm === 'ES384'
          ? sign('sha384', bytes, { key: privateKey, dsaEncoding: 'der' })
          : sign(null, bytes, privateKey);
      out.push({
        algorithm,
        keyId: key.id,
        signature: signature.toString('base64'),
      });
    }
    return out;
  }

  /** Every key, newest first, retired ones included: the public halves. */
  async keys(): Promise<SigningKeyView[]> {
    const rows = await this.db
      .select()
      .from(signingKeys)
      .orderBy(desc(signingKeys.createdAt));
    return rows.map(toView);
  }

  /** Retires every key in use and makes new ones atomically. Answers the keys in use after. */
  async rotate(by: {
    subject: string;
    username?: string | null;
  }): Promise<SigningKeyView[]> {
    const active = await this.db.transaction(async (tx) => {
      await tx
        .update(signingKeys)
        .set({ retiredAt: new Date(), retiredBy: by.subject })
        .where(isNull(signingKeys.retiredAt));
      await this.ensureKeys([], tx);
      return this.inUse(tx);
    });
    this.logger.warn(
      `Evidence signing keys rotated by ${by.username ?? by.subject}`,
    );
    return active
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(toView);
  }

  /** Every key in use: at most one an algorithm, as the unique index holds it. */
  private inUse(
    db: Pick<Database, 'select'> = this.db,
  ): Promise<SigningKeyRow[]> {
    return db.select().from(signingKeys).where(isNull(signingKeys.retiredAt));
  }
}

function toView(row: SigningKeyRow): SigningKeyView {
  return {
    id: row.id,
    algorithm: row.algorithm,
    publicPem: row.publicPem,
    createdAt: row.createdAt.toISOString(),
    retiredAt: row.retiredAt?.toISOString() ?? null,
  };
}

/** Whether a public PEM checks `signature` over `bytes`: for specs and the system suite. */
export function verifies(
  algorithm: SigningAlgorithm,
  publicPem: string,
  bytes: Buffer,
  signature: Buffer,
): boolean {
  const key = createPublicKey(publicPem);
  return algorithm === 'ES384'
    ? verify('sha384', bytes, { key, dsaEncoding: 'der' }, signature)
    : verify(null, bytes, key, signature);
}
