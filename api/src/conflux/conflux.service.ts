import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { createUser, encodeUser, fmtCreds, fromSeed } from '@nats-io/jwt';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import veilnetConfig from '../config/veilnet.config';
import { DRIZZLE, type Database } from '../database/database.module';
import { confluxes, realms } from '../database/schema';
import { RealmService, type Realm } from '../realm/realm.service';
import {
  encodeConfluxBundle,
  type ConfluxBundle,
  type ConfluxBundleKind,
} from './conflux.bundle';
import { confluxSubject, inboxPrefix, realmSubject } from './conflux.subjects';

/**
 * Confluxes — the clients of this guardian's fabric, one per machine.
 *
 * A conflux belongs to exactly one realm, holds one address out of that realm's
 * range, and carries two things unique to it: a token, and a NATS user. Both
 * are minted here, handed over once in a bundle, and never reproducible.
 *
 * **Nothing durable is issued to NATS.** The token is a secret this service
 * hashes; the NATS user grants nothing on its own. What a conflux actually
 * connects with is a user JWT that `TransmatService` signs per connection,
 * after resolving the token against this table — so revoking is a row, and no
 * credential anywhere has to be rotated, expired, or listed.
 *
 * **The token works on both paths.** Connected to this deployment's own leaf
 * node it is resolved by the local callout; connected straight to the traveller
 * it is resolved by the traveller-facing one. Both land in the same account, so
 * the two are one fabric.
 */

export type ConfluxStatus = 'active' | 'revoked';

export interface Conflux {
  id: string;
  realmId: string;
  name: string;
  description: string;
  /** The address it holds in its realm. Kept after revocation, as a record. */
  address: string;
  /** Public half only. The seed left in the bundle and nowhere else. */
  natsUserPublicKey: string;
  status: ConfluxStatus;
  issuedBy: string;
  issuedAt: Date;
  revokedBy: string | null;
  revokedAt: Date | null;
  lastAdmittedAt: Date | null;
}

/** The issue response: the record, plus the only copies of its bundles. */
export interface IssuedConflux extends Conflux {
  bundles: {
    /**
     * For connecting to this deployment's own leaf node. Null only when the
     * deployment has not published an address for that node — see
     * `VeilnetConfig.nodePublicUrl`.
     */
    guardian: string | null;
    /**
     * For connecting straight to the traveller. Null when this deployment does
     * not relay, because there is then no such path to describe.
     */
    traveller: string | null;
  };
}

/**
 * `host(address)` rather than the column, so an address reads back as
 * `10.42.0.1` rather than `10.42.0.1/32`. The mask belongs to the realm, and
 * repeating it per row invites a client to believe its own is meaningful.
 */
const ADDRESS = sql<string>`host(${confluxes.address})`.as('address');

const UNIQUE_VIOLATION = '23505';

/** Drizzle wraps driver errors, so the Postgres code may be one level down. */
function pgErrorCode(err: unknown): string | undefined {
  const direct = (err as { code?: string }).code;
  if (typeof direct === 'string') return direct;

  return (err as { cause?: { code?: string } }).cause?.code;
}

/** The columns every read returns, with the address projected. */
const selection = {
  id: confluxes.id,
  realmId: confluxes.realmId,
  name: confluxes.name,
  description: confluxes.description,
  address: ADDRESS,
  natsUserPublicKey: confluxes.natsUserPublicKey,
  status: confluxes.status,
  issuedBy: confluxes.issuedBy,
  issuedAt: confluxes.issuedAt,
  revokedBy: confluxes.revokedBy,
  revokedAt: confluxes.revokedAt,
  lastAdmittedAt: confluxes.lastAdmittedAt,
};

function toConflux(row: Record<string, unknown>): Conflux {
  return { ...(row as unknown as Conflux) };
}

@Injectable()
export class ConfluxService {
  private readonly logger = new Logger(ConfluxService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(veilnetConfig.KEY)
    private readonly config: ConfigType<typeof veilnetConfig>,
    private readonly realms: RealmService,
  ) {}

  /**
   * Issues a conflux into a realm and returns its bundles.
   *
   * The insert runs in a transaction with the realm row locked, because the
   * address has to be chosen against a set that cannot change underneath it —
   * see `RealmService.lockForAllocation`. Everything expensive happens before
   * the transaction opens; the lock is held for one query and one insert.
   *
   * **Every call mints a new conflux and there is no re-issue.** The token, the
   * NATS user seed and both bundles exist in this response and nowhere else.
   * Replacing a client's enrolment is a rotation: issue a second, install it,
   * then revoke the first.
   */
  async issue(
    realmId: string,
    name: string,
    description: string,
    issuedBy: string,
  ): Promise<IssuedConflux> {
    const bundle = this.requireBundle();

    // 256 bits of CSPRNG output. base64url so the token survives being carried
    // in a URL, a header, or a NATS connect option without escaping.
    const secret = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(secret, 'utf8').digest('hex');

    // This conflux's own NATS user, minted against the entry account the
    // traveller gave this guardian. The seed goes into the bundle and is not
    // kept; only the public half is stored, which is all the callout needs to
    // recognise the connection later.
    const keyPair = createUser();
    const natsUserPublicKey = keyPair.getPublicKey();
    const userJwt = await encodeUser(
      name,
      natsUserPublicKey,
      fromSeed(new TextEncoder().encode(bundle.conflux.responseSigningSeed)),
      // Required, and its absence is silent: signed by a *signing* key, a user
      // that names no account cannot be routed to one, and the traveller
      // refuses it before asking anybody.
      { issuer_account: bundle.conflux.entryAccountPublicKey },
      {},
    );
    const creds = new TextDecoder().decode(fmtCreds(userJwt, keyPair));
    keyPair.clear();

    let realm: Realm;
    let conflux: Conflux;

    try {
      ({ realm, conflux } = await this.db.transaction(async (tx) => {
        const locked = await this.realms.lockForAllocation(tx, realmId);
        const address = await this.allocateAddress(tx, locked);

        const [row] = await tx
          .insert(confluxes)
          .values({
            realmId,
            name,
            description,
            address,
            tokenHash,
            natsUserPublicKey,
            issuedBy,
          })
          .returning(selection);

        return { realm: locked, conflux: toConflux(row) };
      }));
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        // The name index is partial, so this can only be a clash with an
        // *active* conflux — worth saying, because "that name is taken" is
        // confusing when the operator can see a revoked one by that name.
        throw new ConflictException(
          `This realm already has an active conflux named "${name}"`,
        );
      }
      throw err;
    }

    const token = `${conflux.id}.${secret}`;

    return {
      ...conflux,
      bundles: {
        guardian: this.guardianServers().length
          ? encodeConfluxBundle(
              this.buildBundle('guardian', realm, conflux, token, null),
            )
          : null,
        traveller: this.travellerServers().length
          ? encodeConfluxBundle(
              this.buildBundle('traveller', realm, conflux, token, creds),
            )
          : null,
      },
    };
  }

  /**
   * The lowest free address in the realm, computed by Postgres.
   *
   * Gap-filling rather than sequential: a revoked conflux frees its address,
   * and a realm that only ever counted upwards would exhaust a small range that
   * is mostly empty.
   *
   * The candidate set is "the first host address, plus one past each address
   * already taken" — which is where a gap can begin, and is the size of the
   * *used* set rather than of the range. A /16 holding four confluxes considers
   * five candidates, not sixty-five thousand, so this stays cheap on a range
   * far too large to enumerate.
   *
   * Runs against the locked realm, so what it sees cannot change before the
   * insert that uses it.
   */
  private async allocateAddress(
    tx: Pick<Database, 'execute'>,
    realm: Realm,
  ): Promise<string> {
    // Everything below is in *host* space -- `host(x)::inet`, so /32 for IPv4
    // and /128 for IPv6. That normalisation is load-bearing twice over, and
    // both failures are silent:
    //
    //   - `network('10.42.0.0/24') + 1` is `10.42.0.1/24`, whose network is the
    //     realm itself, so `<<` ("is contained by", strictly) reports false and
    //     the realm looks full while empty.
    //   - inet equality compares the mask too, so a `/24` candidate never
    //     matches a stored `/32` address and every gap check passes.
    const { rows } = await tx.execute<{ address: string }>(sql`
      WITH net AS (SELECT ${realm.cidr}::cidr AS net),
      used AS (
        SELECT address FROM ${confluxes}
         WHERE realm_id = ${realm.id} AND status = 'active'
      ),
      candidates AS (
        -- The network address itself is never handed out.
        SELECT (host(network((SELECT net FROM net)))::inet + 1) AS addr
        UNION ALL
        SELECT (address + 1) FROM used
      )
      SELECT host(c.addr) AS address
        FROM candidates c, net
       WHERE c.addr << net.net
         -- The broadcast address is excluded for IPv4 only; IPv6 has no such
         -- concept and its last address is an ordinary host.
         AND (family(net.net) = 6 OR c.addr < host(broadcast(net.net))::inet)
         AND NOT EXISTS (SELECT 1 FROM used u WHERE u.address = c.addr)
       ORDER BY c.addr
       LIMIT 1
    `);

    const address = rows[0]?.address;
    if (!address) {
      throw new ConflictException(
        `Realm "${realm.name}" is full: every address in ${realm.cidr} is allocated. Revoke a conflux to free one, or create a realm with a larger range.`,
      );
    }

    return address;
  }

  /** Newest first. Revoked confluxes are included — the row is the record. */
  async findAll(realmId: string, status?: ConfluxStatus): Promise<Conflux[]> {
    const rows = await this.db
      .select(selection)
      .from(confluxes)
      .where(
        status
          ? and(eq(confluxes.realmId, realmId), eq(confluxes.status, status))
          : eq(confluxes.realmId, realmId),
      )
      .orderBy(desc(confluxes.issuedAt));

    return rows.map(toConflux);
  }

  /**
   * Scoped by realm, not just by id.
   *
   * The id alone would find the row, and that is exactly why it is not what is
   * asked: a caller who reached this through the wrong realm should be told the
   * conflux is not there rather than handed it.
   */
  async findOne(realmId: string, id: string): Promise<Conflux> {
    const [row] = await this.db
      .select(selection)
      .from(confluxes)
      .where(and(eq(confluxes.id, id), eq(confluxes.realmId, realmId)));

    if (!row) throw new NotFoundException('Conflux not found');

    return toConflux(row);
  }

  /**
   * Revokes one conflux, leaving every other one connected.
   *
   * **Its address is freed immediately** — the uniqueness index covers active
   * rows only — while the row keeps saying which address it held. A revoked
   * conflux is gone, and holding its address would exhaust a small realm over
   * time; the record is what remains.
   *
   * It does not drop a live connection. Authorization is asked when a
   * connection opens, so a revoked conflux stays attached until its user JWT
   * expires and it comes back through the callout — bounded by
   * `confluxAuthTtlSeconds`.
   */
  async revoke(
    realmId: string,
    id: string,
    revokedBy: string,
  ): Promise<Conflux> {
    const rows = await this.db
      .update(confluxes)
      .set({ status: 'revoked', revokedAt: new Date(), revokedBy })
      .where(
        and(
          eq(confluxes.id, id),
          eq(confluxes.realmId, realmId),
          eq(confluxes.status, 'active'),
        ),
      )
      .returning(selection);

    if (rows.length === 0) {
      // Distinguishes "no such conflux" from "already revoked": the second is
      // not something the operator needs to act on, and a 404 would send them
      // looking for a row that is right there.
      const existing = await this.findOne(realmId, id);
      throw new ConflictException(
        `Conflux "${existing.name}" is already revoked`,
      );
    }

    return toConflux(rows[0]);
  }

  /**
   * Resolves a presented token to the conflux it names, or null.
   *
   * **The hot path of the callout**, so it is one read by primary key rather
   * than a scan. The id half says which row to read and is not a secret; the
   * secret half proves the caller holds the credential, compared in constant
   * time so a caller cannot learn a token by measuring how long a wrong guess
   * takes to be refused.
   *
   * A revoked conflux, and one whose realm has been archived, both resolve to
   * null here rather than being filtered by the caller — so there is one place
   * a token is judged.
   */
  async resolveToken(token: string | undefined): Promise<Conflux | null> {
    if (!token) return null;

    const separator = token.indexOf('.');
    if (separator <= 0) return null;

    const id = token.slice(0, separator);
    const secret = token.slice(separator + 1);
    if (!secret) return null;

    // A malformed id would make Postgres raise on the uuid cast rather than
    // return no rows, and an unauthenticated caller must not be able to turn a
    // guess into an exception inside the callout loop.
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      return null;
    }

    const [row] = await this.db
      .select({
        ...selection,
        tokenHash: confluxes.tokenHash,
        realmStatus: realms.status,
      })
      .from(confluxes)
      .innerJoin(realms, eq(realms.id, confluxes.realmId))
      .where(eq(confluxes.id, id));

    if (!row) return null;
    if (row.status !== 'active') return null;
    // Archiving a realm requires its confluxes to be revoked first, so this is
    // belt and braces — but it is the check that means an archived realm can
    // never be a way back in.
    if (row.realmStatus !== 'active') return null;

    const presented = createHash('sha256').update(secret, 'utf8').digest('hex');
    // Both are hex SHA-256 digests, so the lengths always match — but
    // timingSafeEqual throws rather than returning false on a mismatch, and a
    // corrupt row must not take the callout loop down.
    const a = Buffer.from(presented, 'utf8');
    const b = Buffer.from(row.tokenHash, 'utf8');
    if (a.length !== b.length) return null;
    if (!timingSafeEqual(a, b)) return null;

    return toConflux(row);
  }

  /**
   * Records that a conflux was just admitted.
   *
   * Best effort and deliberately not awaited by the callout: this is
   * operational telemetry, and a database hiccup should not turn into a refused
   * connection. One write per admission, which the auth TTL bounds — a client
   * that stays up comes back through the callout only when its JWT expires.
   */
  markAdmitted(id: string): void {
    this.db
      .update(confluxes)
      .set({ lastAdmittedAt: new Date() })
      .where(eq(confluxes.id, id))
      .catch((err: Error) => {
        this.logger.warn(
          `Could not record admission for ${id}: ${err.message}`,
        );
      });
  }

  // ==========================================================================
  // bundles
  // ==========================================================================

  private requireBundle() {
    const bundle = this.config.bundle;
    if (!bundle) {
      throw new ServiceUnavailableException(
        'This Guardian is not enrolled in VeilNet. Re-run setup.sh with --bundle.',
      );
    }
    return bundle;
  }

  /**
   * Where a conflux reaches this deployment's own leaf node.
   *
   * Configured rather than derived: `nats://nats:4222` is how the API reaches it
   * across the compose network, and a client outside the stack cannot resolve
   * that name.
   */
  private guardianServers(): string[] {
    return this.config.nodePublicUrl ? [this.config.nodePublicUrl] : [];
  }

  /** Empty when this deployment does not relay, so there is no direct path. */
  private travellerServers(): string[] {
    const bundle = this.config.bundle;
    if (!bundle || bundle.guardian.tier !== 'relay') return [];

    return this.config.travellerUrl ? [this.config.travellerUrl] : [];
  }

  private buildBundle(
    kind: ConfluxBundleKind,
    realm: Realm,
    conflux: Conflux,
    token: string,
    creds: string | null,
  ): ConfluxBundle {
    const bundle = this.requireBundle();

    return {
      formatVersion: 1,
      kind,
      guardian: { id: bundle.guardian.id, name: bundle.guardian.name },
      realm: { id: realm.id, name: realm.name, cidr: realm.cidr },
      conflux: {
        id: conflux.id,
        name: conflux.name,
        address: conflux.address,
      },
      nats: {
        servers:
          kind === 'guardian'
            ? this.guardianServers()
            : this.travellerServers(),
        // Identical on both kinds. The two paths differ in what they accept at
        // the door, not in what the fabric behind it is called.
        subjects: {
          realm: realmSubject(realm.id),
          conflux: confluxSubject(realm.id, conflux.id),
          confluxPrefix: `${realmSubject(realm.id)}.conflux.`,
          inboxPrefix: inboxPrefix(conflux.id),
        },
        token,
        // Config mode has no account JWTs, so a credential presented to the
        // local node is refused rather than ignored.
        creds: kind === 'guardian' ? null : creds,
        // The local listener is plaintext on the deployment's own network; the
        // traveller's is TLS against a CA in no root store.
        ca: kind === 'guardian' ? null : bundle.server.ca,
      },
      issuedAt: new Date().toISOString(),
    };
  }
}
