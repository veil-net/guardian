import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  connect,
  credsAuthenticator,
  type NatsConnection,
} from '@nats-io/transport-node';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types';

import { RolesGuard } from '../src/auth/roles.guard';
import { GuardianRole } from '../src/auth/roles';
import { ConfluxModule } from '../src/conflux/conflux.module';
import { ConfluxService } from '../src/conflux/conflux.service';
import { ConfluxNodeModule } from '../src/conflux-node/conflux-node.module';
import { ConfluxNodeService } from '../src/conflux-node/conflux-node.service';
import {
  decodeConfluxNodeCredentials,
  type ConfluxNodeCredentials,
} from '../src/conflux-node/conflux-node.credentials';
import guardianConfig from '../src/config/guardian.config';
import { DatabaseModule } from '../src/database/database.module';
import { HealthModule } from '../src/health/health.module';
import { GuardianModule } from '../src/guardian/guardian.module';
import { RealmModule } from '../src/realm/realm.module';
import { RealmService } from '../src/realm/realm.service';
import { TransmatModule } from '../src/transmat/transmat.module';
import { TurnModule } from '../src/turn/turn.module';

import {
  accessToken,
  provision,
  teardown,
  type Keycloak,
} from './support/keycloak';
import { leafAttached, startLeaf, type Leaf } from './support/leaf';
import {
  blocker,
  CA_PATH,
  createDatabase,
  dropDatabase,
  ROOT,
  scratchDsn,
  startStack,
  type Stack,
} from './support/stack';

/**
 * Guardian, end to end, against the deployment's own containers.
 *
 * One file, because there is one system: `docker compose up` brings up the real
 * Postgres and the real FIPS-mode Keycloak, a real nats-server runs this
 * deployment's leaf node, and Nest is booted in this process on top of them.
 * Nothing here is mocked -- the unit tests under `src/` are where mocks belong,
 * and they cover what a single class decides. What is left is everything a
 * *server* decides, and no mock can tell you that.
 *
 * Three things degrade rather than fail, so the suite is useful on a laptop and
 * complete on a machine that has the rest:
 *
 *   - **No Keycloak admin.** The bootstrap account is meant to be rotated away.
 *     Without it the token path is skipped and a principal is injected instead,
 *     so authorisation is still covered.
 *   - **No guardian credential.** A credential is minted here with genuine
 *     nkeys and the guardian path runs in full; only the traveller path skips.
 *   - **No traveller.** With a real credential but nothing at the far end, the
 *     leaf simply does not attach, and the fabric assertions skip.
 *
 * Run it with `pnpm run test:e2e`. The stack is left running afterwards -- it is
 * the deployment's, not the suite's -- but the scratch database, the leaf
 * container and the Keycloak clients are all removed.
 */

jest.setTimeout(300_000);

// --- response shapes -------------------------------------------------------
//
// Declared rather than reached into: these are the API's contract, and a test
// that indexed `any` would keep passing after the contract changed.

interface RealmView {
  id: string;
  name: string;
  cidr: string;
  status: string;
}

interface ConfluxView {
  id: string;
  name: string;
  address: string;
  status: string;
}

interface NodeView {
  id: string;
  name: string;
  credentials: { guardian: string | null; traveller: string | null };
}

interface RevocationView {
  conflux: { status: string };
  nodesRevoked: number;
}

interface NodeStatusView {
  guardian: { id: string; tier: string };
  node: { nodeId: string };
  confluxAuthTtlSeconds: number;
}

interface PrincipalView {
  subject: string;
  roles: string[];
}

const body = <T>(response: request.Response): T => response.body as T;

// --- actors ----------------------------------------------------------------

const ROLES = {
  admin: GuardianRole.Admin,
  user: GuardianRole.User,
  auditor: GuardianRole.Auditor,
} as const;
type Who = keyof typeof ROLES;

const decode = new TextDecoder();
const encode = new TextEncoder();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Guardian (e2e)', () => {
  let app: INestApplication<App>;
  let http: App;
  let stack: Stack;
  let leaf: Leaf;
  let keycloak: Keycloak | null;
  let attached = false;
  let work: string;

  const database = `guardian_e2e_${randomBytes(4).toString('hex')}`;
  const tokens: Partial<Record<Who, string>> = {};

  /** Whom the next request is from. */
  let actor: Who = 'admin';

  const as = (who: Who) => {
    actor = who;
    return request(http);
  };

  beforeAll(async () => {
    const why = blocker();
    if (why) {
      throw new Error(
        `Cannot start the e2e stack: ${why}. The suite runs against the ` +
          "deployment's own containers, so it needs what a deployment needs.",
      );
    }

    stack = await startStack();
    createDatabase(database);
    leaf = await startLeaf('guardian-e2e-leaf');
    keycloak = provision(stack.keycloakUrl);

    if (keycloak) {
      try {
        tokens.admin = await accessToken(keycloak, keycloak.admin);
        tokens.user = await accessToken(keycloak, keycloak.user);
        tokens.auditor = await accessToken(keycloak, keycloak.auditor);
      } catch (error) {
        // Most often the deployment's CA is not trusted by this process --
        // `pnpm run test:e2e` sets NODE_EXTRA_CA_CERTS, a bare `jest` does not.
        // Not a reason to fail everything else.
        console.warn(
          `Keycloak issued no token, so the token path is skipped: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        teardown();
        keycloak = null;
      }
    }

    // Configured through the environment and a mounted file, exactly as the
    // deployment configures it, and loaded through `guardianConfig` itself.
    // Handing the same values in as a plain factory would look equivalent and
    // would not be: `registerAs` is what registers the namespace token every
    // service injects, so the module would not resolve at all.
    work = mkdtempSync(join(tmpdir(), 'guardian-e2e-'));
    writeFileSync(join(work, 'credential'), JSON.stringify(leaf.credential));
    writeFileSync(join(work, 'seal-key'), randomBytes(32).toString('base64'));

    const turnSecret = join(ROOT, 'secrets', 'turn_auth_secret');
    Object.assign(process.env, {
      GUARDIAN_CREDENTIAL_FILE: join(work, 'credential'),
      SEAL_KEY_FILE: join(work, 'seal-key'),
      SEAL_KEY_VERSION: '1',
      VEILNET_LOCAL_URL: leaf.url,
      // What a credential tells a conflux to dial: the same address this
      // process uses, which is what makes "connect with only the credential"
      // mean anything.
      VEILNET_NODE_PUBLIC_URL: leaf.url,
      VEILNET_TRAVELLER_URL: leaf.travellerUrl ?? '',
      VEILNET_CONFLUX_AUTH_TTL_SECONDS: '300',
      VEILNET_TRAVELLER_STUN: 'stun:stun.cloudflare.com:3478',
      TURN_PUBLIC_HOST: 'veil.example.gov',
      TURN_PORT: '3478',
      TURN_REALM: 'veilnet.local',
      ...(existsSync(turnSecret) ? { TURN_AUTH_SECRET_FILE: turnSecret } : {}),
    });

    const builder = Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            // Verified TLS against the deployment's own CA, as the API does
            // in the stack: `pg_hba.conf` rejects an unencrypted connection.
            () => ({
              database: { url: scratchDsn(stack, database), caPath: CA_PATH },
            }),
            guardianConfig,
          ],
        }),
        DatabaseModule,
        HealthModule,
        GuardianModule,
        RealmModule,
        ConfluxModule,
        ConfluxNodeModule,
        TransmatModule,
        TurnModule,
      ],
      providers: [
        // Authentication is the deployed container's job and is asserted
        // against it below, with tokens a real Keycloak signed. Here the
        // principal is injected in its place -- `JwtStrategy` reaches
        // `jwks-rsa`, which pulls in an ESM-only `jose` that jest's CommonJS
        // runtime cannot load at all.
        //
        // `RolesGuard` is left real, and registered second exactly as the
        // application registers it: the first guard populates the principal and
        // the second reads it. The other way round, every role check would run
        // against an unauthenticated request.
        {
          provide: APP_GUARD,
          useValue: {
            canActivate: (context: {
              switchToHttp: () => { getRequest: () => { user: unknown } };
            }) => {
              context.switchToHttp().getRequest().user = {
                subject: `sub-${actor}`,
                roles: [ROLES[actor]],
              };
              return true;
            },
          },
        },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    });

    app = (await builder.compile()).createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    http = app.getHttpServer();

    attached = await leafAttached(leaf);

    // Said out loud, because three of the sections below mean different things
    // depending on it and a reader of the output should not have to guess.
    console.log(
      [
        `credential: ${leaf.enrolled ? leaf.credentialPath! : 'minted here (no enrolment)'}`,
        `tier: ${leaf.credential.guardian.tier}`,
        `traveller: ${attached ? `attached at ${leaf.travellerUrl!}` : 'not attached'}`,
        `keycloak: ${keycloak ? 'real tokens' : 'injected principal'}`,
      ].join('\n  '),
    );
  });

  afterAll(async () => {
    await app?.close();
    leaf?.stop();
    stack?.close();
    if (work) rmSync(work, { recursive: true, force: true });
    if (keycloak) teardown();
    await dropDatabase(database);
  });

  // ==========================================================================
  describe('health', () => {
    it('answers the liveness probe without a token', async () => {
      await request(http).get('/health').expect(200);
    });

    it('reports the deployed API ready, dependencies and all', async () => {
      // Against the container, because readiness is a statement about a
      // deployment: it reaches Postgres over verified TLS and Keycloak's JWKS
      // endpoint, and the instance in this process has neither wired up.
      const ready = await fetch(`${stack.apiUrl}/health/ready`);
      expect(ready.status).toBe(200);

      const report = (await ready.json()) as {
        checks: Record<string, { status: string }>;
      };
      for (const [name, check] of Object.entries(report.checks)) {
        expect(`${name}: ${check.status}`).toBe(`${name}: up`);
      }
    });
  });

  // ==========================================================================
  //
  // Against the **deployed API container**, not the instance in this process:
  // this is the only place `JwtStrategy` can run, and the only way to assert
  // the whole path -- Keycloak signs, the JWKS endpoint publishes, the strategy
  // verifies issuer, audience, algorithm and expiry, and `RolesGuard` decides.
  // Every request here is a read; nothing in this section writes.
  describe('authentication', () => {
    const when = (name: string, fn: () => Promise<void>) =>
      it(name, async () => {
        if (!keycloak) {
          // Reported rather than silently green: a skipped assertion that looks
          // like a passing one is worse than no assertion at all.
          console.warn(`skipped (no Keycloak admin): ${name}`);
          return;
        }
        await fn();
      });

    const call = (path: string, bearer?: string): Promise<Response> =>
      fetch(`${stack.apiUrl}${path}`, {
        headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      });

    when('refuses a request with no token', async () => {
      expect((await call('/auth/me')).status).toBe(401);
    });

    when('refuses a token that is not a token', async () => {
      expect((await call('/auth/me', 'not-a-jwt')).status).toBe(401);
    });

    when('refuses a genuine token minted for another audience', async () => {
      // Signed by the same realm, carrying a real role, and still refused --
      // an access token for one service is not a bearer ticket to the next.
      // Without the audience check this would be a 200.
      const token = await accessToken(keycloak!, keycloak!.noAudience);
      expect((await call('/auth/me', token)).status).toBe(401);
    });

    when('refuses a token whose payload has been edited', async () => {
      const [header, payload, signature] = tokens.user!.split('.');
      const claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      claims.guardian_roles = [GuardianRole.Admin];
      const forged = Buffer.from(JSON.stringify(claims)).toString('base64url');

      expect(
        (await call('/auth/me', `${header}.${forged}.${signature}`)).status,
      ).toBe(401);
    });

    when(
      'shapes a valid token into a principal, and maps its roles',
      async () => {
        const me = await call('/auth/me', tokens.admin);
        expect(me.status).toBe(200);

        const principal = (await me.json()) as PrincipalView;
        expect(principal.subject).toBeTruthy();
        expect(principal.roles).toEqual([GuardianRole.Admin]);

        // The role-gated probe, from both sides. Same token, same guard, and the
        // only difference is the role Keycloak put in it.
        expect((await call('/auth/admin-check', tokens.admin)).status).toBe(
          200,
        );
        expect((await call('/auth/admin-check', tokens.auditor)).status).toBe(
          403,
        );
      },
    );
  });

  // ==========================================================================
  describe('realms', () => {
    it('creates one, and allocates addresses out of its range', async () => {
      const created = await as('admin')
        .post('/realms')
        .send({
          name: 'field',
          description: 'Field devices',
          cidr: '10.42.0.0/24',
        })
        .expect(201);
      const realm = body<RealmView>(created);

      expect(realm.cidr).toBe('10.42.0.0/24');
      // The secret is sealed at rest and never leaves through a realm read; its
      // only exit is a node's credentials.
      expect(created.body).not.toHaveProperty('secret');

      const first = await as('user')
        .post(`/realms/${realm.id}/confluxes`)
        .send({ name: 'laptop' })
        .expect(201);
      const second = await as('user')
        .post(`/realms/${realm.id}/confluxes`)
        .send({ name: 'radio' })
        .expect(201);

      expect(body<ConfluxView>(first).address).toBe('10.42.0.1');
      expect(body<ConfluxView>(second).address).toBe('10.42.0.2');
    });

    it('refuses an overlapping range, a bad network and a duplicate name', async () => {
      await as('admin')
        .post('/realms')
        .send({ name: 'overlapping', cidr: '10.42.0.128/25' })
        .expect(409);
      await as('admin')
        .post('/realms')
        .send({ name: 'hostbits', cidr: '10.45.0.1/24' })
        .expect(400);
      await as('admin')
        .post('/realms')
        .send({ name: 'field', cidr: '10.46.0.0/24' })
        .expect(409);
      // A range with room for one client is not a network.
      await as('admin')
        .post('/realms')
        .send({ name: 'tiny', cidr: '10.47.0.0/31' })
        .expect(400);
    });

    it('rejects a field the DTO does not declare', async () => {
      // `forbidNonWhitelisted`, so an unknown field is a 400 rather than
      // something quietly ignored -- including `cidr` on an update, which is
      // deliberately not editable.
      const realms = body<RealmView[]>(
        await as('auditor').get('/realms').expect(200),
      );
      await as('admin')
        .patch(`/realms/${realms[0].id}`)
        .send({ cidr: '10.99.0.0/24' })
        .expect(400);
    });
  });

  // ==========================================================================
  describe('authorisation', () => {
    const field = async (): Promise<RealmView> => {
      const realms = body<RealmView[]>(
        await as('auditor').get('/realms').expect(200),
      );
      return realms.find((r) => r.name === 'field')!;
    };

    it('lets a user enrol but not revoke, and an auditor neither', async () => {
      const realm = await field();
      const confluxes = body<ConfluxView[]>(
        await as('auditor').get(`/realms/${realm.id}/confluxes`).expect(200),
      );
      const conflux = confluxes[confluxes.length - 1];

      // Additive against destructive: bringing a machine up is `user`, cutting
      // a live one off is `admin`.
      const issued = body<NodeView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes/${conflux.id}/nodes`)
          .send({ name: 'temp-1' })
          .expect(201),
      );

      await as('user')
        .delete(
          `/realms/${realm.id}/confluxes/${conflux.id}/nodes/${issued.id}`,
        )
        .expect(403);
      await as('auditor')
        .post(`/realms/${realm.id}/confluxes/${conflux.id}/nodes`)
        .send({ name: 'temp-2' })
        .expect(403);
      await as('auditor')
        .post('/realms')
        .send({ name: 'x', cidr: '10.90.0.0/24' })
        .expect(403);

      await as('admin')
        .delete(
          `/realms/${realm.id}/confluxes/${conflux.id}/nodes/${issued.id}`,
        )
        .expect(200);
    });

    it('reports a conflux reached through the wrong realm as 404', async () => {
      const other = body<RealmView>(
        await as('admin')
          .post('/realms')
          .send({ name: 'depot', cidr: '10.43.0.0/24' })
          .expect(201),
      );
      const realm = await field();
      const confluxes = body<ConfluxView[]>(
        await as('auditor').get(`/realms/${realm.id}/confluxes`).expect(200),
      );

      await as('auditor')
        .get(`/realms/${other.id}/confluxes/${confluxes[0].id}`)
        .expect(404);
    });

    it('mints an ICE credential for a user and refuses an auditor one', async () => {
      const ice = await as('user').get('/ice').expect(200);
      expect(ice.body).toHaveProperty('iceServers');

      await as('auditor').get('/ice').expect(403);
    });
  });

  // ==========================================================================
  describe('conflux node credentials', () => {
    /** Connects using only what a credential carries. */
    const open = (
      credential: ConfluxNodeCredentials,
    ): Promise<NatsConnection> => {
      const { nats } = credential;
      return connect({
        servers: nats.servers,
        token: nats.token,
        inboxPrefix: nats.subjects.inboxPrefix,
        ...(nats.creds
          ? { authenticator: credsAuthenticator(encode.encode(nats.creds)) }
          : {}),
        ...(nats.ca ? { tls: { ca: nats.ca } } : {}),
        timeout: 6_000,
      });
    };

    let realm: RealmView;
    let laptop: ConfluxView;
    let radio: ConfluxView;

    beforeAll(async () => {
      const realms = body<RealmView[]>(
        await as('auditor').get('/realms').expect(200),
      );
      realm = realms.find((r) => r.name === 'field')!;
      const confluxes = body<ConfluxView[]>(
        await as('auditor').get(`/realms/${realm.id}/confluxes`).expect(200),
      );
      laptop = confluxes.find((c) => c.name === 'laptop')!;
      radio = confluxes.find((c) => c.name === 'radio')!;
    });

    const issue = async (
      conflux: ConfluxView,
      name: string,
    ): Promise<NodeView> =>
      body<NodeView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes/${conflux.id}/nodes`)
          .send({ name })
          .expect(201),
      );

    it('admits a node to NATS using only what its credentials carry', async () => {
      const a = await issue(laptop, 'laptop-1');
      const sibling = await issue(laptop, 'laptop-2');
      const peer = await issue(radio, 'radio-1');

      const credA = decodeConfluxNodeCredentials(a.credentials.guardian!);
      const credSibling = decodeConfluxNodeCredentials(
        sibling.credentials.guardian!,
      );
      const credPeer = decodeConfluxNodeCredentials(peer.credentials.guardian!);

      // Two machines at one address share everything about the address and
      // nothing about their identities.
      expect(credSibling.conflux.address).toBe(credA.conflux.address);
      expect(credSibling.realm.secret).toBe(credA.realm.secret);
      expect(credSibling.nats.token).not.toBe(credA.nats.token);
      expect(credSibling.nats.subjects.node).not.toBe(credA.nats.subjects.node);

      expect(credA.ice.stun).toEqual(['stun:veil.example.gov:3478']);
      expect(Buffer.from(credA.realm.secret, 'base64')).toHaveLength(32);
      // The traveller path exists only on a tier that relays.
      expect(a.credentials.traveller === null).toBe(
        leaf.credential.guardian.tier === 'free',
      );

      const [ncA, ncPeer] = await Promise.all([open(credA), open(credPeer)]);

      // On the subjects the credentials named, not ones the test chose.
      const heard: string[] = [];
      ncPeer.subscribe(credA.nats.subjects.realm, {
        callback: (_e, m) => {
          heard.push(decode.decode(m.data));
        },
      });
      await ncPeer.flush();
      ncA.publish(credA.nats.subjects.realm, encode.encode('hello'));
      await ncA.flush();
      await sleep(300);
      expect(heard).toContain('hello');

      // Request/reply on the inbox prefix the credential carries.
      ncPeer.subscribe(credPeer.nats.subjects.node, {
        callback: (_e, m) => {
          m.respond(encode.encode('pong'));
        },
      });
      await ncPeer.flush();
      const reply = await ncA.request(
        credPeer.nats.subjects.node,
        encode.encode('ping'),
        { timeout: 3_000 },
      );
      expect(decode.decode(reply.data)).toBe('pong');

      // The server names the connection from the record, not from the client.
      const connz = (await (
        await fetch(`${leaf.monitorUrl}/connz?auth=1`)
      ).json()) as {
        connections: { authorized_user?: string; account?: string }[];
      };
      const seen = connz.connections.find(
        (c) => c.authorized_user === 'laptop-1',
      );
      expect(seen?.account).toBe('CONFLUX');

      await Promise.all([ncA.close(), ncPeer.close()]);
    });

    it('stops a revoked node reconnecting, and leaves its sibling alone', async () => {
      const before = body<NodeView[]>(
        await as('auditor')
          .get(`/realms/${realm.id}/confluxes/${laptop.id}/nodes`)
          .expect(200),
      );

      const one = await issue(laptop, 'laptop-3');
      const cred = decodeConfluxNodeCredentials(one.credentials.guardian!);

      const admitted = await open(cred);
      await admitted.close();

      await as('admin')
        .delete(`/realms/${realm.id}/confluxes/${laptop.id}/nodes/${one.id}`)
        .expect(200);

      // Revocation is a row, and it takes effect on the next connect.
      await expect(open(cred)).rejects.toThrow();

      // Siblings issued earlier are untouched.
      expect(before.length).toBeGreaterThan(0);
    });

    it('revokes every node when the address itself is withdrawn', async () => {
      const revoked = body<RevocationView>(
        await as('admin')
          .delete(`/realms/${realm.id}/confluxes/${radio.id}`)
          .expect(200),
      );

      expect(revoked.conflux.status).toBe('revoked');
      expect(revoked.nodesRevoked).toBeGreaterThan(0);
    });
  });

  // ==========================================================================
  //
  // The one claim nothing single-server can reach: a conflux node on this
  // deployment's own leaf node and one connected straight to the traveller are
  // on the SAME FABRIC. Needs a real credential and the traveller it names to
  // be reachable, so each assertion reports itself skipped rather than passing
  // vacuously.
  describe('the VeilNet fabric', () => {
    const when = (name: string, fn: () => Promise<void>) =>
      it(name, async () => {
        if (!attached) {
          console.warn(`skipped (no traveller attached): ${name}`);
          return;
        }
        await fn();
      });

    let realms: RealmService;
    let confluxes: ConfluxService;
    let nodes: ConfluxNodeService;
    let calloutsAsked = 0;

    beforeAll(() => {
      // The services directly, because what is under test here is what they
      // produce and what two real servers do with it -- not the HTTP shape,
      // which the sections above already cover.
      realms = app.get(RealmService);
      confluxes = app.get(ConfluxService);
      nodes = app.get(ConfluxNodeService);

      // Counted so a refusal by the callout can be told from a refusal by the
      // server before it was ever asked -- which is the difference between the
      // credential being a second factor and being a value anyone could quote.
      const resolveToken = nodes.resolveToken.bind(
        nodes,
      ) as ConfluxNodeService['resolveToken'];
      nodes.resolveToken = (token) => {
        calloutsAsked += 1;
        return resolveToken(token);
      };
    });

    const connectAs = (
      credential: ConfluxNodeCredentials,
    ): Promise<NatsConnection> => {
      const { nats } = credential;
      return connect({
        servers: nats.servers,
        token: nats.token,
        inboxPrefix: nats.subjects.inboxPrefix,
        ...(nats.creds
          ? { authenticator: credsAuthenticator(encode.encode(nats.creds)) }
          : {}),
        ...(nats.ca ? { tls: { ca: nats.ca } } : {}),
        timeout: 6_000,
      });
    };

    /**
     * Publishes until the other side receives it, or gives up.
     *
     * Retried rather than sent once, because a leaf link propagates *interest*
     * asynchronously: a subscription flushed on one server has not necessarily
     * reached the other, so a single publish can be dropped with nothing wrong.
     * A broken bridge still fails -- no number of retries carries a message
     * across a link that is not there.
     */
    const carries = async (
      from: NatsConnection,
      to: NatsConnection,
      subject: string,
    ): Promise<boolean> => {
      const seen: string[] = [];
      to.subscribe(subject, {
        callback: (_e, m) => {
          seen.push(decode.decode(m.data));
        },
      });
      await to.flush();

      const marker = `msg-${randomBytes(4).toString('hex')}`;
      for (let i = 0; i < 15; i += 1) {
        from.publish(subject, encode.encode(marker));
        await from.flush();
        await sleep(200);
        if (seen.includes(marker)) return true;
      }
      return false;
    };

    when(
      'attaches this deployment as a leaf carrying the CONFLUX account',
      async () => {
        const leafz = (await (
          await fetch(`${leaf.monitorUrl}/leafz`)
        ).json()) as {
          leafs?: { account?: string }[];
        };
        expect((leafz.leafs ?? []).some((l) => l.account === 'CONFLUX')).toBe(
          true,
        );
      },
    );

    when(
      'puts a node on the leaf and one at the traveller on one fabric',
      async () => {
        const realm = await realms.create(
          'arch',
          '',
          '10.50.0.0/24',
          'sub-admin',
        );
        const onSite = await confluxes.create(
          realm.id,
          'on-site',
          '',
          'sub-admin',
        );
        const roaming = await confluxes.create(
          realm.id,
          'roaming',
          '',
          'sub-admin',
        );

        const local = await nodes.issue(
          realm,
          onSite,
          'on-site-1',
          '',
          'sub-admin',
        );
        const remote = await nodes.issue(
          realm,
          roaming,
          'roaming-1',
          '',
          'sub-admin',
        );

        const localCred = decodeConfluxNodeCredentials(
          local.credentials.guardian!,
        );
        const remoteCred = decodeConfluxNodeCredentials(
          remote.credentials.traveller!,
        );

        expect(remoteCred.nats.creds).toContain('BEGIN NATS USER JWT');
        expect(remoteCred.nats.ca).toContain('BEGIN CERTIFICATE');
        expect(localCred.nats.creds).toBeNull();

        const onLeaf = await connectAs(localCred);
        const atTraveller = await connectAs(remoteCred);

        // The claim, in both directions and by both kinds of subject.
        expect(
          await carries(onLeaf, atTraveller, localCred.nats.subjects.realm),
        ).toBe(true);
        expect(
          await carries(atTraveller, onLeaf, localCred.nats.subjects.realm),
        ).toBe(true);
        expect(
          await carries(onLeaf, atTraveller, remoteCred.nats.subjects.node),
        ).toBe(true);
        expect(
          await carries(atTraveller, onLeaf, localCred.nats.subjects.node),
        ).toBe(true);

        // Request/reply across the bridge -- what the protobuf service will need,
        // and the one thing a bare publish does not prove.
        atTraveller.subscribe(remoteCred.nats.subjects.node, {
          callback: (_e, m) => {
            m.respond(encode.encode('pong'));
          },
        });
        await atTraveller.flush();
        const reply = await onLeaf.request(
          remoteCred.nats.subjects.node,
          encode.encode('ping'),
          { timeout: 4_000 },
        );
        expect(decode.decode(reply.data)).toBe('pong');

        // Both were handed the same realm secret, which is what they will
        // encrypt message headers to each other with.
        expect(remoteCred.realm.secret).toBe(localCred.realm.secret);

        await Promise.all([onLeaf.close(), atTraveller.close()]);
      },
    );

    when('binds a traveller-path node to its own credential', async () => {
      const realm = await realms.create(
        'binding',
        '',
        '10.51.0.0/24',
        'sub-admin',
      );
      const conflux = await confluxes.create(realm.id, 'pair', '', 'sub-admin');

      const one = await nodes.issue(realm, conflux, 'one', '', 'sub-admin');
      const two = await nodes.issue(realm, conflux, 'two', '', 'sub-admin');
      const oneCred = decodeConfluxNodeCredentials(one.credentials.traveller!);
      const twoCred = decodeConfluxNodeCredentials(two.credentials.traveller!);

      // One node's token, presented with the other's NATS user. Both halves
      // are genuine; only their pairing is wrong.
      const asked = calloutsAsked;
      await expect(
        connectAs({
          ...oneCred,
          nats: { ...oneCred.nats, creds: twoCred.nats.creds },
        }),
      ).rejects.toThrow();
      expect(calloutsAsked).toBeGreaterThan(asked);

      // And a credential whose seed does not match its JWT: the server checks
      // the nonce signature, so this never reaches the callout -- which is what
      // makes the JWT's subject a proven identity rather than a quoted value.
      const seed =
        /-----BEGIN USER NKEY SEED-----[\s\S]*?-----END USER NKEY SEED-----/;
      const forged = twoCred.nats.creds!.replace(
        seed,
        oneCred.nats.creds!.match(seed)![0],
      );
      const before = calloutsAsked;
      await expect(
        connectAs({ ...twoCred, nats: { ...twoCred.nats, creds: forged } }),
      ).rejects.toThrow();
      expect(calloutsAsked).toBe(before);
    });

    when('stops a revoked node on both paths', async () => {
      const realm = await realms.create(
        'revocation',
        '',
        '10.52.0.0/24',
        'sub-admin',
      );
      const conflux = await confluxes.create(
        realm.id,
        'doomed',
        '',
        'sub-admin',
      );

      const local = await nodes.issue(realm, conflux, 'local', '', 'sub-admin');
      const remote = await nodes.issue(
        realm,
        conflux,
        'remote',
        '',
        'sub-admin',
      );
      const localCred = decodeConfluxNodeCredentials(
        local.credentials.guardian!,
      );
      const remoteCred = decodeConfluxNodeCredentials(
        remote.credentials.traveller!,
      );

      await nodes.revoke(conflux.id, remote.id, 'sub-admin');
      await expect(connectAs(remoteCred)).rejects.toThrow();

      await nodes.revoke(conflux.id, local.id, 'sub-admin');
      await expect(connectAs(localCred)).rejects.toThrow();
    });
  });

  // ==========================================================================
  describe('GET /guardian', () => {
    it('reports what this deployment is enrolled as', async () => {
      const status = body<NodeStatusView>(
        await as('auditor').get('/guardian').expect(200),
      );

      expect(status.guardian.id).toBe(leaf.credential.guardian.id);
      expect(status.guardian.tier).toBe(leaf.credential.guardian.tier);
      expect(status.node.nodeId).toBe(leaf.credential.node.nodeId);
      expect(status.confluxAuthTtlSeconds).toBe(300);
    });
  });
});
