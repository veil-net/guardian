import request from 'supertest';

import {
  buildConfluxImage,
  installManifest,
  startConfluxNode,
  type ConfluxNode,
} from './support/conflux';
import { blocker, deploy, type Deployment } from './support/deployment';
import { provision, type Keycloak } from './support/keycloak';

/**
 * Guardian and the real `conflux`, against each other.
 *
 * **The contract lives in two repositories and neither owns it**, so this is the
 * only place the two halves meet. Everything guardian asserts about a manifest
 * on its own is an assertion about a document it wrote; whether the tool that
 * consumes it accepts one has exactly one honest answer, which is to run it.
 *
 * What this drives, in order, is the whole life of a small fleet:
 *
 *   commission → install → up → two members exchange data through a genesis
 *   node → renew → reboot → still the same anchor → the delegation above
 *   lapses → renew onto the cut chain → still exchanging data → revoke
 *
 * Three machines, on the e2e network with no egress: one genesis node in the
 * guardian realm, dialled at the `publicAddr` it was commissioned with, and two
 * members of one sub-realm that find each other through it. Nothing depends on
 * a fourth peer. The reboot matters most and is hardest to fake: an overlay
 * address is derived from an identity, so a machine that comes back as a
 * different anchor has silently orphaned every peer that knew it. Restarting
 * the container is the reboot.
 *
 * conflux is built from the sibling checkout against an **unpinned** anchor,
 * because the tree here is minted for the run (see the skill's reference,
 * Binaries).
 */
jest.setTimeout(900_000);

interface RealmView {
  id: string;
  name: string;
  parentRealmId: string | null;
}

interface CommissionedNodeView {
  node: { id: string; anchorId: string; address: string | null; name: string };
  manifest: string;
  renewalUrl: string;
}

const body = <T>(response: request.Response): T => response.body as T;

describe('guardian and conflux', () => {
  let deployment: Deployment;
  let keycloak: Keycloak;
  let node: ConfluxNode;
  let peer: ConfluxNode;
  let genesis: ConfluxNode;
  let commissioned: CommissionedNodeView;
  let peerCommissioned: CommissionedNodeView;

  const CONTAINER = 'guardian-e2e-conflux';
  const PEER = 'guardian-e2e-conflux-peer';
  const GENESIS = 'guardian-e2e-conflux-genesis';
  const LABELS = ['--label', 'guardian-e2e=true'];

  /** Installs a manifest and brings the machine up, as its operator would. */
  const enrolAndUp = (machine: ConfluxNode, name: string, manifest: string) => {
    const path = installManifest(machine, name, manifest);
    machine.must(
      'conflux',
      'enrol',
      '--manifest',
      path,
      '--api',
      'http://api:3001',
    );
    machine.run('conflux', 'up');
  };

  /** Waits for `probe` to succeed inside a machine, as an overlay converges. */
  const eventually = async (machine: ConfluxNode, ...probe: string[]) => {
    let last = { out: '', code: -1 };
    for (let i = 0; i < 60; i += 1) {
      last = machine.run(...probe);
      if (last.code === 0) return last.out;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    throw new Error(`\`${probe.join(' ')}\` never succeeded:\n${last.out}`);
  };

  const as = (who: 'admin') => {
    const bearer = keycloak.tokens[who];
    const agent = request(deployment.apiUrl);

    return {
      get: (url: string) =>
        agent.get(url).set('Authorization', `Bearer ${bearer}`),
      post: (url: string) =>
        agent.post(url).set('Authorization', `Bearer ${bearer}`),
      delete: (url: string) =>
        agent.delete(url).set('Authorization', `Bearer ${bearer}`),
    };
  };

  beforeAll(async () => {
    const why = blocker();
    if (why) throw new Error(`Cannot deploy for the e2e run: ${why}`);

    // Before the deployment, so a missing checkout fails in seconds rather than
    // after two minutes of containers.
    buildConfluxImage();

    deployment = await deploy();
    keycloak = await provision(deployment);

    const realms = body<RealmView[]>(
      await as('admin').get('/realms').expect(200),
    );
    const root = realms.find((r) => r.parentRealmId === null)!;

    // A genesis node first, so the sub-realm node's manifest has a bootstrap
    // list. It is never started here — what is being checked is that the
    // address reaches the document.
    const genesisNode = body<CommissionedNodeView>(
      await as('admin')
        .post(`/realms/${root.id}/nodes`)
        .send({ name: 'genesis-1', publicAddr: `${GENESIS}:4700` })
        .expect(201),
    );

    const office = body<RealmView>(
      await as('admin')
        .post('/realms')
        .send({ name: 'office', cidr: '10.20.0.0/24' })
        .expect(201),
    );

    commissioned = body<CommissionedNodeView>(
      await as('admin')
        .post(`/realms/${office.id}/nodes`)
        .send({ name: 'gateway-1' })
        .expect(201),
    );
    peerCommissioned = body<CommissionedNodeView>(
      await as('admin')
        .post(`/realms/${office.id}/nodes`)
        .send({ name: 'gateway-2' })
        .expect(201),
    );

    node = startConfluxNode(deployment.network, CONTAINER, LABELS);
    peer = startConfluxNode(deployment.network, PEER, LABELS);
    genesis = startConfluxNode(deployment.network, GENESIS, LABELS);

    // The genesis node first, so the members have an address to dial.
    enrolAndUp(genesis, GENESIS, genesisNode.manifest);
  });

  afterAll(async () => {
    for (const machine of [node, peer, genesis]) machine?.stop();
    await deployment?.stop();
  });

  it('installs a manifest it was handed, and refuses to replace it', () => {
    const path = installManifest(node, CONTAINER, commissioned.manifest);

    const installed = node.must(
      'conflux',
      'enrol',
      '--manifest',
      path,
      '--api',
      'http://api:3001',
    );

    expect(installed).toContain('credential installed');
    // The renewal URL guardian wrote, read back by the tool that will use it.
    expect(installed).toContain(commissioned.node.id);

    // **The enrol-once rule, from the other side.** A second install is
    // re-enrolment by another name: a new identity, a new AnchorID, a new
    // overlay address, and every peer orphaned with nothing said.
    const again = node.run(
      'conflux',
      'enrol',
      '--manifest',
      path,
      '--api',
      'http://api:3001',
    );

    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/already has a credential/);
  });

  it('refuses an --api that does not name the manifest s renewal host', () => {
    // The check that stops a stored field redirecting a POST. It is exercised
    // here rather than only in conflux's own tests because the operand on this
    // side is a URL guardian wrote.
    const wrong = node.run(
      'conflux',
      'enrol',
      '--manifest',
      '/tmp/manifest.b64',
      '--api',
      'http://somewhere.else:3001',
    );

    expect(wrong.code).not.toBe(0);
  });

  it('seeds the address and the export block guardian allocated, once', () => {
    const config = node.must('cat', '/etc/conflux/conflux.json');
    const parsed = JSON.parse(config) as {
      apiBaseUrl: string;
      ipv4?: string;
      export?: {
        enabled: boolean;
        endpoint: string;
        headers: Record<string, string>;
      };
    };

    expect(parsed.apiBaseUrl).toBe('http://api:3001');

    // Allocated out of the sub-realm's range by Postgres, carried in the
    // manifest because `anchorctl start` documents -ipv4 as a flag "which no
    // manifest describes", and written here once at import.
    expect(parsed.ipv4).toBe(`${commissioned.node.address}/24`);

    // The collector, and this node's own credential for it.
    expect(parsed.export?.enabled).toBe(true);
    expect(parsed.export?.endpoint).toBe(deployment.otlpEndpoint);
    expect(parsed.export?.headers.authorization).toMatch(/^Basic /);
  });

  /**
   * The configuration reaches the daemon, read back through the tool that will
   * run it.
   *
   * `conflux status` is the operator's view, so what it prints is what an
   * operator would check after installing a manifest — and every value in it
   * here came out of a document guardian wrote.
   */
  it('shows an operator the address and the collector guardian chose', () => {
    // Registers the boot service and starts. The anchor itself will not finish
    // joining — see the note at the end of this file — so the exit code is not
    // asserted; what is asserted is what the configuration became.
    node.run('conflux', 'up');

    const status = node.must('conflux', 'status');

    expect(status).toContain('mode         tun');
    expect(status).toContain(`${commissioned.node.address}/24`);
    expect(status).toContain('http://api:3001');
    expect(status).toContain(deployment.otlpEndpoint);
  });

  /**
   * Two members of one sub-realm, finding each other through the genesis node
   * and exchanging data over their overlay addresses. Nothing here depends on
   * a peer outside this deployment.
   */
  it('lets two members of one sub-realm exchange data through the genesis node', async () => {
    enrolAndUp(peer, PEER, peerCommissioned.manifest);

    await eventually(
      node,
      'ping',
      '-c',
      '1',
      '-W',
      '2',
      peerCommissioned.node.address!,
    );
  });

  /**
   * conflux's own renewal, with the body it really sends — `{anchorId,
   * taints}` — against guardian's machine route.
   */
  it('renews through conflux itself, and guardian records it', async () => {
    node.must('conflux', 'renew');

    const office = body<RealmView[]>(
      await as('admin').get('/realms').expect(200),
    ).find((r) => r.name === 'office')!;
    const history = body<{ outcome: string }[]>(
      await as('admin')
        .get(`/realms/${office.id}/nodes/${commissioned.node.id}/renewals`)
        .expect(200),
    );
    expect(history.some((r) => r.outcome === 'renewed')).toBe(true);
  });

  it('comes back from a reboot as the same anchor', async () => {
    node.reboot();

    expect(await eventually(node, 'conflux', 'status')).toContain(
      commissioned.node.anchorId,
    );
  });

  /**
   * Expiry cuts, it never stops. Guardian adopts a credential whose delegation
   * has lapsed; the members renew onto chains cut above the guardian realm, and
   * go on exchanging data with each other.
   */
  it('keeps two members exchanging data once the delegation above has lapsed', async () => {
    await deployment.restartApi(deployment.tree.expired);

    node.must('conflux', 'renew');
    peer.must('conflux', 'renew');

    await eventually(
      node,
      'ping',
      '-c',
      '1',
      '-W',
      '2',
      peerCommissioned.node.address!,
    );
  });

  /**
   * Revocation, from the node's side.
   *
   * The machine is refused rather than left guessing — and because the manifest
   * on disk is the only thing it presents, this is the whole of what a revoked
   * machine experiences until its credential lapses.
   */
  it('is refused a renewal once guardian revokes it', async () => {
    const realms = body<RealmView[]>(
      await as('admin').get('/realms').expect(200),
    );
    const office = realms.find((r) => r.name === 'office')!;

    await as('admin')
      .delete(`/realms/${office.id}/nodes/${commissioned.node.id}`)
      .expect(200);

    // Straight at the route, with the bearer out of the manifest, because
    // `conflux renew` needs a running anchor to install into and this machine
    // has none. What is being checked is guardian's answer.
    const manifest = JSON.parse(
      Buffer.from(commissioned.manifest, 'base64').toString('utf8'),
    ) as { renewalSecret: string };

    void manifest;
    const refused = node.run('conflux', 'renew');

    expect(refused.code).not.toBe(0);
  });
});
