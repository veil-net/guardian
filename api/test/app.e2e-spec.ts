import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import request from 'supertest';

import { exportLogs, observedFlow } from '../src/testing/otlp';
import {
  blocker,
  deploy,
  renewalAnswer,
  secret,
  withSigner,
  type Deployment,
} from './support/deployment';
import { body, caller } from './support/api';
import { confluxSource } from './support/conflux';
import {
  claims,
  GUARDIAN_AUDIENCE,
  provision,
  type Keycloak,
  type Who,
} from './support/keycloak';

/**
 * The deployment, end to end, against its own images.
 *
 * Postgres, Keycloak in strict FIPS, and the API with a real `anchord` inside
 * it, brought up from a clean database on every run, on a network with no
 * egress. The realm credential is the CI tree's (`ci/tree/guardian.credentials`),
 * beneath which the anchord pinned to that tree signs, so what the API verifies
 * is a chain that was actually signed rather than a document shaped like one,
 * and traveller is a stub built from its contract.
 *
 * Nothing is mocked and nothing is skipped. A machine that cannot bring this up
 * fails the run rather than passing a suite that covered nothing.
 */
jest.setTimeout(600_000);

interface GuardianStatusView {
  adopted: boolean;
  tier?: string | null;
  realmId?: string;
  pathLen?: number;
  notAfter?: string;
  severedAt?: string | null;
  renewal?: 'online' | 'offline' | 'failed';
  cut?: boolean;
  lastRenewalAt?: string | null;
  lastRenewalError?: string | null;
}

interface RealmView {
  id: string;
  parentRealmId: string | null;
  depth: number;
  name: string;
  realmId: string;
  pathLen: number;
  cidr: string;
  status: string;
  notAfter: string;
}

interface NodeView {
  id: string;
  realmId: string;
  name: string;
  anchorId: string;
  role: string;
  publicAddr: string | null;
  address: string | null;
  notAfter: string;
  status: string;
}

interface CommissionedNodeView {
  node: NodeView;
  manifest: string;
  renewalUrl: string;
}

interface NodeTelemetryView {
  reporting: boolean;
  source: 'in-band' | 'otlp' | null;
  lastSeen: string | null;
  connections: number | null;
  peersKnown: number | null;
}

interface Manifest {
  formatVersion: number;
  kind: string;
  realm: string;
  genesis: string;
  identity: string;
  chain: string;
  notAfter: string;
  bootstrap: string[];
  taints: string[];
  renewalUrl: string;
  renewalAuth: string;
  renewalSecret: string;
  ipv4?: string;
  export?: Record<string, unknown>;
}

interface RenewalView {
  nodeId: string;
  at: string;
  outcome: string;
  reason: string | null;
  sourceAddr: string | null;
  presentedAnchorId: string | null;
}

const openManifest = (encoded: string): Manifest =>
  JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as Manifest;

describe('Guardian (e2e)', () => {
  let deployment: Deployment;
  let keycloak: Keycloak;

  const as = (who: Who) => caller(deployment, keycloak, who);

  /** No token at all, for the machine routes and the health probes. */
  const anonymous = () => request(deployment.apiUrl);

  /**
   * The guardian status once it satisfies `ready`. The renewal tick runs in the
   * background after boot, so a case about its outcome waits for it.
   */
  const statusWhen = async (
    ready: (status: GuardianStatusView) => boolean,
  ): Promise<GuardianStatusView> => {
    let status: GuardianStatusView = { adopted: false };
    // Every two seconds, well inside the API's per-caller rate limit.
    for (let i = 0; i < 45; i += 1) {
      status = body<GuardianStatusView>(
        await as('admin').get('/guardian').expect(200),
      );
      if (ready(status)) return status;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    throw new Error(`the status never settled: ${JSON.stringify(status)}`);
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

    console.log(
      [
        'credential: guardian.credentials, signed under the pinned anchord',
        `pathLen: ${deployment.tree.pathLen}`,
        `realm: ${deployment.realmId}`,
        `api: ${deployment.apiUrl}`,
      ].join('\n  '),
    );
  });

  afterAll(async () => {
    await deployment?.stop();
  });

  // ==========================================================================
  // health and the single migration
  // ==========================================================================

  describe('health', () => {
    it('answers liveness without a token', async () => {
      const response = await anonymous().get('/health').expect(200);

      expect(body<{ status: string }>(response).status).toBe('ok');
    });

    /**
     * Readiness is also the assertion that the one bootstrap migration
     * provisioned the database fully.
     *
     * The deployment runs Postgres with no volume, so every run starts against
     * an empty database; `DatabaseModule` refuses to serve unless `migrate()`
     * has run, and the API's own healthcheck is what compose gates on. A
     * migration that left a table out would present here rather than at the
     * first realm.
     */
    it('is ready, which means the single migration provisioned an empty database', async () => {
      const response = await anonymous().get('/health/ready').expect(200);
      const checks = body<{ checks: Record<string, { status: string }> }>(
        response,
      ).checks;

      for (const [name, check] of Object.entries(checks)) {
        expect([name, check.status]).toEqual([name, 'up']);
      }
    });
  });

  // ==========================================================================
  // authentication
  // ==========================================================================

  describe('authentication', () => {
    it('refuses an operator route with no token', async () => {
      await anonymous().get('/realms').expect(401);
    });

    /**
     * A token signed by a key Keycloak does not publish -- one rotated out, or
     * a forgery naming a kid of its own -- is a 401, and at once: the key
     * lookup used to drop jwks-rsa's callback and leave the request waiting
     * until the client gave up.
     */
    it('refuses a token whose key Keycloak does not publish, at once', async () => {
      const [, payload, signature] = keycloak.tokens.manager.split('.');
      const header = Buffer.from(
        JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'rotated-out' }),
      ).toString('base64url');

      await anonymous()
        .get('/realms')
        .set('Authorization', `Bearer ${header}.${payload}.${signature}`)
        .timeout(5_000)
        .expect(401);
    });

    it('refuses a genuine token minted for another audience', async () => {
      // A real Keycloak token from a real client in the same realm, with the
      // audience mapper left off. Signature-valid and still not for this API.
      await anonymous()
        .get('/realms')
        .set('Authorization', `Bearer ${keycloak.noAudienceToken}`)
        .expect(401);
    });

    /**
     * **What is actually in an operator's token**, asserted before anything is
     * concluded from a status code.
     *
     * `jwt.strategy.ts` reads `guardian_roles` and falls back to
     * `realm_access.roles`. Keycloak puts the latter in every token it issues,
     * already resolved through composites — so a token with no `guardian_roles`
     * claim at all authorises perfectly, and every role test below would pass
     * without the protocol mapper existing.
     *
     * These are seeded *users*, signing in through a client carrying
     * `guardian-app`'s own mappers, so the claim asserted here is the one a real
     * operator gets.
     */
    it('puts the effective role set in the guardian_roles claim', () => {
      const manager = claims(keycloak.tokens.manager);

      expect(manager.preferred_username).toBe(keycloak.usernames.manager);
      expect(manager.aud).toEqual(expect.arrayContaining([GUARDIAN_AUDIENCE]));

      // Granted guardian-manager and nothing else. The other two are the
      // composites resolving, in the claim rather than in a 200.
      expect(manager.guardian_roles).toEqual(
        expect.arrayContaining([
          'guardian-manager',
          'guardian-auditor',
          'guardian-user',
        ]),
      );
      expect(manager.guardian_roles).not.toContain('guardian-admin');

      // And the bottom of the ladder confers nothing but itself. Asserted by
      // exclusion because the claim also carries Keycloak's own defaults --
      // default-roles-guardian, offline_access, uma_authorization -- which
      // jwt.strategy.ts drops because they are not Guardian roles.
      const user = claims(keycloak.tokens.user).guardian_roles as string[];
      expect(user).toContain('guardian-user');
      expect(user).not.toContain('guardian-auditor');
      expect(user).not.toContain('guardian-manager');
      expect(user).not.toContain('guardian-admin');
    });

    /**
     * **The assumption the whole tier model rests on**, now at the guard.
     *
     * The four Keycloak realm roles are composites — admin ⊃ manager ⊃ auditor
     * ⊃ user — and every route declares only the lowest tier that may reach it.
     * That works if and only if the realm resolves composites into the token,
     * which the test above establishes, and `RolesGuard` then honours.
     *
     * Each seeded operator holds exactly one role, so this is a real test of
     * that: a token granted only `guardian-manager` reaching a
     * `@RequirePermission('guardian:read')` (user-level) route can only have got there through the
     * composites. If it were not so, every manager would get 403 on every
     * user-level route and the failure would be silent — `jwt.strategy.ts`
     * drops roles it does not recognise with a `debug` line.
     */
    it('resolves the composite hierarchy into the token', async () => {
      // Each of these routes requires user-level read permission and each of these
      // tokens carries exactly one role, none of which is guardian-user.
      for (const who of ['admin', 'manager', 'auditor'] as const) {
        await as(who).get('/guardian').expect(200);
        await as(who).get('/realms').expect(200);
      }

      // And the bottom of the ladder reaches the bottom rung on its own.
      await as('user').get('/guardian').expect(200);
    });

    it('does not let the hierarchy run upward', async () => {
      // user cannot reach manager; manager cannot reach admin. A composite
      // contains what is below it and nothing above.
      await as('user').get('/auth/admin-check').expect(403);
      await as('manager').get('/auth/admin-check').expect(403);
      await as('auditor').get('/auth/admin-check').expect(403);
      await as('admin').get('/auth/admin-check').expect(200);
    });

    it('gives an auditor read and refuses them every write', async () => {
      await as('auditor').get('/guardian').expect(200);

      // Reads everything, acts on nothing — which is what makes it usable as a
      // separation-of-duties role even though it sits inside the ladder.
      await as('auditor')
        .post('/realms')
        .send({ name: 'nope', cidr: '10.90.0.0/24' })
        .expect(403);
    });
  });

  // ==========================================================================
  // the ingested credential
  // ==========================================================================

  describe('the realm credential', () => {
    it('was ingested, and reports the signed pathLen rather than the tier', async () => {
      const status = body<GuardianStatusView>(
        await as('admin').get('/guardian').expect(200),
      );

      expect(status.adopted).toBe(true);
      expect(status.realmId).toBe(deployment.realmId);

      // Read back from a chain the API verified against the genesis it was
      // given, by issuing a probe anchor under it — not parsed out of the
      // document, and not derived from `tier`.
      expect(status.pathLen).toBe(deployment.tree.pathLen);
    });

    it('signs with an anchord pinned to the genesis it descends from, which signs under no other', async () => {
      // Everything else here is the API signing under the pin. This is the pin
      // refusing: the binary the image was built with, asked to issue under a
      // root of another tree.
      const refused = await withSigner(async (c) => {
        const stranger = await c.generateRealmRoot();
        const member = await c.generateIdentity();
        const now = BigInt(Date.now()) * 1_000_000n;
        return c
          .issueAnchorCred({
            root: { source: { $case: 'inline', inline: stranger.seed } },
            rootPassphrase: undefined,
            parentChain: Buffer.alloc(0),
            member: member.id,
            notBeforeUnixNanos: now,
            notAfterUnixNanos: now + 3_600_000_000_000n,
            caps: [],
            taints: [],
          })
          .then(
            () => null,
            (error: Error) => error,
          );
      });

      expect(refused?.message).toMatch(/pinned to a different genesis/);
    });

    it('returns no key material of any kind', async () => {
      const raw = (await as('admin').get('/guardian').expect(200)).text;

      // Neither by name nor by value: the realm's root key in either encoding,
      // and the secret half of the renewal token. Asked as a yes or no, so a
      // failure names which, and never prints the key it found.
      const { key, renewal } = deployment.tree.credential;
      for (const name of [
        'key',
        'rootSeed',
        'renewalToken',
        'telemetrySecret',
      ]) {
        expect(raw).not.toContain(name);
      }
      const values = {
        'root key, hex': key,
        'root key, base64': Buffer.from(key, 'hex').toString('base64'),
        'root key, base64url': Buffer.from(key, 'hex').toString('base64url'),
        'renewal secret': renewal!.token.split('.')[1],
      };
      for (const [what, value] of Object.entries(values)) {
        expect({ [what]: raw.includes(value) }).toEqual({ [what]: false });
      }
    });

    /**
     * **The property the whole product rests on.**
     *
     * The run's copy of the given credential, its renewal pair pointed at the
     * stub, is due for renewal, and the stub
     * answers 503 until a later case says otherwise, so the one outbound call
     * this deployment makes has failed by the time these run. Everything below
     * still works: sub-realms are minted, nodes are commissioned, and
     * credentials are renewed — all with a realm root this deployment holds.
     */
    it('records a failed delegation renewal without stopping anything', async () => {
      const status = await statusWhen((s) => s.renewal === 'failed');

      expect(status.adopted).toBe(true);
      expect(status.cut).toBe(false);
      expect(status.lastRenewalError).toMatch(
        /^503 from https:\/\/traveller\//,
      );

      // What traveller's contract asks for: the route, the method, and the
      // renewal token as the bearer, verbatim.
      const [sent] = deployment.traveller.requests();
      const { credential } = deployment.tree;
      expect(sent.method).toBe('POST');
      expect(sent.path).toBe(new URL(credential.renewal!.url).pathname);
      expect(sent.authorization).toBe(`Bearer ${credential.renewal!.token}`);
    });
  });

  // ==========================================================================
  // the realm tree
  // ==========================================================================

  describe('realms', () => {
    let office: RealmView;
    let field: RealmView;

    it('has exactly one root, which is the realm the credential delegated', async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      const roots = realms.filter((r) => r.parentRealmId === null);

      expect(roots).toHaveLength(1);
      expect(roots[0].realmId).toBe(deployment.realmId);
      expect(roots[0].depth).toBe(0);
    });

    it('mints a sub-realm, spending one level of the delegation budget', async () => {
      office = body<RealmView>(
        await as('admin')
          .post('/realms')
          .send({ name: 'office', cidr: '10.20.0.0/24' })
          .expect(201),
      );

      expect(office.depth).toBe(1);
      expect(office.parentRealmId).not.toBeNull();
      // One less than its parent's: every sub-realm spends a level.
      expect(office.pathLen).toBe(deployment.tree.pathLen - 1);
      expect(office.realmId).toMatch(/^realm/);
    });

    /**
     * **Two sub-realms may use the same range, and nothing refuses it.**
     *
     * This used to be impossible: the realms table carried a gist exclusion
     * constraint keeping active ranges disjoint. It was right for one flat
     * fabric and is wrong here — an anchor only resolves the addresses of
     * anchors it may exchange data with, and that set is one realm, so the same
     * 10.20.0.5 in two sub-realms is two addresses that never meet.
     */
    it('accepts a second sub-realm on the same address range', async () => {
      field = body<RealmView>(
        await as('admin')
          .post('/realms')
          .send({ name: 'field', cidr: '10.20.0.0/24' })
          .expect(201),
      );

      expect(field.cidr).toBe(office.cidr);
      expect(field.realmId).not.toBe(office.realmId);
    });

    /**
     * The budget is signed and cannot be widened by asking.
     *
     * `office` was delegated at 0, so a sub-realm of it cannot exist. Guardian
     * does not offer a parent field at all — there is one place a sub-realm is
     * delegated from — so what this checks is that the guardian realm's own
     * budget is what bounds the tree, and that running out is a refusal naming
     * the tier rather than a chain anchor rejects later.
     */
    it('refuses a duplicate name, and refuses a range with host bits set', async () => {
      await as('admin')
        .post('/realms')
        .send({ name: 'office', cidr: '10.30.0.0/24' })
        .expect(409);

      await as('admin')
        .post('/realms')
        .send({ name: 'bad', cidr: '10.31.0.1/24' })
        .expect(400);
    });

    /**
     * Every manifest in such a realm would fail `conflux enrol`, which takes no
     * address a host does not send from (`ParseOverlayIPv4`) and none in the
     * pool anchor translates IPv4 peers in.
     */
    it('refuses a range conflux would put on no machine', async () => {
      for (const cidr of [
        '127.0.0.0/24',
        '169.254.10.0/24',
        '224.0.0.0/24',
        '198.19.0.0/24',
      ]) {
        const res = await as('admin')
          .post('/realms')
          .send({ name: 'unusable', cidr })
          .expect(400);
        expect(body<{ message: string }>(res).message).toContain('overlaps');
      }
    });

    it('refuses to archive the guardian realm', async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      const root = realms.find((r) => r.parentRealmId === null)!;

      await as('admin').delete(`/realms/${root.id}`).expect(409);
    });
  });

  // ==========================================================================
  // nodes
  // ==========================================================================

  describe('nodes', () => {
    let realmId: string;
    let subRealmId: string;
    let commissioned: CommissionedNodeView;
    let manifest: Manifest;

    beforeAll(async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      realmId = realms.find((r) => r.parentRealmId === null)!.id;
      subRealmId = realms.find((r) => r.name === 'office')!.id;
    });

    it('requires a public address on a node in the guardian realm', async () => {
      // A genesis node exists to be dialed. One without an address is a
      // bootstrap entry that answers nothing, so it is refused rather than
      // minted and discovered later.
      await as('admin')
        .post(`/realms/${realmId}/nodes`)
        .send({ name: 'unreachable' })
        .expect(400);
    });

    it('refuses a public address on a node in a sub-realm', async () => {
      // The other direction, and an error for the same reason: both are somebody
      // believing something untrue about their tree.
      await as('admin')
        .post(`/realms/${subRealmId}/nodes`)
        .send({ name: 'not-a-bootstrap', publicAddr: 'example.gov:4700' })
        .expect(400);
    });

    it('commissions a genesis node and derives its role from the realm', async () => {
      commissioned = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'genesis-1', publicAddr: 'guardian.example.gov:4700' })
          .expect(201),
      );

      // Derived, never accepted: there is no `role` in the request body at all.
      expect(commissioned.node.role).toBe('genesis');
      expect(commissioned.node.anchorId).toMatch(/^anchor/);
      expect(commissioned.node.address).toBeTruthy();
    });

    it('writes a manifest conflux can actually use', () => {
      manifest = openManifest(commissioned.manifest);

      // Compared for equality on the other side, both of them.
      expect(manifest.formatVersion).toBe(1);
      expect(manifest.kind).toBe('anchor');

      // The inline raw seed. Decomposed to a file and named with -identity it is
      // refused as "identity: file is corrupt".
      // 64 bytes: the signing seed and the transport secret beside it.
      expect(manifest.identity).toMatch(/^[0-9a-f]{128}$/);

      expect(manifest.chain.length).toBeGreaterThan(0);
      expect(manifest.realm).toBe(deployment.realmId);
      // anchor reads no telemetry secret any more, and a manifest carries none.
      expect(manifest).not.toHaveProperty('telemetrySecret');
    });

    /**
     * **`renewalUrl` is always set.**
     *
     * conflux treats a manifest with no renewal fields as fixed-term and never
     * renews it, and refuses one with `renewalAuth` but no URL at import. So an
     * omitted field would leave a node to lapse at the end of its first window.
     */
    it('always sets renewalUrl, and names this node in it', () => {
      expect(manifest.renewalUrl).toBeTruthy();
      expect(manifest.renewalUrl).toContain(
        `/nodes/${commissioned.node.id}/credential`,
      );
      expect(manifest.renewalUrl).toBe(commissioned.renewalUrl);
    });

    it('asks for the bearer scheme conflux implements, and carries the bearer', () => {
      expect(manifest.renewalAuth).toBe('node-secret');
      expect(
        manifest.renewalSecret.startsWith(`${commissioned.node.id}.`),
      ).toBe(true);
    });

    it('commissions a member node in a sub-realm, into that realm', async () => {
      // `manager`, not `user`. A user is handed a manifest; a manager is who
      // hands it out.
      const member = body<CommissionedNodeView>(
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'gateway-1' })
          .expect(201),
      );

      expect(member.node.role).toBe('member');
      expect(member.node.publicAddr).toBeNull();

      const document = openManifest(member.manifest);

      // A sub-realm node is admitted to the sub-realm, not to the guardian's.
      expect(document.realm).not.toBe(deployment.realmId);

      // And it bootstraps from the genesis tier, which is why that tier exists:
      // a bootstrap pointing upstream stops answering when the delegation above
      // lapses, and the operator's own never does.
      expect(document.bootstrap).toContain('guardian.example.gov:4700');
    });

    it('allocates the same address in two realms that share a range', async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      const fieldId = realms.find((r) => r.name === 'field')!.id;

      const inField = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${fieldId}/nodes`)
          .send({ name: 'gateway-1' })
          .expect(201),
      );

      const office = body<NodeView[]>(
        await as('admin').get(`/realms/${subRealmId}/nodes`).expect(200),
      );

      // Same address, two realms, and neither is a conflict: an address is only
      // resolved among anchors that may exchange data.
      expect(inField.node.address).toBe(office[0].address);
    });

    /**
     * **The whole point of carrying taints at all.**
     *
     * conflux mints a taint for a machine whose configuration has none, and says
     * so, because "no taint" is not "no restriction" — it is the realm's shared
     * compartment. That is right for a laptop and wrong for a fleet: every
     * commissioned machine would mint a *different* label and come up unable to
     * reach any of the others, with nothing anywhere saying why. So the guardian
     * has to be able to decide, and the decision has to reach the document.
     */
    it('carries the compartment a machine was commissioned into', async () => {
      const taints = ['site-alpha', 'tier-2'];

      const withTaints = body<CommissionedNodeView>(
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'compartmented-1', taints })
          .expect(201),
      );

      expect(openManifest(withTaints.manifest).taints).toEqual(taints);

      // And sealed, so it is not in the response body — same rule as the
      // identity seed and the renewal bearer, because a compartment map read
      // across a fleet says which machines can reach which.
      expect(JSON.stringify(withTaints.node)).not.toContain('site-alpha');
    });

    it('leaves taints empty when nobody decided, rather than inventing one', async () => {
      const plain = body<CommissionedNodeView>(
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'uncompartmented-1' })
          .expect(201),
      );

      // Empty is the realm's default compartment, which conflux takes as it
      // is for a credential it did not issue itself. A label chosen here would
      // be a compartment nobody asked for, decided silently.
      expect(openManifest(plain.manifest).taints).toEqual([]);
    });

    it('refuses a taint conflux could not carry', async () => {
      // A comma would split one label into two compartments on the other side.
      await as('manager')
        .post(`/realms/${subRealmId}/nodes`)
        .send({ name: 'bad-taint-1', taints: ['site alpha'] })
        .expect(400);

      await as('manager')
        .post(`/realms/${subRealmId}/nodes`)
        .send({ name: 'bad-taint-2', taints: ['a,b'] })
        .expect(400);

      // `+` and `@` bind a served network to compartments, `SUBNET@a+b`, so
      // conflux refuses both in a label at import.
      for (const taint of ['a+b', 'lab@site']) {
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'bad-taint-3', taints: [taint] })
          .expect(400);
      }
    });

    /**
     * An operator who has already written a machine into a firewall says which
     * address it holds, rather than editing every rule around what the allocator
     * happened to pick.
     */
    it('honours an address that was asked for, and refuses two that cannot be', async () => {
      const pinned = body<CommissionedNodeView>(
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'pinned-1', address: '10.20.0.200' })
          .expect(201),
      );

      expect(pinned.node.address).toBe('10.20.0.200');
      expect(openManifest(pinned.manifest).ipv4).toBe('10.20.0.200/24');

      // Held by an active node: a caller who has the wrong machine.
      await as('manager')
        .post(`/realms/${subRealmId}/nodes`)
        .send({ name: 'pinned-2', address: '10.20.0.200' })
        .expect(409);

      // Outside the realm's range: a caller who has the wrong realm. Different
      // status because it is a different mistake with a different fix.
      await as('manager')
        .post(`/realms/${subRealmId}/nodes`)
        .send({ name: 'pinned-3', address: '192.0.2.5' })
        .expect(400);
    });

    it('never puts sealed material in a listing', async () => {
      const raw = (
        await as('admin').get(`/realms/${realmId}/nodes`).expect(200)
      ).text;

      for (const forbidden of [
        'identitySeed',
        'renewalSecret',
        'collectorSecret',
        'chain',
      ]) {
        expect(raw).not.toContain(forbidden);
      }
    });
  });

  // ==========================================================================
  // the collector
  // ==========================================================================

  describe('the collector', () => {
    let realmId: string;
    let manifest: Manifest;

    beforeAll(async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      realmId = realms.find((r) => r.name === 'office')!.id;

      const node = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'reporter' })
          .expect(201),
      );
      manifest = openManifest(node.manifest);
    });

    it('tells a node where to report, in the shape anchor parses', () => {
      expect(manifest.export).toBeDefined();

      const config = manifest.export!;

      expect(config.enabled).toBe(true);
      expect(config.endpoint).toBe(deployment.otlpEndpoint);
      expect(config.metrics).toBe(true);
      // Flow records on by default, for every node guardian commissions.
      expect(config.flows).toBe(true);

      // host:port, never a URL. anchor decides the scheme from `insecure`, and
      // a URL here would reach every node in a manifest and fail on each of
      // them, weeks apart.
      expect(String(config.endpoint)).not.toContain('://');
    });

    it('commissions a node with flows off when asked, and says so', async () => {
      const quiet = body<CommissionedNodeView & { node: { flows: boolean } }>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'no-flows', flows: false })
          .expect(201),
      );

      expect(quiet.node.flows).toBe(false);
      // Metrics still: only the flow records are off.
      expect(openManifest(quiet.manifest).export).toMatchObject({
        metrics: true,
        flows: false,
      });

      // And the panel's flow route says so rather than showing an empty table.
      const flows = body<{ exportsFlows: boolean }>(
        await as('auditor')
          .get(`/realms/${realmId}/nodes/${quiet.node.id}/flows`)
          .expect(200),
      );
      expect(flows.exportsFlows).toBe(false);
    });

    it("serves a node's panel: in-band and history to users, flows to auditors", async () => {
      const nodes = body<{ id: string }[]>(
        await as('admin').get(`/realms/${realmId}/nodes`).expect(200),
      );
      const route = `/realms/${realmId}/nodes/${nodes[0].id}`;

      // No machine runs in this suite, so nothing has answered yet.
      const answered = body<{ inBand: { state: string }; answer: unknown }>(
        await as('user').get(`${route}/in-band`).expect(200),
      );
      expect(['running', 'starting']).toContain(answered.inBand.state);
      expect(answered.answer).toBeNull();

      const history = body<{ prometheus: string; charts: unknown[] }>(
        await as('user').get(`${route}/metrics?range=6h`).expect(200),
      );
      expect(history.prometheus).toBe('ok');
      expect(history.charts.length).toBeGreaterThan(70);
      await as('user').get(`${route}/metrics?range=forever`).expect(400);

      await as('auditor').get(`${route}/flows?window=1h`).expect(200);
      await as('user').get(`${route}/flows`).expect(403);

      // The realm's last hour, for the Telemetry page's live card.
      const hour = body<{ prometheus: string; connections: unknown[] }>(
        await as('user').get(`/realms/${realmId}/telemetry/hour`).expect(200),
      );
      expect(hour.prometheus).toBe('ok');
      expect(Array.isArray(hour.connections)).toBe(true);
    });

    it('gives each node its own collector credential, not the fleet one', async () => {
      const second = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'reporter-2' })
          .expect(201),
      );

      const headers = manifest.export!.headers as Record<string, string>;
      const theirs = openManifest(second.manifest).export!.headers as Record<
        string,
        string
      >;

      expect(headers.authorization).toMatch(/^Basic /);
      // Per node is what makes revoking one machine possible: a shared token
      // would cost rotating every machine, and rotating means restarting each
      // of them, because the export block is start-time configuration.
      expect(theirs.authorization).not.toBe(headers.authorization);
    });

    it('is a credential this collector would actually accept', () => {
      const headers = manifest.export!.headers as Record<string, string>;
      const [nodeId, secret] = Buffer.from(
        headers.authorization.replace('Basic ', ''),
        'base64',
      )
        .toString('utf8')
        .split(':');

      // The username is the node id, which makes each node's line in the
      // collector's token file its own, and the secret is the sealed per-node
      // one -- not the renewal bearer. Two secrets, deliberately: the
      // collector is the edge-facing service every machine talks to, and one
      // secret for both would mean its compromise yields chain-minting
      // authority.
      expect(nodeId).toMatch(/^[0-9a-f-]{36}$/);
      expect(secret).not.toBe(manifest.renewalSecret);
      expect(secret.length).toBeGreaterThan(20);
    });
  });

  // ==========================================================================
  // the post-quantum inventory
  // ==========================================================================

  /**
   * Observed flows in, as the collector hands them over, and the inventory out,
   * to auditors only. No machine observes anything in this suite, so the batch
   * is the one the collector would send for one: anchor's records, as
   * `src/testing/otlp.ts` builds them, for a node commissioned here.
   */
  describe('the post-quantum inventory', () => {
    const P = 'anchor.observed_flow.';
    let realmId: string;
    let nodeId: string;
    let inventoryToken: string;

    interface ServiceRowView {
      id: string;
      server: string;
      port: number;
      risk: string;
      blocker: string | null;
      machines: number;
    }

    const ingest = (batch: object, bearer = inventoryToken) =>
      anonymous()
        .post('/otlp/v1/logs')
        .set('Authorization', `Bearer ${bearer}`)
        .send(batch);

    beforeAll(async () => {
      inventoryToken = secret('inventory_token')!;

      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      realmId = realms.find((r) => r.name === 'office')!.id;

      nodeId = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'observer' })
          .expect(201),
      ).node.id;
    });

    it('takes the collector’s batch with its bearer, and nothing without it', async () => {
      const batch = exportLogs({ id: nodeId, name: 'observer' }, [
        observedFlow({ [`${P}id`]: 1 }),
        observedFlow({
          [`${P}id`]: 2,
          'server.address': 'legacy.example.gov',
          [`${P}key_exchange`]: 'classical',
          [`${P}group`]: 'x25519',
          [`${P}standing`]: undefined,
          [`${P}lagging`]: 'server',
          [`${P}tls.key_share_groups`]: ['X25519MLKEM768', 'x25519'],
        }),
      ]);

      await anonymous().post('/otlp/v1/logs').send(batch).expect(401);
      await ingest(batch, 'x'.repeat(inventoryToken.length)).expect(401);
      expect(body<object>(await ingest(batch).expect(200))).toEqual({});

      // A node this guardian never commissioned is dropped, not refused.
      await ingest(
        exportLogs({ id: '6f1c2a5e-0000-4000-8000-00000000dead' }, [
          observedFlow({ 'server.address': 'stranger.example.gov' }),
        ]),
      ).expect(200);
    });

    /** When the store's whole-record case's first record ended, and started. */
    const whole = { end: Date.now() - 60_000 };

    it('keeps each record whole in the flow store, once however often it is sent', async () => {
      const batch = exportLogs({ id: nodeId, name: 'observer' }, [
        observedFlow(
          { [`${P}id`]: 101, 'user.name': 'store-check' },
          { start: whole.end - 30_000, end: whole.end },
        ),
        observedFlow({
          [`${P}id`]: 102,
          [`${P}source`]: 'overlay',
          'anchor.peer': 'anchorpeer1',
          [`${P}relays`]: ['relayone'],
          'user.name': 'store-check',
        }),
      ]);
      // The collector sends a batch again after a 503: stored once.
      await ingest(batch).expect(200);
      await ingest(batch).expect(200);

      const rows = deployment.sql(
        `SELECT flow_id, realm_id, source, client_address, process, pid, relays, details->>'tls.curve' FROM flow_records WHERE user_name = 'store-check' ORDER BY flow_id`,
      );
      expect(rows).toEqual([
        [
          '101',
          realmId,
          'interfaces',
          '192.0.2.10',
          'curl',
          '4242',
          '',
          'X25519MLKEM768',
        ],
        [
          '102',
          realmId,
          'overlay',
          '192.0.2.10',
          'curl',
          '4242',
          '{relayone}',
          'X25519MLKEM768',
        ],
      ]);

      // A node this guardian never commissioned left nothing behind.
      expect(
        deployment.sql(
          `SELECT count(*) FROM flow_records WHERE server = 'stranger.example.gov'`,
        ),
      ).toEqual([['0']]);
    });

    it('keeps the record that ends a flow beside its last active one, and drops a revoked node’s and a record from the future', async () => {
      // anchor's last `active` record of a flow runs to its tick; the record
      // that ends it idle, with no packet since, starts and ends at that tick.
      const tick = Date.now() - 120_000;
      const pair = exportLogs({ id: nodeId, name: 'observer' }, [
        observedFlow(
          {
            [`${P}id`]: 103,
            [`${P}end_reason`]: 'active',
            'user.name': 'store-pair',
          },
          { start: tick - 60_000, end: tick },
        ),
        observedFlow(
          {
            [`${P}id`]: 103,
            [`${P}end_reason`]: 'idle',
            'user.name': 'store-pair',
          },
          { start: tick, end: tick },
        ),
        // A host whose clock is a day ahead: it would outlive the retention.
        observedFlow(
          { [`${P}id`]: 104, 'user.name': 'store-future' },
          { end: Date.now() + 86_400_000 },
        ),
      ]);
      await ingest(pair).expect(200);
      await ingest(pair).expect(200);
      expect(
        deployment.sql(
          `SELECT end_reason FROM flow_records WHERE user_name = 'store-pair' ORDER BY start_time`,
        ),
      ).toEqual([['active'], ['idle']]);
      expect(
        deployment.sql(
          `SELECT count(*) FROM flow_records WHERE user_name = 'store-future'`,
        ),
      ).toEqual([['0']]);

      // A node revoked is dropped as one never commissioned is.
      const retired = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'retired' })
          .expect(201),
      ).node.id;
      await as('admin')
        .delete(`/realms/${realmId}/nodes/${retired}`)
        .expect(200);
      await ingest(
        exportLogs({ id: retired, name: 'retired' }, [
          observedFlow({ [`${P}id`]: 105, 'user.name': 'store-revoked' }),
        ]),
      ).expect(200);
      expect(
        deployment.sql(
          `SELECT count(*) FROM flow_records WHERE user_name = 'store-revoked'`,
        ),
      ).toEqual([['0']]);
    });

    it('answers an auditor’s queries of the store, and a user none', async () => {
      // A record of another realm's node, which no query of this realm answers.
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      const fieldId = realms.find((r) => r.name === 'field')!.id;
      const elsewhere = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${fieldId}/nodes`)
          .send({ name: 'elsewhere' })
          .expect(201),
      ).node.id;
      await ingest(
        exportLogs({ id: elsewhere, name: 'elsewhere' }, [
          observedFlow({ [`${P}id`]: 201, 'user.name': 'store-check' }),
        ]),
      ).expect(200);
      const [[otherId]] = deployment.sql(
        `SELECT id FROM flow_records WHERE node_id = '${elsewhere}'`,
      );

      const page = body<{
        records: { id: string; process: string; clientAddress: string }[];
        next: string | null;
        untrusted: string[];
      }>(
        await as('auditor')
          .post(`/realms/${realmId}/flow-records/search`)
          .send({
            user: ['store-check'],
            clientAddress: '192.0.2.0/24',
            fields: ['process', 'clientAddress'],
            sort: 'end',
            limit: 1,
          })
          .expect(200),
      );
      expect(page.records).toEqual([
        expect.objectContaining({
          process: 'curl',
          clientAddress: '192.0.2.10',
        }),
      ]);
      expect(page.untrusted).toContain('process');
      // The second record, on the next page, and no third: the other
      // realm's is not among them.
      const rest = body<{ records: { id: string }[]; next: string | null }>(
        await as('auditor')
          .post(`/realms/${realmId}/flow-records/search`)
          .send({ user: ['store-check'], limit: 1, cursor: page.next })
          .expect(200),
      );
      expect(rest.records).toHaveLength(1);
      expect(rest.records[0].id).not.toBe(page.records[0].id);
      expect(rest.next).toBeNull();
      expect([page.records[0].id, rest.records[0].id]).not.toContain(otherId);

      const summary = body<{
        groups: {
          key: { process: string; time: string };
          flows: number;
          records: number;
        }[];
        untrusted: string[];
      }>(
        await as('auditor')
          .post(`/realms/${realmId}/flow-records/summarize`)
          .send({
            user: ['store-check'],
            groupBy: ['process', 'time'],
            bucket: '1h',
          })
          .expect(200),
      );
      expect(summary.groups).toHaveLength(1);
      expect(summary.groups[0]).toMatchObject({
        key: { process: 'curl' },
        flows: 2,
        records: 2,
      });
      // A bucket in ISO 8601, as every time the API answers.
      expect(summary.groups[0].key.time).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/,
      );
      expect(summary.untrusted).toEqual(
        expect.arrayContaining(['process', 'user']),
      );

      // Nothing was there the day before, so every group is new.
      const now = Date.now();
      const compared = body<{ groups: { key: { serverName: string } }[] }>(
        await as('auditor')
          .post(`/realms/${realmId}/flow-records/compare`)
          .send({
            user: ['store-check'],
            baselineFrom: new Date(now - 2 * 86_400_000).toISOString(),
            baselineTo: new Date(now - 86_400_000).toISOString(),
            groupBy: ['process', 'serverName'],
          })
          .expect(200),
      );
      expect(compared.groups.map((g) => g.key.serverName)).toEqual([
        'api.example.com',
      ]);

      // What the baseline had is not new, a missing key (no unit) matching a
      // missing key; what it never had is.
      await ingest(
        exportLogs({ id: nodeId, name: 'observer' }, [
          observedFlow(
            { [`${P}id`]: 106, 'user.name': 'store-compare' },
            { end: now - 2 * 86_400_000 },
          ),
          observedFlow({ [`${P}id`]: 107, 'user.name': 'store-compare' }),
          observedFlow({
            [`${P}id`]: 108,
            'user.name': 'store-compare',
            'process.executable.name': 'wget',
          }),
        ]),
      ).expect(200);
      const fresh = body<{
        groups: { key: { process: string; unit: string | null } }[];
      }>(
        await as('auditor')
          .post(`/realms/${realmId}/flow-records/compare`)
          .send({
            user: ['store-compare'],
            baselineFrom: new Date(now - 3 * 86_400_000).toISOString(),
            baselineTo: new Date(now - 86_400_000).toISOString(),
            groupBy: ['process', 'unit'],
          })
          .expect(200),
      );
      expect(fresh.groups.map((g) => g.key)).toEqual([
        { process: 'wget', unit: null },
      ]);

      // One record whole: every field as it came.
      const [[wholeId]] = deployment.sql(
        `SELECT id FROM flow_records WHERE user_name = 'store-check' AND flow_id = 101`,
      );
      expect(
        body<Record<string, unknown>>(
          await as('auditor')
            .get(`/realms/${realmId}/flow-records/${wholeId}`)
            .expect(200),
        ),
      ).toEqual({
        id: wholeId,
        nodeId,
        flowId: '101',
        endReason: 'closed',
        startTime: new Date(whole.end - 30_000).toISOString(),
        endTime: new Date(whole.end).toISOString(),
        source: 'interfaces',
        role: 'client',
        interfaceIndex: 2,
        networkType: 'ipv4',
        transport: 'tcp',
        ipProtocol: 6,
        clientAddress: '192.0.2.10',
        clientPort: 50_123,
        server: 'api.example.com',
        serverIp: '203.0.113.5',
        serverPort: 443,
        serverName: 'api.example.com',
        protocol: 'tls',
        appProtocol: null,
        payload: null,
        joined: false,
        incomplete: false,
        keyExchange: 'hybrid',
        group: 'X25519MLKEM768',
        standing: 'nist',
        lagging: null,
        clientOfferedPq: true,
        authentication: 'unobservable',
        tlsVersion: 'TLS 1.3',
        cipher: 'TLS_AES_128_GCM_SHA256',
        process: 'curl',
        pid: 4242,
        userId: '1000',
        userName: 'store-check',
        unit: null,
        peer: null,
        relays: null,
        clientIpv4: null,
        serverIpv4: null,
        espClientSpi: null,
        espServerSpi: null,
        bytesToServer: 1_400,
        bytesToClient: 9_800,
        packetsToServer: 12,
        packetsToClient: 15,
        details: {
          'tls.protocol.name': 'tls',
          'tls.curve': 'X25519MLKEM768',
          'tls.resumed': false,
          'tls.supported_groups': ['X25519MLKEM768', 'x25519', 'secp256r1'],
          'tls.key_share_groups': ['X25519MLKEM768', 'x25519'],
          'tls.signature_schemes': ['ECDSAWithP256AndSHA256', 'PSSWithSHA256'],
          'tls.alpn': ['h2', 'http/1.1'],
          'tls.ech': false,
          'tls.client.supported_ciphers': [
            'TLS_AES_128_GCM_SHA256',
            'TLS_AES_256_GCM_SHA384',
            'TLS_CHACHA20_POLY1305_SHA256',
          ],
        },
        nodeName: 'observer',
      });
      // Another realm's record is no record of this one.
      await as('auditor')
        .get(`/realms/${realmId}/flow-records/${otherId}`)
        .expect(404);

      const coverage = body<{ nodes: { nodeId: string; state: string }[] }>(
        await as('auditor')
          .get(`/realms/${realmId}/flow-records/coverage`)
          .expect(200),
      );
      expect(coverage.nodes.find((n) => n.nodeId === nodeId)?.state).toBe(
        'observing',
      );
      expect(coverage.nodes.map((n) => n.nodeId)).not.toContain(elsewhere);

      await as('user')
        .post(`/realms/${realmId}/flow-records/search`)
        .send({})
        .expect(403);
      await as('auditor')
        .post(`/realms/${realmId}/flow-records/search`)
        .send({ from: new Date(now - 8 * 86_400_000).toISOString() })
        .expect(400);
    });

    it('keeps findings for an agent to report and a person to decide, and shows a user none', async () => {
      // No agent has reported yet: an auditor reads an empty page.
      expect(
        body<{ items: unknown[]; next: string | null }>(
          await as('auditor')
            .get(`/findings?realm=${realmId}&limit=1`)
            .expect(200),
        ),
      ).toEqual({ items: [], next: null });
      // A cursor no page gave is refused as one, not run against the store.
      const forged = Buffer.from(
        `${new Date().toISOString()}|not-a-uuid`,
      ).toString('base64url');
      await as('auditor').get(`/findings?cursor=${forged}`).expect(400);
      // The figures, every statement of them run against Postgres.
      const from = new Date(
        Math.floor(Date.now() / 86_400_000) * 86_400_000 - 6 * 86_400_000,
      ).toISOString();
      expect(
        body<Record<string, unknown>>(
          await as('auditor')
            .get(
              `/findings/summary?realm=${realmId}&days=7&from=${from}&tz=Europe/London`,
            )
            .expect(200),
        ),
      ).toMatchObject({
        from,
        days: 7,
        open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        openByCategory: {},
        newLastWeek: 0,
        closedByAgentLastWeek: 0,
        acknowledgeMedianMinutes: null,
      });
      // A person, however privileged, does not report: the agent's account does.
      const refused = await as('manager')
        .post(`/realms/${realmId}/findings`)
        .send({
          title: 'Port scan',
          summary: 'A person tried to report this.',
          severity: 'low',
          category: 'scanning',
          confidence: 'low',
          queries: [
            { tool: 'search_flow_records', arguments: {}, label: null },
          ],
        })
        .expect(403);
      expect(JSON.stringify(refused.body)).toMatch(/service account/);
      await as('user').get('/findings').expect(403);
    });

    it('shows each agent task never checked in, before anyone links an agent', async () => {
      type State = { task: string; cadenceMinutes: number; state: string };
      expect(
        body<State[]>(await as('auditor').get('/agent/tasks').expect(200)),
      ).toEqual([
        expect.objectContaining({
          task: 'hunt',
          cadenceMinutes: 60,
          state: 'never',
        }),
        expect.objectContaining({
          task: 'quantum-safety',
          cadenceMinutes: 10080,
          state: 'never',
        }),
      ]);
      // A schedule is a linked agent's, and only its owner's to set.
      await as('admin')
        .put('/agent/tasks/hunt')
        .send({ cadenceMinutes: 30 })
        .expect(404);
      await as('auditor')
        .put('/agent/tasks/hunt')
        .send({ cadenceMinutes: 30 })
        .expect(403);
      // A run is an agent's to check in, never a person's.
      await as('admin')
        .post('/agent/check-ins')
        .send({
          task: 'hunt',
          from: new Date(Date.now() - 3_600_000).toISOString(),
          to: new Date().toISOString(),
          realms: [realmId],
          recordsExamined: 0,
          findingsWritten: 0,
          summary: 'A person trying.',
        })
        .expect(403);
      await as('user').get('/agent/tasks').expect(403);
      // No runs yet, paged as every log; a cursor no page gave is refused.
      expect(
        body<{ items: unknown[]; next: string | null }>(
          await as('auditor').get('/agent/runs?task=hunt').expect(200),
        ),
      ).toEqual({ items: [], next: null });
      await as('auditor')
        .get(
          `/agent/runs?task=hunt&cursor=${Buffer.from('2026-12-13T00:00:00.000Z|x').toString('base64url')}`,
        )
        .expect(400);
    });

    it('has no agent account for anyone until they turn a task on, and gives a manager’s no more than the manager holds', async () => {
      for (const who of ['admin', 'manager', 'auditor'] as const) {
        expect(
          body<{ account: unknown; tasks: Record<string, boolean> }>(
            await as(who).get('/agent/account').expect(200),
          ),
        ).toEqual({
          account: null,
          tasks: { hunt: false, 'quantum-safety': false },
          blockNodes: false,
          // Where an AI client may return once a link is approved: the defaults.
          redirectUris: [
            'https://claude.ai/api/mcp/auth_callback',
            'https://claude.com/api/mcp/auth_callback',
            'https://chatgpt.com/connector_platform_oauth_redirect',
          ],
        });
      }
      expect(
        body<unknown[]>(await as('admin').get('/agents').expect(200)),
      ).toEqual([]);
      await as('manager').get('/agents').expect(403);
      // Discover's plan and blocking are an admin's, so a manager's agent holds neither.
      expect(
        JSON.stringify(
          (
            await as('manager')
              .post('/agent/tasks/quantum-safety/on')
              .send({})
              .expect(403)
          ).body,
        ),
      ).toMatch(/inventory:write/);
      await as('manager')
        .post('/agent/tasks/hunt/on')
        .send({ blockNodes: true })
        .expect(403);
      await as('auditor').post('/agent/tasks/hunt/on').send({}).expect(403);
      await as('user').get('/agent/account').expect(403);
    });

    it('reads it back to an auditor: the services, worst first, and who saw them', async () => {
      const view = body<{
        coverage: { reporting: number; lastRecordAt: string | null };
        summary: { pairs: number; safe: number; high: number };
        services: ServiceRowView[];
      }>(
        await as('auditor')
          .get(`/realms/${realmId}/inventory?window=24h`)
          .expect(200),
      );

      expect(view.coverage.reporting).toBe(1);
      expect(view.coverage.lastRecordAt).not.toBeNull();
      expect(view.services.map((s) => [s.server, s.risk, s.blocker])).toEqual([
        ['legacy.example.gov', 'high', 'server'],
        ['api.example.com', 'safe', null],
      ]);
      expect(view.summary).toMatchObject({ pairs: 2, safe: 1, high: 1 });

      const detail = body<{
        why: string;
        machines: { nodeId: string; name: string }[];
      }>(
        await as('auditor')
          .get(`/realms/${realmId}/inventory/services/${view.services[0].id}`)
          .expect(200),
      );
      expect(detail.why).toBe(
        'The client offered ML-KEM-768; the server chose x25519. The server must change.',
      );
      expect(detail.machines).toEqual([
        expect.objectContaining({ nodeId, name: 'observer' }),
      ]);
      await as('auditor')
        .get(`/realms/${realmId}/inventory/services/${'0'.repeat(32)}`)
        .expect(404);

      const machines = body<{ nodeId: string; state: string }[]>(
        await as('auditor')
          .get(`/realms/${realmId}/inventory/machines`)
          .expect(200),
      );
      expect(machines.find((m) => m.nodeId === nodeId)?.state).toBe(
        'observing',
      );
    });

    it('exports it as a CycloneDX CBOM and as CSV', async () => {
      const cbom = await as('auditor')
        .get(`/realms/${realmId}/inventory/cbom`)
        .expect(200);
      expect(cbom.headers['content-type']).toBe(
        'application/vnd.cyclonedx+json',
      );
      expect(cbom.headers['content-disposition']).toMatch(
        /^attachment; filename=".+-cbom\.json"$/,
      );
      expect(JSON.parse(cbom.text)).toMatchObject({
        bomFormat: 'CycloneDX',
        specVersion: '1.6',
      });

      const csv = await as('auditor')
        .get(`/realms/${realmId}/inventory/csv`)
        .expect(200);
      expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(csv.text.split('\r\n')[0]).toMatch(/^Nodes,Service,Port,/);
      expect(csv.text).toContain('observer,legacy.example.gov,443,');
    });

    it('reads it as a readiness report, each read recorded under the id it carries', async () => {
      interface Report {
        id: string;
        generatedAt: string;
        marking: string;
        profile: { id: string };
        posture: { level: string };
        findings: { id: string; count: number; examples: object[] }[];
      }
      const read = async () =>
        body<Report>(
          await as('auditor')
            .get(`/realms/${realmId}/inventory/report?window=24h`)
            .expect(200),
        );
      const first = await read();
      const second = await read();

      // Each read its own record: a fresh id, from the database's own rows.
      expect(first.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(second.id).not.toBe(first.id);
      expect(Date.parse(second.generatedAt)).toBeGreaterThanOrEqual(
        Date.parse(first.generatedAt),
      );
      // No profile is set here: us-dod's, and its marking.
      expect(first).toMatchObject({
        marking: 'CUI',
        profile: { id: 'us-dod' },
        posture: { level: 'high' },
      });
      expect(first.findings.find((f) => f.id === 'PQ-07')).toMatchObject({
        count: 1,
        examples: [
          expect.objectContaining({ service: 'legacy.example.gov:443' }),
        ],
      });

      const all = body<Report & { scope: { all: boolean } }>(
        await as('auditor').get('/inventory/report?window=24h').expect(200),
      );
      expect(all.scope.all).toBe(true);
      expect(all.id).not.toBe(second.id);
    });

    it('is no route for a user', async () => {
      for (const path of [
        '',
        '/machines',
        `/services/${'0'.repeat(32)}`,
        '/cbom',
        '/csv',
        '/report',
      ]) {
        await as('user').get(`/realms/${realmId}/inventory${path}`).expect(403);
      }
      await as('user').get('/inventory/report').expect(403);
    });

    /**
     * What an AI agent adds to Discover, kept in `agent_plans` and
     * `agent_narratives`. No service account can be made in this suite (the
     * API has no Keycloak service-accounts client here), so no agent
     * publishes: what is held is the empty answers, a person refused, and a
     * report's record naming no sections.
     */
    describe('the AI agent’s plan and report sections', () => {
      const plan = {
        basedOn: new Date().toISOString(),
        summary: 'A person tried to publish this.',
        steps: [
          {
            key: 'server|legacy.example.gov:443',
            order: 1,
            reason: 'Exposed now.',
            guidance: 'Upgrade it.',
          },
        ],
      };
      const sections = {
        basedOn: plan.basedOn,
        summary: 'A person tried.',
        changes: 'None.',
        risks: 'None.',
        recommendations: 'None.',
      };

      it('answers none before an agent writes any, and 404 for a realm that is not one', async () => {
        expect(
          body<object>(
            await as('auditor')
              .get(`/realms/${realmId}/inventory/plan/agent`)
              .expect(200),
          ),
        ).toEqual({ plan: null });
        expect(
          body<object>(
            await as('auditor')
              .get(`/realms/${realmId}/inventory/report/narrative`)
              .expect(200),
          ),
        ).toEqual({ narrative: null });
        expect(
          body<object>(
            await as('auditor').get('/inventory/report/narrative').expect(200),
          ),
        ).toEqual({ narrative: null });

        const none = '0b6c1a5e-0000-4000-8000-00000000dead';
        await as('admin')
          .get(`/realms/${none}/inventory/plan/agent`)
          .expect(404);
        await as('admin')
          .get(`/realms/${none}/inventory/report/narrative`)
          .expect(404);
      });

      it('is published by a service account alone: a person, an admin included, is refused', async () => {
        const refused = await as('admin')
          .put(`/realms/${realmId}/inventory/plan/agent`)
          .send(plan)
          .expect(403);
        expect(JSON.stringify(refused.body)).toMatch(/AI agent/);
        await as('admin')
          .put(`/realms/${realmId}/inventory/report/narrative`)
          .send(sections)
          .expect(403);
        await as('admin')
          .put('/inventory/report/narrative')
          .send(sections)
          .expect(403);
        // Without inventory:write, refused before anything is read.
        await as('auditor')
          .put(`/realms/${realmId}/inventory/plan/agent`)
          .send(plan)
          .expect(403);
        await as('user')
          .get(`/realms/${realmId}/inventory/plan/agent`)
          .expect(403);

        expect(
          deployment.sql(
            `SELECT (SELECT count(*) FROM agent_plans), (SELECT count(*) FROM agent_narratives)`,
          ),
        ).toEqual([['0', '0']]);
      });

      it('records that a report carried no agent sections, and a plan’s window is one the inventory reads', async () => {
        const report = body<{ id: string; narrative: unknown }>(
          await as('auditor')
            .get(`/realms/${realmId}/inventory/report?window=24h`)
            .expect(200),
        );
        expect(report.narrative).toBeNull();
        expect(
          deployment.sql(
            `SELECT item, narrative_id IS NULL FROM evidence_downloads WHERE id = '${report.id}'`,
          ),
        ).toEqual([['readiness-report', 't']]);

        // The computed report alone, asked for by name, on either route.
        for (const path of [
          `/realms/${realmId}/inventory/report?window=24h&narrative=none`,
          '/inventory/report?narrative=none',
        ]) {
          const alone = body<{ id: string; narrative: unknown }>(
            await as('auditor').get(path).expect(200),
          );
          expect(alone.narrative).toBeNull();
          expect(
            deployment.sql(
              `SELECT narrative_id IS NULL FROM evidence_downloads WHERE id = '${alone.id}'`,
            ),
          ).toEqual([['t']]);
        }
        await as('auditor')
          .get(`/realms/${realmId}/inventory/report?narrative=all`)
          .expect(400);

        // The migration holds the window to the inventory's.
        expect(
          deployment.sql(
            `SELECT conname FROM pg_constraint WHERE conname = 'agent_plans_window_valid'`,
          ),
        ).toEqual([['agent_plans_window_valid']]);
      });
    });
  });

  // ==========================================================================
  // certificates, on conflux cert
  // ==========================================================================

  /**
   * The certificate service against the conflux this deployment runs: an
   * authority made, certificates issued both ways, renewed and revoked, the
   * lists published without a session, and endpoints probed from inside the
   * stack. Every key and signature is that conflux's, in FIPS 140-3 mode.
   */
  describe('certificates', () => {
    interface AuthorityView {
      id: string;
      slug: string;
      issuer: string;
      pqcThroughout: boolean;
      tiers: { role: string; algorithm: string; pathLen: number | null }[];
      crl: {
        number: number;
        revoked: number;
        url: string;
        rootUrl: string | null;
      };
      counts: { issued: number; valid: number; revoked: number };
    }
    interface CertificateView {
      serial: string;
      commonName: string;
      names: string[];
      keyAlgorithm: string;
      keyOrigin: string;
      authentication: string;
      status: string;
      replaces: string | null;
      replacedBy: string | null;
    }
    interface IssuedView {
      certificate: CertificateView;
      pkcs12: string | null;
      watching: { host: string; port: number } | null;
    }
    interface EndpointView {
      id: string;
      outcome: string | null;
      served: { serial: string } | null;
      report: {
        groupClass?: string;
        chainValid?: boolean;
        problem?: string;
        leafIssuer?: string;
        leafNotBefore?: string;
        leafNotAfter?: string;
      } | null;
    }

    let authority: AuthorityView;
    let made: IssuedView;
    let requested: CertificateView;
    let renewed: CertificateView;
    let csr: string;

    beforeAll(() => {
      // A request made away from guardian, as an operator's machine makes one:
      // the key stays in this directory and never reaches the API.
      const dir = mkdtempSync(join(tmpdir(), 'guardian-e2e-csr-'));
      try {
        const conflux = join(confluxSource(), 'bin', 'conflux');
        execFileSync(
          conflux,
          ['cert', 'genkey', '--alg', 'ml-dsa-44', '--out', join(dir, 'k')],
          { stdio: 'pipe' },
        );
        execFileSync(
          conflux,
          [
            'cert',
            'req',
            '--key',
            join(dir, 'k'),
            '--subject',
            'CN=gateway-1',
            '--out',
            join(dir, 'r'),
          ],
          { stdio: 'pipe' },
        );
        csr = readFileSync(join(dir, 'r'), 'utf8');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('says the conflux it runs can make certificates', async () => {
      expect(
        body<{ available: boolean }>(
          await as('auditor').get('/pki/toolkit').expect(200),
        ),
      ).toMatchObject({ available: true, reason: null });
    });

    it('makes a two-tier ML-DSA authority, for an admin alone', async () => {
      const ask = {
        name: 'Northern Command',
        organization: 'Example',
        intermediate: true,
        leafDays: 90,
        crlDays: 7,
      };
      await as('manager').post('/pki/authorities').send(ask).expect(403);
      authority = body<AuthorityView>(
        await as('admin').post('/pki/authorities').send(ask).expect(201),
      );
      expect(authority).toMatchObject({
        slug: 'northern-command',
        issuer: 'Northern Command Issuing CA',
        pqcThroughout: true,
        crl: { number: 1, revoked: 0 },
      });
      expect(
        authority.tiers.map((t) => [t.role, t.algorithm, t.pathLen]),
      ).toEqual([
        ['root', 'ML-DSA-87', 1],
        ['issuing', 'ML-DSA-65', 0],
      ]);
      expect(authority.crl.url).toMatch(/\/ca\/northern-command\/ca\.crl$/);

      await as('admin').post('/pki/authorities').send(ask).expect(409);
    });

    it('publishes its lists and CA certificates without a session', async () => {
      const crl = await anonymous()
        .get('/ca/northern-command/ca.crl')
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(crl.headers['content-type']).toBe('application/pkix-crl');
      expect((crl.body as Buffer)[0]).toBe(0x30); // DER: a SEQUENCE
      const chain = await anonymous()
        .get('/ca/northern-command/chain.pem')
        .expect(200);
      expect(chain.text.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
      expect(chain.text).not.toContain('PRIVATE KEY');
      await anonymous().get('/ca/northern-command/root.crl').expect(200);
      await anonymous().get('/ca/nobody/ca.crl').expect(404);
    });

    it('issues a key made here once, to a manager, and keeps no key', async () => {
      const ask = {
        authorityId: authority.id,
        algorithm: 'ml-dsa-65',
        passphrase: 'a passphrase for the file',
        commonName: 'intranet.office.example.gov',
        names: ['intranet.office.example.gov', '10.20.0.40'],
        profile: 'server',
      };
      await as('auditor').post('/pki/certificates').send(ask).expect(403);
      made = body<IssuedView>(
        await as('manager').post('/pki/certificates').send(ask).expect(201),
      );
      expect(made.certificate).toMatchObject({
        commonName: 'intranet.office.example.gov',
        names: ['intranet.office.example.gov', '10.20.0.40'],
        keyAlgorithm: 'ML-DSA-65',
        keyOrigin: 'generated',
        authentication: 'pqc',
        status: 'valid',
      });
      expect(Buffer.from(made.pkcs12 ?? '', 'base64').length).toBeGreaterThan(
        1000,
      );
      expect(made.watching).toMatchObject({
        host: 'intranet.office.example.gov',
        port: 443,
      });

      const detail = await as('auditor')
        .get(`/pki/certificates/${made.certificate.serial.replace(/:/g, '')}`)
        .expect(200);
      expect(detail.text).not.toContain('PRIVATE KEY');
      expect(detail.text).not.toContain('pkcs12');
      expect(detail.body).toMatchObject({
        keyUsage: ['digitalSignature'],
        extKeyUsage: ['serverAuth'],
        verification: {
          valid: true,
          authentication: 'pqc',
          name: 'intranet.office.example.gov',
        },
      });
      const events = (
        detail.body as { events: { action: string; actor: string }[] }
      ).events;
      expect(events.map((e) => e.action)).toContain('issued');
    });

    it('reads a signing request before issuing for it, whose key never comes here', async () => {
      expect(
        body<object>(
          await as('manager')
            .post('/pki/requests')
            .send({ request: csr })
            .expect(200),
        ),
      ).toMatchObject({
        commonName: 'gateway-1',
        key: { algorithm: 'ML-DSA-44', class: 'pqc' },
        verifies: true,
      });
      requested = body<IssuedView>(
        await as('manager')
          .post('/pki/certificates')
          .send({
            authorityId: authority.id,
            request: csr,
            profile: 'client',
            days: 30,
          })
          .expect(201),
      ).certificate;
      expect(requested).toMatchObject({
        commonName: 'gateway-1',
        keyOrigin: 'request',
        authentication: 'pqc',
      });
    });

    it('refuses what conflux refuses, in its words, and records it', async () => {
      const refused = await as('manager')
        .post('/pki/certificates')
        .send({
          authorityId: authority.id,
          request: tampered(csr),
          profile: 'client',
        })
        .expect(400);
      expect((refused.body as { message: string }).message).toMatch(
        /^conflux rejected the request: /,
      );
    });

    it('renews for the same key, and links the two', async () => {
      renewed = body<IssuedView>(
        await as('manager')
          .post(`/pki/certificates/${requested.serial}/renew`)
          .send({})
          .expect(201),
      ).certificate;
      expect(renewed).toMatchObject({
        commonName: 'gateway-1',
        keyOrigin: 'request',
        replaces: requested.serial,
      });
      const list = body<CertificateView[]>(
        await as('auditor').get('/pki/certificates').expect(200),
      );
      expect(list.find((c) => c.serial === requested.serial)?.replacedBy).toBe(
        renewed.serial,
      );
    });

    it('revokes for an admin alone, once, and the list it publishes says so', async () => {
      const path = `/pki/certificates/${requested.serial}/revoke`;
      await as('manager').post(path).send({ reason: 'superseded' }).expect(403);
      expect(
        body<CertificateView>(
          await as('admin')
            .post(path)
            .send({ reason: 'superseded' })
            .expect(200),
        ),
      ).toMatchObject({ status: 'revoked' });
      await as('admin').post(path).send({ reason: 'superseded' }).expect(409);

      const after = body<AuthorityView>(
        await as('auditor').get(`/pki/authorities/${authority.id}`).expect(200),
      );
      expect(after.crl).toMatchObject({ number: 2, revoked: 1 });
      expect(after.counts).toMatchObject({ issued: 3, revoked: 1 });

      const detail = body<{
        verification: { valid: boolean; problem: string };
      }>(
        await as('auditor')
          .get(`/pki/certificates/${requested.serial}`)
          .expect(200),
      );
      expect(detail.verification).toMatchObject({ valid: false });
      expect(detail.verification.problem).toMatch(/revoked \(superseded/);
    });

    it('publishes the lists again, numbered on', async () => {
      expect(
        body<AuthorityView>(
          await as('admin')
            .post(`/pki/authorities/${authority.id}/crl`)
            .expect(201),
        ).crl.number,
      ).toBe(3);
    });

    it('probes an endpoint from inside the stack, and says what it is not', async () => {
      const keycloakTls = body<EndpointView>(
        await as('manager')
          .post('/pki/endpoints')
          .send({ host: 'keycloak', port: 8443 })
          .expect(201),
      );
      expect(['holds', 'fails']).toContain(keycloakTls.outcome);
      expect(keycloakTls.served).toBeNull();
      expect(keycloakTls.report?.chainValid).toBe(false);
      // Keycloak's certificate is the stack CA's, which no authority here vouches for: the probe
      // still names and dates it (conflux 1.1.0 on, which the conflux source this suite builds
      // is), and an auditor's evidence of encryption in transit says the same.
      const leaf = keycloakTls.report;
      expect(leaf?.leafIssuer).toBeTruthy();
      expect(Date.parse(leaf?.leafNotAfter ?? '')).toBeGreaterThan(Date.now());
      expect(Date.parse(leaf?.leafNotBefore ?? '')).toBeLessThan(Date.now());
      const probes = (
        await as('auditor').get('/audit/evidence/tls-probes').expect(200)
      ).text
        .trimEnd()
        .split('\r\n');
      expect(probes[0]).toMatch(
        /,served_serial,leaf_issuer,leaf_not_before,leaf_not_after$/,
      );
      const row = probes.find((line) => line.startsWith('keycloak,8443,'));
      expect(row).toContain(`,${leaf?.leafNotBefore},${leaf?.leafNotAfter}`);

      const closed = body<EndpointView>(
        await as('manager')
          .post('/pki/endpoints')
          .send({ host: 'postgres', port: 1 })
          .expect(201),
      );
      expect(closed.outcome).toBe('unreachable');
      expect(closed.report?.problem).toBeTruthy();

      await as('manager')
        .post('/pki/endpoints')
        .send({ host: 'keycloak', port: 8443 })
        .expect(409);
      await as('manager')
        .post('/pki/endpoints')
        .send({ host: 'https://keycloak', port: 8443 })
        .expect(400);
      await as('manager').delete(`/pki/endpoints/${closed.id}`).expect(204);
    });

    it('hands every form of a certificate to an auditor', async () => {
      const serial = made.certificate.serial;
      const pem = await as('auditor')
        .get(`/pki/certificates/${serial}/files/pem`)
        .expect(200);
      expect(pem.headers['content-disposition']).toContain(
        'intranet.office.example.gov.pem',
      );
      const chain = await as('auditor')
        .get(`/pki/certificates/${serial}/files/chain`)
        .expect(200);
      expect(chain.text.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
      await as('auditor')
        .get(`/pki/certificates/${serial}/files/der`)
        .expect(200);
      const csv = await as('auditor')
        .get('/pki/certificates/export.csv')
        .expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text.split('\r\n').filter(Boolean)).toHaveLength(4);
    });

    it('is no route for a user', async () => {
      for (const path of [
        '/pki/certificates',
        '/pki/authorities',
        '/pki/endpoints',
        '/pki/events',
      ]) {
        await as('user').get(path).expect(403);
      }
    });
  });

  // ==========================================================================
  // linking an AI client to a person's agent with OAuth (entry 9b)
  // ==========================================================================

  /**
   * The whole flow against the real database and Keycloak, as the MCP server's
   * `/oauth/token` drives it: the owner approves with a PKCE challenge, the
   * agent's own account redeems the code that approval made, refreshes, and
   * is refused once the owner unlinks. Each step's refusals on the same path.
   */
  describe('linking an AI client with OAuth', () => {
    const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    let clientId: string;
    /** The agent's own Keycloak token, as `/oauth/token` gets it. */
    let agentToken: string;
    let accountId: string;

    const asAgent = (method: 'post', url: string) =>
      request(deployment.apiUrl)
        [method](url)
        .set('Authorization', `Bearer ${agentToken}`);
    const authorize = () => ({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CLAUDE,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'opaque',
    });
    /** A code the manager's approval makes. */
    const approved = async (): Promise<string> => {
      const { redirectTo } = body<{ redirectTo: string }>(
        await as('manager')
          .post('/agent/oauth/approve')
          .send({ ...authorize(), approve: true })
          .expect(200),
      );
      const back = new URL(redirectTo);
      expect(back.searchParams.get('state')).toBe('opaque');
      return back.searchParams.get('code')!;
    };

    beforeAll(async () => {
      const on = body<{
        account: { id: string; clientId: string };
        clientSecret?: string;
      }>(await as('manager').post('/agent/tasks/hunt/on').send({}).expect(200));
      accountId = on.account.id;
      clientId = on.account.clientId;
      // An earlier case may have made the manager's agent already: then a
      // rotation shows its secret.
      const secret =
        on.clientSecret ??
        body<{ clientSecret: string }>(
          await as('manager').post('/agent/account/rotate').expect(200),
        ).clientSecret;
      const kc = await fetch(
        `${deployment.keycloakUrl}/realms/guardian/protocol/openid-connect/token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: clientId,
            client_secret: secret,
          }),
        },
      );
      expect(kc.status).toBe(200);
      agentToken = ((await kc.json()) as { access_token: string }).access_token;
    });

    it('lets only the agent’s owner approve, and never sends anyone to an unlisted address', async () => {
      const preview = body<{ client: string; agent: { clientId: string } }>(
        await as('manager')
          .post('/agent/oauth/preview')
          .send(authorize())
          .expect(200),
      );
      expect(preview.client).toBe('Claude');
      expect(preview.agent.clientId).toBe(clientId);
      await as('admin')
        .post('/agent/oauth/approve')
        .send({ ...authorize(), approve: true })
        .expect(403);
      const unlisted = await as('manager')
        .post('/agent/oauth/approve')
        .send({
          ...authorize(),
          redirect_uri: 'https://evil.example/cb',
          approve: true,
        })
        .expect(400);
      expect(JSON.stringify(unlisted.body)).toMatch(/not a return address/);
    });

    it('redeems a code once, with its verifier, for the agent’s own account only', async () => {
      // A wrong verifier spends the code.
      const first = await approved();
      const wrong = await asAgent('post', '/agent/oauth/redeem')
        .send({
          code: first,
          code_verifier: randomBytes(32).toString('base64url'),
          redirect_uri: CLAUDE,
        })
        .expect(400);
      expect(wrong.body).toMatchObject({ error: 'invalid_grant' });
      await asAgent('post', '/agent/oauth/redeem')
        .send({ code: first, code_verifier: verifier, redirect_uri: CLAUDE })
        .expect(400);
      // A person cannot redeem one.
      const code = await approved();
      await as('manager')
        .post('/agent/oauth/redeem')
        .send({ code, code_verifier: verifier, redirect_uri: CLAUDE })
        .expect(403);
    });

    it('links, refreshes, and refuses the client once its owner unlinks it', async () => {
      const code = await approved();
      const issued = body<{ refreshToken: string; linkId: string }>(
        await asAgent('post', '/agent/oauth/redeem')
          .send({ code, code_verifier: verifier, redirect_uri: CLAUDE })
          .expect(200),
      );
      // The refresh token is kept, not rotated: two refreshes with it both work.
      for (let i = 0; i < 2; i += 1) {
        expect(
          body<{ linkId: string }>(
            await asAgent('post', '/agent/oauth/refresh')
              .send({ refresh_token: issued.refreshToken })
              .expect(200),
          ),
        ).toEqual({ linkId: issued.linkId });
      }
      const links = body<{ id: string; client: string }[]>(
        await as('manager').get('/agent/account/links').expect(200),
      );
      expect(links).toContainEqual(
        expect.objectContaining({ id: issued.linkId, client: 'Claude' }),
      );
      // A replayed code ends the link it made.
      await asAgent('post', '/agent/oauth/redeem')
        .send({ code, code_verifier: verifier, redirect_uri: CLAUDE })
        .expect(400);
      await asAgent('post', '/agent/oauth/refresh')
        .send({ refresh_token: issued.refreshToken })
        .expect(400);

      const again = body<{ refreshToken: string; linkId: string }>(
        await asAgent('post', '/agent/oauth/redeem')
          .send({
            code: await approved(),
            code_verifier: verifier,
            redirect_uri: CLAUDE,
          })
          .expect(200),
      );
      await as('admin')
        .delete(`/agent/account/links/${again.linkId}`)
        .expect(404);
      await as('manager')
        .delete(`/agent/account/links/${again.linkId}`)
        .expect(204);
      const refused = await asAgent('post', '/agent/oauth/refresh')
        .send({ refresh_token: again.refreshToken })
        .expect(400);
      expect(refused.body).toMatchObject({ error: 'invalid_grant' });
      expect(
        body<{ id: string }[]>(
          await as('manager').get('/agent/account/links').expect(200),
        ).map((l) => l.id),
      ).not.toContain(again.linkId);
    });

    it('records each approval, refusal and unlink under the person who made it, and the links guardian ended', async () => {
      await as('manager')
        .post('/agent/oauth/approve')
        .send({ ...authorize(), approve: false })
        .expect(200);
      type Event = {
        actor: string;
        serviceAccountId: string | null;
        action: string;
        outcome: string;
        error: string | null;
      };
      const events = body<{ items: Event[] }>(
        await as('admin').get('/service-accounts/events').expect(200),
      ).items.filter((e) => e.serviceAccountId === accountId);
      const manager = keycloak.usernames.manager;
      const of = (action: string, outcome: string, actor: string) =>
        events.filter(
          (e) =>
            e.action === action && e.outcome === outcome && e.actor === actor,
        );
      // The four approvals above, each recorded as it was made, whether or
      // not its code was then redeemed.
      expect(of('linked', 'done', manager)).toHaveLength(4);
      expect(of('linked', 'failed', manager)).toHaveLength(1);
      expect(of('unlinked', 'done', manager)).toHaveLength(1);
      // The replayed code: guardian's own ending, under no person's name.
      expect(of('unlinked', 'done', 'guardian')).toHaveLength(1);
      // The AI client's redemption is never recorded under the owner's name.
      expect(events.filter((e) => e.actor === clientId)).toEqual([]);
    });
  });

  // ==========================================================================
  // where each tier stops
  // ==========================================================================

  /**
   * One assertion per edge of the ladder, in one place.
   *
   * These are scattered across the sections above as a side effect of what each
   * was testing; collected here they are the policy itself, and a change to a
   * `@RequirePermission(...)` decorator that nobody meant fails a test whose name says what
   * the rule was.
   */
  describe('tier boundaries', () => {
    let realmId: string;
    let subRealmId: string;
    let nodeId: string;

    beforeAll(async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      realmId = realms.find((r) => r.parentRealmId === null)!.id;
      subRealmId = realms.find((r) => r.name === 'office')!.id;

      const node = body<CommissionedNodeView>(
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'boundary-subject' })
          .expect(201),
      );
      nodeId = node.node.id;
    });

    it('stops user below the whole node write surface', async () => {
      await as('user')
        .post(`/realms/${subRealmId}/nodes`)
        .send({ name: 'not-yours' })
        .expect(403);

      // The manifest carries the identity seed and the renewal bearer, so
      // whoever holds it *is* that anchor. A user receives one; they do not
      // fetch any machine's.
      await as('user')
        .get(`/realms/${subRealmId}/nodes/${nodeId}/manifest`)
        .expect(403);

      await as('user')
        .delete(`/realms/${subRealmId}/nodes/${nodeId}`)
        .expect(403);
    });

    /**
     * The first test this route has ever had.
     *
     * It is the most sensitive read in the API — it returns a machine's identity
     * — and it had no coverage at all while it was admin-only.
     */
    it('lets manager re-issue a manifest, and it is the same document', async () => {
      const first = body<CommissionedNodeView>(
        await as('manager')
          .post(`/realms/${subRealmId}/nodes`)
          .send({ name: 'rebuildable' })
          .expect(201),
      );

      const fetched = await as('manager')
        .get(`/realms/${subRealmId}/nodes/${first.node.id}/manifest`)
        .expect(200);
      // A private key: nothing between here and the operator may keep it.
      expect(fetched.headers['cache-control']).toBe('no-store');
      const again = body<{ manifest: string }>(fetched);

      const original = openManifest(first.manifest);
      const reissued = openManifest(again.manifest);

      expect(reissued.identity).toBe(original.identity);
      expect(reissued.renewalSecret).toBe(original.renewalSecret);
    });

    it('stops manager below every overlay realm write', async () => {
      // Minting spends a pathLen level that archiving does not give back, so
      // creating an overlay realm is closer to irreversible than deleting one.
      // The whole of that controller is admin's.
      await as('manager')
        .post('/realms')
        .send({ name: 'managers-realm', cidr: '10.70.0.0/24' })
        .expect(403);

      await as('manager')
        .patch(`/realms/${subRealmId}`)
        .send({ description: 'renamed by a manager' })
        .expect(403);

      await as('manager').delete(`/realms/${subRealmId}`).expect(403);

      // And admin can do the one that has no side effects, to show the refusals
      // above are about the tier rather than about the request.
      await as('admin')
        .patch(`/realms/${subRealmId}`)
        .send({ description: 'renamed by an admin' })
        .expect(200);
    });

    it('keeps the renewal record at auditor, above user', async () => {
      await as('user').get(`/realms/${subRealmId}/renewals`).expect(403);
      await as('user')
        .get(`/realms/${subRealmId}/renewals/history?node=${nodeId}`)
        .expect(403);

      // A user needs to know their machine came up, which telemetry answers.
      // Every other machine's refusal reasons and source addresses are an audit
      // surface rather than an operational one.
      await as('user')
        .get(`/realms/${subRealmId}/nodes/${nodeId}/telemetry`)
        .expect(200);

      await as('auditor').get(`/realms/${subRealmId}/renewals`).expect(200);
      await as('auditor')
        .get(`/realms/${subRealmId}/renewals/history?node=${nodeId}`)
        .expect(200);
    });

    it('lets every tier read the tree', async () => {
      for (const who of ['admin', 'manager', 'auditor', 'user'] as const) {
        await as(who).get(`/realms/${realmId}/nodes`).expect(200);
        await as(who).get(`/realms/${realmId}/telemetry`).expect(200);
      }
    });
  });

  // ==========================================================================
  // reading what the fleet reports
  // ==========================================================================

  describe('fleet telemetry', () => {
    let realmId: string;

    beforeAll(async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      realmId = realms.find((r) => r.name === 'office')!.id;
    });

    /**
     * **Nodes come from the database; telemetry is joined onto them.**
     *
     * Nothing is exporting in this suite, so every node reports nothing — and
     * every node still has to appear, because the one an operator is looking
     * for is the one that is silent. A listing built from the metrics store
     * would contain exactly the machines that are fine.
     */
    it('lists every node in a realm, including the ones saying nothing', async () => {
      const fleet = body<{
        prometheus: string;
        inBand: { state: string };
        nodes: { node: NodeView; telemetry: NodeTelemetryView }[];
      }>(await as('admin').get(`/realms/${realmId}/telemetry`).expect(200));

      // A real Prometheus answered and the realm has an admin node asking, so
      // this is "nothing is reporting" rather than "there is nowhere to ask"
      // -- which is the distinction the route exists to keep. No machine runs
      // in this suite, so the admin node's orders find nobody.
      expect(fleet.prometheus).toBe('ok');
      expect(['running', 'starting']).toContain(fleet.inBand.state);
      expect(fleet.nodes.length).toBeGreaterThan(0);

      for (const entry of fleet.nodes) {
        expect(entry.node.anchorId).toMatch(/^anchor/);
        expect(entry.telemetry.reporting).toBe(false);
        expect(entry.telemetry.source).toBeNull();

        // Null rather than zero. A node that has never reported has no value,
        // and a zero would say "connected to nobody" where the truth is "we
        // have not heard from it" -- which look identical on a dashboard and
        // mean opposite things.
        expect(entry.telemetry.connections).toBeNull();
        expect(entry.telemetry.peersKnown).toBeNull();
        expect(entry.telemetry.lastSeen).toBeNull();
      }
    });

    it('answers for one node, and lets an auditor read it', async () => {
      const nodes = body<NodeView[]>(
        await as('admin').get(`/realms/${realmId}/nodes`).expect(200),
      );

      const one = body<{ prometheus: string; node: NodeView }>(
        await as('auditor')
          .get(`/realms/${realmId}/nodes/${nodes[0].id}/telemetry`)
          .expect(200),
      );

      // Counters and a reachability class, never peers or traffic -- so there
      // is nothing here an auditor should not see.
      expect(one.prometheus).toBe('ok');
      expect(one.node.id).toBe(nodes[0].id);
    });
  });

  // ==========================================================================
  // renewal, which is a machine talking
  // ==========================================================================

  describe('renewal', () => {
    let realmId: string;
    let node: CommissionedNodeView;
    let manifest: Manifest;

    beforeAll(async () => {
      const realms = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      );
      realmId = realms.find((r) => r.name === 'office')!.id;

      node = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'renewer' })
          .expect(201),
      );
      manifest = openManifest(node.manifest);
    });

    /** The path conflux takes: no session, no person, just a bearer. */
    const renew = (secret: string, anchorId: string) =>
      anonymous()
        .post(`/nodes/${node.node.id}/credential`)
        .set('Authorization', `Bearer ${secret}`)
        .send({ anchorId });

    it('renews with the bearer from the manifest and no session at all', async () => {
      const response = await renew(
        manifest.renewalSecret,
        node.node.anchorId,
      ).expect(200);

      const payload = body<{
        chain: string;
        notAfter: string;
        bootstrap: string[];
      }>(response);

      expect(payload.chain.length).toBeGreaterThan(0);
      expect(payload.chain).not.toBe(manifest.chain);

      // This guardian's own genesis nodes first, the issuer's after, so a fleet
      // cut from the tree above still bootstraps from its own.
      const issuers = deployment.tree.credential.bootstrap;
      expect(issuers.length).toBeGreaterThan(0);
      expect(payload.bootstrap.slice(-issuers.length)).toEqual(issuers);
      expect(payload.bootstrap.length).toBeGreaterThan(issuers.length);

      // The layout anchor parses, milliseconds always present.
      expect(payload.notAfter).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/,
      );
    });

    /**
     * The body conflux actually sends: `{anchorId, taints}`, always, with `[]`
     * when its credential grants none (`internal/enrol/client.go`, `Renew`).
     */
    it("accepts conflux's own body, taints and all", async () => {
      await anonymous()
        .post(`/nodes/${node.node.id}/credential`)
        .set('Authorization', `Bearer ${manifest.renewalSecret}`)
        .send({ anchorId: node.node.anchorId, taints: [] })
        .expect(200);
    });

    it('refuses a wrong secret, a wrong anchor and a malformed header differently', async () => {
      // A bad secret is a refusal that says nothing about why.
      await renew(`${node.node.id}.wrong`, node.node.anchorId).expect(403);

      // A good token pointed at somebody else's anchor is the same refusal. This
      // is what stops a valid bearer minting a chain for another machine.
      await renew(manifest.renewalSecret, `anchor${'a'.repeat(51)}q`).expect(
        403,
      );

      // A malformed header is a 400: it is not a failed authentication attempt,
      // and answering it identically would tell a caller with a good token
      // nothing about why they were refused.
      await anonymous()
        .post(`/nodes/${node.node.id}/credential`)
        .set('Authorization', 'Bearer no-dot-here')
        .send({ anchorId: node.node.anchorId })
        .expect(400);

      // A token naming a different node than the path.
      await anonymous()
        .post(`/nodes/${node.node.id}/credential`)
        .set('Authorization', `Bearer 00000000-0000-4000-8000-000000000000.x`)
        .send({ anchorId: node.node.anchorId })
        .expect(400);
    });

    /**
     * **The audit this deployment used to keep as one overwritten timestamp.**
     *
     * `lastRenewedAt` said when a machine last succeeded and nothing else — not
     * how often, not from where, and not the refusals in between. A node
     * refused every six hours for a week and a node renewing normally looked
     * identical through it.
     */
    it('records every renewal attempt, successes and refusals alike', async () => {
      const { items: history } = body<{ items: RenewalView[] }>(
        await as('auditor')
          .get(`/realms/${realmId}/renewals/history?node=${node.node.id}`)
          .expect(200),
      );

      expect(history.length).toBeGreaterThanOrEqual(2);
      expect(history.every((r) => r.nodeId === node.node.id)).toBe(true);

      const renewed = history.filter((r) => r.outcome === 'renewed');
      const refused = history.filter((r) => r.outcome === 'refused');

      expect(renewed.length).toBeGreaterThanOrEqual(1);
      expect(refused.length).toBeGreaterThanOrEqual(2);

      // The reason is recorded and is never in the answer the machine got:
      // every refusal is the same status and the same body, so a token holder
      // learns nothing. The operator is who needs to know.
      expect(refused.every((r) => (r.reason ?? '').length > 0)).toBe(true);
      expect(
        refused.some((r) => /secret did not match/.test(r.reason ?? '')),
      ).toBe(true);
      expect(refused.some((r) => /names anchor/.test(r.reason ?? ''))).toBe(
        true,
      );

      // What was observed rather than what was claimed.
      expect(history[0].sourceAddr).toBeTruthy();
      expect(history[0].presentedAnchorId).toBeTruthy();

      // The realm's last day at a glance: every attempt counted, by Postgres,
      // the latest refusal named, and this node's latest attempt.
      const summary = body<{
        hours: { at: string; renewed: number; refused: number }[];
        lastRefusal: RenewalView | null;
        latest: RenewalView[];
      }>(await as('auditor').get(`/realms/${realmId}/renewals`).expect(200));
      expect(summary.hours).toHaveLength(24);
      const day = (outcome: 'renewed' | 'refused') =>
        summary.hours.reduce((n, h) => n + h[outcome], 0);
      expect(day('renewed')).toBeGreaterThanOrEqual(renewed.length);
      expect(day('refused')).toBeGreaterThanOrEqual(refused.length);
      expect(summary.lastRefusal?.outcome).toBe('refused');
      expect(summary.latest.find((r) => r.nodeId === node.node.id)?.at).toBe(
        history[0].at,
      );
    });

    it('stops renewing a revoked node, which is the whole revocation mechanism', async () => {
      const kept = openManifest(
        body<CommissionedNodeView>(
          await as('admin')
            .post(`/realms/${realmId}/nodes`)
            .send({ name: 'kept' })
            .expect(201),
        ).manifest,
      );
      const token = (m: Manifest) =>
        String(
          (m.export?.headers as Record<string, string>).authorization,
        ).replace(/^Basic /, '');

      await as('admin')
        .delete(`/realms/${realmId}/nodes/${node.node.id}`)
        .expect(200);

      await renew(manifest.renewalSecret, node.node.anchorId).expect(403);

      // And its line leaves the collector's file, so its exports are refused
      // too; a node still in service keeps its own. Compared, never printed.
      let tokens = deployment.collectorTokens();
      for (let i = 0; i < 20 && tokens.includes(token(manifest)); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        tokens = deployment.collectorTokens();
      }
      expect(tokens.includes(token(manifest))).toBe(false);
      expect(tokens.includes(token(kept))).toBe(true);
    });

    it('refuses a second revocation, and refuses `user` to revoke at all', async () => {
      const other = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'revokable' })
          .expect(201),
      );

      await as('user')
        .delete(`/realms/${realmId}/nodes/${other.node.id}`)
        .expect(403);

      await as('admin')
        .delete(`/realms/${realmId}/nodes/${other.node.id}`)
        .expect(200);
      await as('admin')
        .delete(`/realms/${realmId}/nodes/${other.node.id}`)
        .expect(409);
    });
  });

  // ==========================================================================
  // the delegation above: slow, online, re-issued offline
  // ==========================================================================

  /**
   * One deployment walking the life of its delegation, in the order an
   * operator meets it. Each step restarts the API, which reads the mounted
   * credential at boot and runs its renewal tick, and each ends with the same
   * check: the operator's own tree goes on working whatever happened above it.
   *
   * Last in the file, because it replaces the credential everything before it
   * ran under. All of it is the given credential: what needs a second tree — a
   * lapsed delegation, another realm, a renewal the realm above re-signed — is
   * not something one credential can stand for, and is not run.
   */
  describe('the delegation above', () => {
    let realmId: string;
    let node: CommissionedNodeView;
    let manifest: Manifest;

    /**
     * Commissions, mints and renews: the tree working, from its own root, with a
     * new member commissioned beside a fleet already out and nothing of that fleet
     * re-commissioned.
     */
    const treeWorks = async () => {
      const genesis = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      ).find((r) => r.parentRealmId === null)!;
      await as('admin')
        .post(`/realms/${genesis.id}/nodes`)
        .send({
          name: `genesis-${Date.now()}`,
          publicAddr: `genesis-${Date.now()}.e2e:4700`,
        })
        .expect(201);
      await as('admin')
        .post(`/realms/${realmId}/nodes`)
        .send({ name: `member-${Date.now()}` })
        .expect(201);
      await anonymous()
        .post(`/nodes/${node.node.id}/credential`)
        .set('Authorization', `Bearer ${manifest.renewalSecret}`)
        .send({ anchorId: node.node.anchorId, taints: [] })
        .expect(200);
    };

    /**
     * What a renewal or a re-adoption must leave as it was: every realm's
     * identity and network, and the survivor node's. Their dates move with
     * the delegation; nothing else may.
     */
    const held = async () => ({
      realms: body<RealmView[]>(await as('admin').get('/realms').expect(200))
        .map(({ id, realmId: anchorRealm, cidr, status }) => ({
          id,
          anchorRealm,
          cidr,
          status,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      survivor: (({ id, anchorId, address, status }) => ({
        id,
        anchorId,
        address,
        status,
      }))(
        body<NodeView>(
          await as('admin')
            .get(`/realms/${realmId}/nodes/${node.node.id}`)
            .expect(200),
        ),
      ),
    });

    beforeAll(async () => {
      realmId = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      ).find((r) => r.name === 'office')!.id;
      node = body<CommissionedNodeView>(
        await as('admin')
          .post(`/realms/${realmId}/nodes`)
          .send({ name: 'survivor' })
          .expect(201),
      );
      manifest = openManifest(node.manifest);
    });

    /**
     * First, while the stub still fails: the run's renewal lead makes the
     * credential due at every boot, so the restart really does ask traveller.
     */
    it('holds nothing up while traveller is slow', async () => {
      const asked = deployment.traveller.requests().length;
      const before = body<GuardianStatusView>(
        await as('admin').get('/guardian').expect(200),
      );
      const was = await held();
      deployment.traveller.set({
        status: 503,
        delayMs: 20_000,
        body: { statusCode: 503, message: 'slow' },
      });

      // The renewal is in flight for twenty seconds; neither the boot nor the
      // tree waits on it.
      const started = Date.now();
      await deployment.restartApi();
      await treeWorks();
      expect(Date.now() - started).toBeLessThan(15_000);

      expect(deployment.traveller.requests().length).toBeGreaterThan(asked);
      const during = body<GuardianStatusView>(
        await as('admin').get('/guardian').expect(200),
      );
      expect(during.lastRenewalAt).toBe(before.lastRenewalAt);
      expect(await held()).toEqual(was);
    });

    /**
     * The stub answers as traveller does before a paid period rolls over: the
     * same delegation, in the same signature. The exchange is recorded as a
     * renewal, and nothing beneath is re-signed for a chain that changed
     * nothing.
     */
    it('renews against the traveller contract, re-signing nothing that did not change', async () => {
      const before = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      ).find((r) => r.id === realmId)!;
      const was = await held();

      deployment.traveller.set(renewalAnswer(deployment.tree.renewed));
      await deployment.restartApi();

      const status = await statusWhen((s) => s.renewal === 'online');
      expect(status.notAfter).toBe(deployment.tree.renewed.notAfter);
      expect(status.lastRenewalAt).not.toBeNull();
      expect(status.cut).toBe(false);

      const after = body<RealmView[]>(
        await as('admin').get('/realms').expect(200),
      ).find((r) => r.id === realmId)!;
      expect(after.notAfter).toBe(before.notAfter);
      expect(await held()).toEqual(was);

      await treeWorks();
    });

    it('adopts the credential re-issued for offline, with nothing re-commissioned', async () => {
      const was = await held();
      const asked = deployment.traveller.requests().length;
      await deployment.restartApi(deployment.tree.fresh);

      const status = await statusWhen((s) => s.renewal === 'offline');
      expect(status.cut).toBe(false);
      expect(status.notAfter).toBe(deployment.tree.fresh.notAfter);
      expect(await held()).toEqual(was);

      // The same node, renewing on the same bearer it was commissioned with.
      await treeWorks();

      // Offline is offline: nothing was asked of traveller after the restart.
      expect(deployment.traveller.requests().length).toBe(asked);
    });
  });
});

/** A request whose signature no longer verifies: one byte of it flipped. */
function tampered(pem: string): string {
  const der = Buffer.from(
    pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''),
    'base64',
  );
  der[der.length - 20] ^= 0xff;
  const body = der
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n');
  return `-----BEGIN CERTIFICATE REQUEST-----\n${body}\n-----END CERTIFICATE REQUEST-----\n`;
}
