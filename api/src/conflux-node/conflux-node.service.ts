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
import { and, desc, eq } from 'drizzle-orm';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import guardianConfig from '../config/guardian.config';
import type { Conflux } from '../conflux/conflux.service';
import { DRIZZLE, type Database } from '../database/database.module';
import { confluxNodes, confluxes, realms } from '../database/schema';
import { RealmService, type Realm } from '../realm/realm.service';
import {
  encodeConfluxNodeCredentials,
  type ConfluxNodeCredentials,
  type ConfluxNodeCredentialsKind,
} from './conflux-node.credentials';
import {
  inboxPrefix,
  nodeSubject,
  realmSubject,
} from './conflux-node.subjects';

/**
 * Conflux nodes — the machines holding a conflux's address.
 *
 * **Many nodes may share one address**, exactly as many guardian nodes share
 * one guardian account at the traveller. Each holds two things unique to it: a
 * token, and a NATS user. Both are minted here, handed over once in its
 * credentials, and never reproducible.
 *
 * **Nothing durable is issued to NATS.** The token is a secret this service
 * hashes; the NATS user grants nothing on its own. What a node actually
 * connects with is a user JWT that `TransmatService` signs per connection,
 * after resolving the token against this table — so revoking is a row, and no
 * credential anywhere has to be rotated, expired, or listed.
 *
 * **The token works on both paths.** Connected to this deployment's own leaf
 * node it is resolved by the local callout; connected straight to the traveller
 * it is resolved by the traveller-facing one. Both land in the same account, so
 * the two are one fabric.
 */

export type ConfluxNodeStatus = 'active' | 'revoked';

export interface ConfluxNode {
  id: string;
  confluxId: string;
  name: string;
  description: string;
  /** Public half only. The seed left in the credentials and nowhere else. */
  natsUserPublicKey: string;
  status: ConfluxNodeStatus;
  issuedBy: string;
  issuedAt: Date;
  revokedBy: string | null;
  revokedAt: Date | null;
  lastAdmittedAt: Date | null;
}

/**
 * What the callout needs to answer for a connection: the machine, and the realm
 * whose subject scheme its permissions are built from.
 */
export interface ResolvedConfluxNode extends ConfluxNode {
  realmId: string;
  /** The address its conflux holds. Carried for logging and telemetry only. */
  address: string;
}

/** The issue response: the record, plus the only copies of its credentials. */
export interface IssuedConfluxNode extends ConfluxNode {
  credentials: {
    /**
     * For connecting to this deployment's own leaf node. Null only when the
     * deployment has not published an address for that node — see
     * `GuardianConfig.nodePublicUrl`.
     */
    guardian: string | null;
    /**
     * For connecting straight to the traveller. Null when this deployment does
     * not relay, because there is then no such path to describe.
     */
    traveller: string | null;
  };
}

const UNIQUE_VIOLATION = '23505';

/** Drizzle wraps driver errors, so the Postgres code may be one level down. */
function pgErrorCode(err: unknown): string | undefined {
  const direct = (err as { code?: string }).code;
  if (typeof direct === 'string') return direct;

  return (err as { cause?: { code?: string } }).cause?.code;
}

const selection = {
  id: confluxNodes.id,
  confluxId: confluxNodes.confluxId,
  name: confluxNodes.name,
  description: confluxNodes.description,
  natsUserPublicKey: confluxNodes.natsUserPublicKey,
  status: confluxNodes.status,
  issuedBy: confluxNodes.issuedBy,
  issuedAt: confluxNodes.issuedAt,
  revokedBy: confluxNodes.revokedBy,
  revokedAt: confluxNodes.revokedAt,
  lastAdmittedAt: confluxNodes.lastAdmittedAt,
};

function toNode(row: Record<string, unknown>): ConfluxNode {
  return { ...(row as unknown as ConfluxNode) };
}

@Injectable()
export class ConfluxNodeService {
  private readonly logger = new Logger(ConfluxNodeService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(guardianConfig.KEY)
    private readonly config: ConfigType<typeof guardianConfig>,
    private readonly realms: RealmService,
  ) {}

  /**
   * Enrols one machine against a conflux and returns its credentials.
   *
   * **Every call mints a new node and there is no re-issue.** The token, the
   * NATS user seed and both credentials exist in this response and nowhere
   * else.
   * Replacing a machine's enrolment is a rotation: enrol a second, install it,
   * then revoke the first — and because the address belongs to the conflux
   * rather than to the node, that rotation never disturbs the address or the
   * siblings holding it.
   */
  async issue(
    realm: Realm,
    conflux: Conflux,
    name: string,
    description: string,
    issuedBy: string,
  ): Promise<IssuedConfluxNode> {
    const credential = this.requireCredential();

    // 256 bits of CSPRNG output. base64url so the token survives being carried
    // in a URL, a header, or a NATS connect option without escaping.
    const secret = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(secret, 'utf8').digest('hex');

    // This node's own NATS user, minted against the entry account the traveller
    // gave this guardian. The seed goes into the credentials and is not kept;
    // only
    // the public half is stored, which is all the callout needs to recognise
    // the connection later.
    const keyPair = createUser();
    const natsUserPublicKey = keyPair.getPublicKey();
    const userJwt = await encodeUser(
      name,
      natsUserPublicKey,
      fromSeed(
        new TextEncoder().encode(credential.conflux.responseSigningSeed),
      ),
      // Required, and its absence is silent: signed by a *signing* key, a user
      // that names no account cannot be routed to one, and the traveller
      // refuses it before asking anybody.
      { issuer_account: credential.conflux.entryAccountPublicKey },
      {},
    );
    const creds = new TextDecoder().decode(fmtCreds(userJwt, keyPair));
    keyPair.clear();

    let node: ConfluxNode;
    try {
      const [row] = await this.db
        .insert(confluxNodes)
        .values({
          confluxId: conflux.id,
          name,
          description,
          tokenHash,
          natsUserPublicKey,
          issuedBy,
        })
        .returning(selection);
      node = toNode(row);
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new ConflictException(
          `Conflux "${conflux.name}" already has an active node named "${name}"`,
        );
      }
      throw err;
    }

    const token = `${node.id}.${secret}`;
    // Read once and used for both kinds: it is the realm's, not the node's, and
    // every node in the realm is handed the same value.
    const realmSecret = (await this.realms.secretFor(realm)).toString('base64');

    return {
      ...node,
      credentials: {
        guardian: this.guardianServers().length
          ? encodeConfluxNodeCredentials(
              this.build(
                'guardian',
                realm,
                realmSecret,
                conflux,
                node,
                token,
                null,
              ),
            )
          : null,
        traveller: this.travellerServers().length
          ? encodeConfluxNodeCredentials(
              this.build(
                'traveller',
                realm,
                realmSecret,
                conflux,
                node,
                token,
                creds,
              ),
            )
          : null,
      },
    };
  }

  /** Newest first. Revoked nodes are included — the row is the record. */
  async findAll(
    confluxId: string,
    status?: ConfluxNodeStatus,
  ): Promise<ConfluxNode[]> {
    const rows = await this.db
      .select(selection)
      .from(confluxNodes)
      .where(
        status
          ? and(
              eq(confluxNodes.confluxId, confluxId),
              eq(confluxNodes.status, status),
            )
          : eq(confluxNodes.confluxId, confluxId),
      )
      .orderBy(desc(confluxNodes.issuedAt));

    return rows.map(toNode);
  }

  /**
   * Scoped by conflux, not just by id — a caller who reached this through the
   * wrong conflux should be told the node is not there rather than handed it.
   */
  async findOne(confluxId: string, id: string): Promise<ConfluxNode> {
    const [row] = await this.db
      .select(selection)
      .from(confluxNodes)
      .where(
        and(eq(confluxNodes.id, id), eq(confluxNodes.confluxId, confluxId)),
      );

    if (!row) throw new NotFoundException('Conflux node not found');

    return toNode(row);
  }

  /**
   * Revokes one machine, leaving its siblings — and the address — alone.
   *
   * That is the whole reason for the split: a stolen box costs you that node,
   * not the conflux and not the other machines holding the same address.
   *
   * It does not drop a live connection. Authorization is asked when a
   * connection opens, so a revoked node stays attached until its user JWT
   * expires and it comes back through the callout.
   */
  async revoke(
    confluxId: string,
    id: string,
    revokedBy: string,
  ): Promise<ConfluxNode> {
    const rows = await this.db
      .update(confluxNodes)
      .set({ status: 'revoked', revokedAt: new Date(), revokedBy })
      .where(
        and(
          eq(confluxNodes.id, id),
          eq(confluxNodes.confluxId, confluxId),
          eq(confluxNodes.status, 'active'),
        ),
      )
      .returning(selection);

    if (rows.length === 0) {
      const existing = await this.findOne(confluxId, id);
      throw new ConflictException(
        `Conflux node "${existing.name}" is already revoked`,
      );
    }

    return toNode(rows[0]);
  }

  /**
   * Resolves a presented token to the node it names, or null.
   *
   * **The hot path of the callout**, so it is one read by primary key rather
   * than a scan. The id half says which row to read and is not a secret; the
   * secret half proves the caller holds the credential, compared in constant
   * time so a caller cannot learn a token by measuring how long a wrong guess
   * takes to be refused.
   *
   * A revoked node, a revoked conflux and an archived realm all resolve to null
   * here rather than being filtered by the caller — so there is one place a
   * token is judged, and revoking an address really does stop its machines.
   */
  async resolveToken(
    token: string | undefined,
  ): Promise<ResolvedConfluxNode | null> {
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
        tokenHash: confluxNodes.tokenHash,
        realmId: confluxes.realmId,
        address: confluxes.address,
        confluxStatus: confluxes.status,
        realmStatus: realms.status,
      })
      .from(confluxNodes)
      .innerJoin(confluxes, eq(confluxes.id, confluxNodes.confluxId))
      .innerJoin(realms, eq(realms.id, confluxes.realmId))
      .where(eq(confluxNodes.id, id));

    if (!row) return null;
    if (row.status !== 'active') return null;
    if (row.confluxStatus !== 'active') return null;
    if (row.realmStatus !== 'active') return null;

    const presented = createHash('sha256').update(secret, 'utf8').digest('hex');
    // Both are hex SHA-256 digests, so the lengths always match — but
    // timingSafeEqual throws rather than returning false on a mismatch, and a
    // corrupt row must not take the callout loop down.
    const a = Buffer.from(presented, 'utf8');
    const b = Buffer.from(row.tokenHash, 'utf8');
    if (a.length !== b.length) return null;
    if (!timingSafeEqual(a, b)) return null;

    return {
      ...toNode(row),
      realmId: row.realmId,
      address: row.address,
    };
  }

  /**
   * Records that a node was just admitted.
   *
   * Best effort and deliberately not awaited by the callout: this is
   * operational telemetry, and a database hiccup should not turn into a refused
   * connection. One write per admission, which the auth TTL bounds.
   */
  markAdmitted(id: string): void {
    this.db
      .update(confluxNodes)
      .set({ lastAdmittedAt: new Date() })
      .where(eq(confluxNodes.id, id))
      .catch((err: Error) => {
        this.logger.warn(
          `Could not record admission for ${id}: ${err.message}`,
        );
      });
  }

  // ==========================================================================
  // credentials
  // ==========================================================================

  private requireCredential() {
    const credential = this.config.credential;
    if (!credential) {
      throw new ServiceUnavailableException(
        'This Guardian is not enrolled in VeilNet. Re-run setup.sh with --credential.',
      );
    }
    return credential;
  }

  /**
   * Where a conflux node reaches this deployment's own leaf node.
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
    const credential = this.config.credential;
    if (!credential || credential.guardian.tier !== 'relay') return [];

    return this.config.travellerUrl ? [this.config.travellerUrl] : [];
  }

  private build(
    kind: ConfluxNodeCredentialsKind,
    realm: Realm,
    realmSecret: string,
    conflux: Conflux,
    node: ConfluxNode,
    token: string,
    creds: string | null,
  ): ConfluxNodeCredentials {
    const credential = this.requireCredential();

    return {
      formatVersion: 1,
      kind,
      guardian: { id: credential.guardian.id, name: credential.guardian.name },
      realm: {
        id: realm.id,
        name: realm.name,
        cidr: realm.cidr,
        secret: realmSecret,
      },
      conflux: {
        id: conflux.id,
        name: conflux.name,
        address: conflux.address,
      },
      node: { id: node.id, name: node.name },
      nats: {
        servers:
          kind === 'guardian'
            ? this.guardianServers()
            : this.travellerServers(),
        // Identical on both kinds. The two paths differ in what they accept at
        // the door, not in what the fabric behind it is called.
        subjects: {
          realm: realmSubject(realm.id),
          node: nodeSubject(realm.id, node.id),
          nodePrefix: `${realmSubject(realm.id)}.node.`,
          inboxPrefix: inboxPrefix(node.id),
        },
        token,
        // Config mode has no account JWTs, so a credential presented to the
        // local node is refused rather than ignored.
        creds: kind === 'guardian' ? null : creds,
        // The local listener is plaintext on the deployment's own network; the
        // traveller's is TLS against a CA in no root store.
        ca: kind === 'guardian' ? null : credential.server.ca,
      },
      ice: {
        stun:
          kind === 'guardian'
            ? this.config.stun.guardian
            : this.config.stun.traveller,
      },
      issuedAt: new Date().toISOString(),
    };
  }
}
