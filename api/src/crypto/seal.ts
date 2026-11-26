import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { getTableName, type Column } from 'drizzle-orm';

/**
 * AES-256-GCM sealing, for the secrets this deployment holds at rest (the list
 * is `SealService`'s): sealed into the database, opened only to sign, to answer
 * a manifest or to check a bearer — so a reader of the tables has ciphertext,
 * and the key is a file Postgres never sees.
 *
 * Sealed rather than hashed even for the bearers a node presents, because each
 * one must also be handed back whole in that node's manifest, which a hash
 * could not reproduce.
 *
 * GCM rather than CBC: the tag authenticates the ciphertext, so a tampered value
 * fails to open rather than decrypting to something plausible. And it
 * authenticates where the value belongs: each is sealed with its place -- the
 * table, the column and the row's own unchanging key (`sealedAt`) -- as GCM's
 * associated data, so a value copied into another row, or another column, does
 * not open there either: one node's compartments cannot be moved onto another,
 * nor a realm's root seed under another realm. A fresh 96-bit
 * IV per seal, which is what GCM requires — reusing one under the same key
 * loses both confidentiality and authenticity, so it is generated and never
 * derived.
 *
 * AES-GCM runs inside the validated provider on the FIPS base, so this adds
 * nothing to the exception register — see docs/fips.md.
 */

/**
 * A sealed value, as stored.
 *
 * `v` is the key version, carried so that a value sealed under an older key is
 * recognisable rather than merely undecryptable. Rotation is not implemented —
 * what this buys today is that the failure names the reason.
 */
export interface Sealed {
  v: number;
  iv: string;
  tag: string;
  ct: string;
}

export interface SealKey {
  key: Buffer;
  version: number;
}

/**
 * Reads a base64 key and refuses anything that is not 32 bytes.
 *
 * Checked at boot rather than at first use: a short key is a configuration
 * mistake, and finding it when the first realm is created — after the operator
 * has left the deployment believing it healthy — is the worse moment.
 */
export function toSealKey(base64: string, version: number): SealKey {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) {
    throw new Error(
      `SEAL_KEY_FILE must decode to 32 bytes, got ${key.length}. setup.sh generates one; by hand: openssl rand -base64 32`,
    );
  }

  return { key, version };
}

/**
 * Where a sealed value belongs: its column, the schema's own, which names its
 * table and itself in SQL (`<table>.<column>`), and the key that names its row
 * for good (a realm's ID, a node's AnchorID, ...), never one a row can change.
 * Sealed as GCM's associated data, so the value opens only there. The one
 * place helper: every seal and every open names its column here, the schema's
 * own, so the two cannot spell its place apart.
 */
export function sealedAt(column: Column, row: string): string {
  return `${getTableName(column.table)}.${column.name}/${row}`;
}

export function seal(
  plaintext: Buffer,
  { key, version }: SealKey,
  at: string,
): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(at, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  return {
    v: version,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

export function unseal(
  sealed: Sealed,
  { key, version }: SealKey,
  at: string,
): Buffer {
  if (sealed.v !== version) {
    throw new Error(
      `Value was sealed with key version ${sealed.v}; this instance holds version ${version}`,
    );
  }

  // The tag's whole length, required: without it a tag cut short to as few as
  // four bytes still opens a value, which is a forgery's work cut to match.
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(sealed.iv, 'base64'),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(at, 'utf8'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));

  return Buffer.concat([
    decipher.update(Buffer.from(sealed.ct, 'base64')),
    decipher.final(),
  ]);
}

/** GCM's full tag. */
const TAG_BYTES = 16;
