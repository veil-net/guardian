import {
  inboxPrefix,
  nodePermissions,
  nodeSubject,
  nodeTags,
  realmSubject,
} from './conflux-node.subjects';

/**
 * The subject scheme is asserted here and exercised for real by
 * `scripts/e2e-veilnet-test.sh`, which checks a live nats-server actually
 * enforces what these permissions say. These tests pin the strings, because
 * three things have to agree on them — the permissions, the bundle a client
 * reads, and the traveller's permission template — and only one of the three is
 * in this repository.
 */

const REALM = '11111111-1111-4111-8111-111111111111';
const NODE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const OTHER = 'cccccccc-3333-4333-8333-cccccccccccc';

describe('subjects', () => {
  it('names a realm and a node inside it', () => {
    expect(realmSubject(REALM)).toBe(`realm.${REALM}`);
    expect(nodeSubject(REALM, NODE)).toBe(`realm.${REALM}.node.${NODE}`);
  });

  it('nests the node subject under the realm', () => {
    // Load-bearing: a flat `node.<id>` would need `pub` on `node.*` for a
    // client to reach a peer, and that wildcard would cross every realm in the
    // deployment. Nesting bounds it.
    expect(nodeSubject(REALM, NODE).startsWith(`${realmSubject(REALM)}.`)).toBe(
      true,
    );
  });

  it('gives each node its own inbox prefix', () => {
    expect(inboxPrefix(NODE)).toBe(`_INBOX.${NODE}`);
    expect(inboxPrefix(NODE)).not.toBe(inboxPrefix(OTHER));
  });

  it('lowercases, because a subject is matched literally', () => {
    expect(realmSubject(REALM.toUpperCase())).toBe(realmSubject(REALM));
  });
});

describe('nodePermissions', () => {
  const permissions = nodePermissions(REALM, NODE);

  it('publishes to the realm and to any node in it', () => {
    // Any peer, because sending one a message is the point.
    expect(permissions.pub?.allow).toEqual([
      `realm.${REALM}`,
      `realm.${REALM}.node.*`,
    ]);
  });

  it('subscribes to the realm and to its own subject only', () => {
    expect(permissions.sub?.allow).toEqual([
      `realm.${REALM}`,
      `realm.${REALM}.node.${NODE}`,
      `_INBOX.${NODE}.>`,
    ]);
  });

  it('does not let a node subscribe to a peer, or to the shared inbox', () => {
    const subscribable = permissions.sub?.allow ?? [];

    expect(subscribable).not.toContain(`realm.${REALM}.node.*`);
    expect(subscribable).not.toContain('_INBOX.>');
    expect(subscribable).not.toContain(nodeSubject(REALM, OTHER));
  });

  it('allows exactly one response per request rather than publishing to inboxes', () => {
    // The alternative is `pub` on `_INBOX.>`, which would let any node publish
    // into any other's replies. `resp` is the server remembering the
    // reply subject it just handed out.
    expect(permissions.resp?.max).toBe(1);
    expect(permissions.resp?.ttl).toBeGreaterThan(0);
    expect(permissions.pub?.allow).not.toContain('_INBOX.>');
  });
});

describe('nodeTags', () => {
  it('names the realm and the node for the traveller template to substitute', () => {
    // `realm.{{tag(realm)}}.node.{{tag(node)}}` in a scoped signing key's
    // template expands to the same subjects the local path enforces directly.
    expect(nodeTags(REALM, NODE)).toEqual([`realm:${REALM}`, `node:${NODE}`]);
  });
});
