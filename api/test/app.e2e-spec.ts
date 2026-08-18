import {
  connect,
  credsAuthenticator,
  type NatsConnection,
} from '@nats-io/transport-node';
import { randomBytes } from 'node:crypto';
import request from 'supertest';

import { GuardianRole } from '../src/auth/roles';
import {
  decodeConfluxNodeCredentials,
  type ConfluxNodeCredentials,
} from '../src/conflux-node/conflux-node.credentials';

import { provision, type Keycloak, type Who } from './support/keycloak';
import {
  blocker,
  deploy,
  leafAttached,
  type Deployment,
} from './support/deployment';

/**
 * Guardian, end to end, against a deployment this file brings up.
 *
 * A whole stack -- Postgres, Keycloak in strict FIPS, the API, and this
 * guardian's own leaf node -- on a private docker network publishing nothing,
 * torn down when the run ends. Nothing here is mocked and nothing is injected:
 * every request carries a token a real Keycloak signed, every route is the
 * deployed API's, and every conflux connection is made with the credentials
 * that API returned and nothing else.
 *
 * **The traveller is assumed to be running on this machine**, on 4222 and 7422.
 * That is what `localhost` means in a credential it issued, and it is how the
 * three connection scenarios below are told apart:
 *
 *   - **guardian** -- a conflux node dialling this deployment's own leaf node
 *   - **traveller** -- one dialling the traveller directly
 *   - **hybrid** -- one of each, which is the claim nothing single-server can
 *     reach: they are on the *same fabric* and can talk to each other
 *
 * Conflux nodes are this process, not containers. A conflux is a NATS client;
 * what is worth testing is whether the credentials admit it and whether the
 * fabric carries what it sends, and putting that in a container would test
 * docker.
 *
 * The traveller-path scenarios skip, out loud, when no traveller is reachable.
 * The guardian path always runs.
 */

jest.setTimeout(600_000);

// --- response shapes ---------------------------------------------------------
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

interface GuardianStatusView {
  guardian: { id: string; tier: string };
  node: { nodeId: string };
  confluxAuthTtlSeconds: number;
}

interface PrincipalView {
  subject: string;
  roles: string[];
}

const body = <T>(response: request.Response): T => response.body as T;

const decode = new TextDecoder();
const encode = new TextEncoder();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Guardian (e2e)', () => {
  let deployment: Deployment;
  let keycloak: Keycloak;
  let attached = false;

  /** The deployed API, with the token of whoever is calling. */
  const as = (who: Who) => {
    const bearer = keycloak.tokens[who];
    const agent = request(deployment.apiUrl);
    const call =
      (method: 'get' | 'post' | 'patch' | 'delete') => (url: string) =>
        agent[method](url).set('Authorization', `Bearer ${bearer}`);

    return {
      get: call('get'),
      post: call('post'),
      patch: call('patch'),
      delete: call('delete'),
    };
  };

  beforeAll(async () => {
    const why = blocker();
    if (why) {
      throw new Error(
        `Cannot deploy for the e2e run: ${why}. It brings up a real deployment, ` +
          'so it needs what a deployment needs.',
      );
    }

    deployment = await deploy();
    keycloak = await provision(deployment);
    attached = await leafAttached(deployment);

    // Said out loud: three of the sections below mean different things
    // depending on it, and a reader of the output should not have to guess.
    console.log(
      [
        `credential: ${deployment.staged.source ?? 'minted here (no enrolment)'}`,
        `tier: ${deployment.staged.credential.guardian.tier}`,
        `traveller: ${attached ? `attached at ${deployment.travellerUrl!}` : 'not attached'}`,
        `api: ${deployment.apiUrl}`,
      ].join('\n  '),
    );
  });

  afterAll(async () => {
    await deployment?.stop();
  });

  // ==========================================================================
  describe('health', () => {
    it('reports itself ready, dependencies and all, without a token', async () => {
      await request(deployment.apiUrl).get('/health').expect(200);

      // Readiness reaches Postgres over verified TLS and Keycloak's JWKS
      // endpoint, so it is the first thing that would fail if the deployment
      // were only half up.
      const ready = await request(deployment.apiUrl)
        .get('/health/ready')
        .expect(200);
      const report = body<{ checks: Record<string, { status: string }> }>(
        ready,
      );

      for (const [name, check] of Object.entries(report.checks)) {
        expect(`${name}: ${check.status}`).toBe(`${name}: up`);
      }
    });
  });

  // ==========================================================================
  describe('authentication', () => {
    it('refuses a request with no token, and one that is not a token', async () => {
      await request(deployment.apiUrl).get('/auth/me').expect(401);
      await request(deployment.apiUrl)
        .get('/auth/me')
        .set('Authorization', 'Bearer not-a-jwt')
        .expect(401);
    });

    it('refuses a genuine token minted for another audience', async () => {
      // Signed by the same realm, carrying a real Guardian role, and still
      // refused: an access token for one service is not a bearer ticket to the
      // next. Without the audience check this would be a 200.
      await request(deployment.apiUrl)
        .get('/auth/me')
        .set('Authorization', `Bearer ${keycloak.noAudienceToken}`)
        .expect(401);
    });

    it('refuses a token whose payload has been edited', async () => {
      const [header, payload, signature] = keycloak.tokens.user.split('.');
      const claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      claims.guardian_roles = [GuardianRole.Admin];
      const forged = Buffer.from(JSON.stringify(claims)).toString('base64url');

      await request(deployment.apiUrl)
        .get('/auth/me')
        .set('Authorization', `Bearer ${header}.${forged}.${signature}`)
        .expect(401);
    });

    it('shapes a valid token into a principal, and maps its roles', async () => {
      const principal = body<PrincipalView>(
        await as('admin').get('/auth/me').expect(200),
      );

      expect(principal.subject).toBeTruthy();
      expect(principal.roles).toEqual([GuardianRole.Admin]);
    });
  });

  // ==========================================================================
  describe('realms', () => {
    it('creates one, and allocates addresses out of its range', async () => {
      const realm = body<RealmView>(
        await as('admin')
          .post('/realms')
          .send({
            name: 'field',
            description: 'Field devices',
            cidr: '10.42.0.0/24',
          })
          .expect(201),
      );

      expect(realm.cidr).toBe('10.42.0.0/24');
      // The secret is sealed at rest and never leaves through a realm read; its
      // only exit is a conflux node's credentials.
      expect(realm).not.toHaveProperty('secret');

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
  //
  // Conflux nodes, as code rather than containers: a conflux *is* a NATS
  // client, and what is worth testing is whether the credentials admit it and
  // whether the fabric carries what it sends.
  describe('conflux nodes', () => {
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
        timeout: 8_000,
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
      for (let i = 0; i < 20; i += 1) {
        from.publish(subject, encode.encode(marker));
        await from.flush();
        await sleep(200);
        if (seen.includes(marker)) return true;
      }
      return false;
    };

    /** Request/reply across whatever path the two connections are on. */
    const answers = async (
      from: NatsConnection,
      to: NatsConnection,
      subject: string,
    ): Promise<string> => {
      to.subscribe(subject, {
        callback: (_e, m) => {
          m.respond(encode.encode('pong'));
        },
      });
      await to.flush();
      // The subscription has to reach the other server before the request goes
      // out, and across a leaf link that is not instant.
      await sleep(500);

      const reply = await from.request(subject, encode.encode('ping'), {
        timeout: 8_000,
      });
      return decode.decode(reply.data);
    };

    let realm: RealmView;

    /** A conflux with one node, and that node's credentials for each path. */
    const enrol = async (name: string) => {
      const conflux = body<ConfluxView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes`)
          .send({ name })
          .expect(201),
      );
      const node = body<NodeView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes/${conflux.id}/nodes`)
          .send({ name: `${name}-1` })
          .expect(201),
      );

      return {
        conflux,
        node,
        guardian: decodeConfluxNodeCredentials(node.credentials.guardian!),
        traveller: node.credentials.traveller
          ? decodeConfluxNodeCredentials(node.credentials.traveller)
          : null,
      };
    };

    const whenAttached = (name: string, fn: () => Promise<void>) =>
      it(name, async () => {
        if (!attached) {
          // Reported rather than silently green: an assertion that skips and
          // looks like it passed is worse than no assertion.
          console.warn(`skipped (no traveller attached): ${name}`);
          return;
        }
        await fn();
      });

    beforeAll(async () => {
      realm = body<RealmView>(
        await as('admin')
          .post('/realms')
          .send({ name: 'fabric', cidr: '10.50.0.0/24' })
          .expect(201),
      );
    });

    it('issues credentials that differ per node and agree on the realm', async () => {
      const conflux = body<ConfluxView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes`)
          .send({ name: 'shared' })
          .expect(201),
      );
      const one = body<NodeView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes/${conflux.id}/nodes`)
          .send({ name: 'shared-1' })
          .expect(201),
      );
      const two = body<NodeView>(
        await as('user')
          .post(`/realms/${realm.id}/confluxes/${conflux.id}/nodes`)
          .send({ name: 'shared-2' })
          .expect(201),
      );

      const a = decodeConfluxNodeCredentials(one.credentials.guardian!);
      const b = decodeConfluxNodeCredentials(two.credentials.guardian!);

      // Two machines at one address share everything about the address and
      // nothing about their identities.
      expect(b.conflux.address).toBe(a.conflux.address);
      expect(b.realm.secret).toBe(a.realm.secret);
      expect(b.nats.token).not.toBe(a.nats.token);
      expect(b.nats.subjects.node).not.toBe(a.nats.subjects.node);
      expect(Buffer.from(a.realm.secret, 'base64')).toHaveLength(32);

      // The traveller path exists only on a tier that relays.
      const relays = deployment.staged.credential.guardian.tier === 'relay';
      expect(one.credentials.traveller !== null).toBe(relays);
    });

    // --- scenario one: both on this guardian's own node --------------------
    it('connects two conflux nodes to the guardian, and they talk', async () => {
      const alice = await enrol('g-alice');
      const bob = await enrol('g-bob');

      const [a, b] = await Promise.all([
        open(alice.guardian),
        open(bob.guardian),
      ]);
      try {
        // Addressed by realm, which every node in it subscribes to...
        expect(await carries(a, b, alice.guardian.nats.subjects.realm)).toBe(
          true,
        );
        // ...and by node, which is one machine in particular.
        expect(await carries(a, b, bob.guardian.nats.subjects.node)).toBe(true);
        // Request/reply, which a bare publish does not prove.
        expect(await answers(a, b, bob.guardian.nats.subjects.node)).toBe(
          'pong',
        );

        // The server names the connection from its own record of the
        // credential, not from anything the client said.
        const connz = (await (
          await fetch(`${deployment.natsMonitorUrl}/connz?auth=1`)
        ).json()) as {
          connections: { authorized_user?: string; account?: string }[];
        };
        const seen = connz.connections.find(
          (c) => c.authorized_user === 'g-alice-1',
        );
        expect(seen?.account).toBe('CONFLUX');
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    // --- scenario two: both at the traveller -------------------------------
    whenAttached(
      'connects two conflux nodes via the traveller, and they talk',
      async () => {
        const alice = await enrol('t-alice');
        const bob = await enrol('t-bob');

        expect(alice.traveller!.nats.creds).toContain('BEGIN NATS USER JWT');
        expect(alice.traveller!.nats.ca).toContain('BEGIN CERTIFICATE');

        const [a, b] = await Promise.all([
          open(alice.traveller!),
          open(bob.traveller!),
        ]);
        try {
          expect(
            await carries(a, b, alice.traveller!.nats.subjects.realm),
          ).toBe(true);
          expect(await answers(a, b, bob.traveller!.nats.subjects.node)).toBe(
            'pong',
          );
        } finally {
          await Promise.all([a.close(), b.close()]);
        }
      },
    );

    // --- scenario three: one of each ---------------------------------------
    whenAttached(
      'puts one on the guardian and one at the traveller on one fabric',
      async () => {
        const onSite = await enrol('h-onsite');
        const roaming = await enrol('h-roaming');

        // The local path carries no `.creds`: on this deployment's own node a
        // conflux presents a token and nothing else.
        expect(onSite.guardian.nats.creds).toBeNull();

        const [local, remote] = await Promise.all([
          open(onSite.guardian),
          open(roaming.traveller!),
        ]);
        try {
          // The claim, in both directions and by both kinds of subject.
          expect(
            await carries(local, remote, onSite.guardian.nats.subjects.realm),
          ).toBe(true);
          expect(
            await carries(remote, local, onSite.guardian.nats.subjects.realm),
          ).toBe(true);
          expect(
            await carries(local, remote, roaming.traveller!.nats.subjects.node),
          ).toBe(true);
          expect(
            await carries(remote, local, onSite.guardian.nats.subjects.node),
          ).toBe(true);

          // Request/reply across the bridge -- what the protobuf service will
          // need, and the one thing a bare publish does not prove.
          expect(
            await answers(local, remote, roaming.traveller!.nats.subjects.node),
          ).toBe('pong');
          expect(
            await answers(remote, local, onSite.guardian.nats.subjects.node),
          ).toBe('pong');

          // Both were handed the same realm secret, which is what they will
          // encrypt message headers to each other with.
          expect(roaming.traveller!.realm.secret).toBe(
            onSite.guardian.realm.secret,
          );
        } finally {
          await Promise.all([local.close(), remote.close()]);
        }
      },
    );

    // --- what the credential is worth --------------------------------------
    it('stops a revoked node reconnecting on the guardian path', async () => {
      const doomed = await enrol('g-doomed');

      const admitted = await open(doomed.guardian);
      await admitted.close();

      await as('admin')
        .delete(
          `/realms/${realm.id}/confluxes/${doomed.conflux.id}/nodes/${doomed.node.id}`,
        )
        .expect(200);

      // Revocation is a row, and it takes effect on the next connect.
      await expect(open(doomed.guardian)).rejects.toThrow();
    });

    whenAttached(
      'stops a revoked node reconnecting at the traveller',
      async () => {
        const doomed = await enrol('t-doomed');

        const admitted = await open(doomed.traveller!);
        await admitted.close();

        await as('admin')
          .delete(
            `/realms/${realm.id}/confluxes/${doomed.conflux.id}/nodes/${doomed.node.id}`,
          )
          .expect(200);

        await expect(open(doomed.traveller!)).rejects.toThrow();
      },
    );

    whenAttached(
      'binds a traveller-path node to its own credential',
      async () => {
        const one = await enrol('t-one');
        const two = await enrol('t-two');

        // One node's token, presented with the other's NATS user. Both halves are
        // genuine; only their pairing is wrong.
        await expect(
          open({
            ...one.traveller!,
            nats: { ...one.traveller!.nats, creds: two.traveller!.nats.creds },
          }),
        ).rejects.toThrow();

        // And a credential whose seed does not match its JWT: the server checks
        // the nonce signature, so this is refused before the callout is even
        // asked -- which is what makes the JWT's subject a proven identity rather
        // than a value merely quoted.
        const seed =
          /-----BEGIN USER NKEY SEED-----[\s\S]*?-----END USER NKEY SEED-----/;
        const forged = two.traveller!.nats.creds!.replace(
          seed,
          one.traveller!.nats.creds!.match(seed)![0],
        );
        await expect(
          open({
            ...two.traveller!,
            nats: { ...two.traveller!.nats, creds: forged },
          }),
        ).rejects.toThrow();
      },
    );

    it('revokes every node when the address itself is withdrawn', async () => {
      const withdrawn = await enrol('g-withdrawn');

      const revoked = body<RevocationView>(
        await as('admin')
          .delete(`/realms/${realm.id}/confluxes/${withdrawn.conflux.id}`)
          .expect(200),
      );

      expect(revoked.conflux.status).toBe('revoked');
      expect(revoked.nodesRevoked).toBeGreaterThan(0);
      await expect(open(withdrawn.guardian)).rejects.toThrow();
    });
  });

  // ==========================================================================
  describe('GET /guardian', () => {
    it('reports what this deployment is enrolled as', async () => {
      const status = body<GuardianStatusView>(
        await as('auditor').get('/guardian').expect(200),
      );
      const { credential } = deployment.staged;

      expect(status.guardian.id).toBe(credential.guardian.id);
      expect(status.guardian.tier).toBe(credential.guardian.tier);
      expect(status.node.nodeId).toBe(credential.node.nodeId);
      expect(status.confluxAuthTtlSeconds).toBe(300);
    });
  });
});
