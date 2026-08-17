import {
  inboxPrefix,
  nodeSubject,
  nodeTags,
  realmSubject,
} from './conflux-node.subjects';

/**
 * The subject scheme is a convention, so what these tests pin is the *strings*
 * — because three things have to agree on them and only one is in this
 * repository: the credentials a client reads, the client that uses them, and a
 * traveller permission template if that is ever adopted.
 *
 * Nothing here asserts enforcement, because there is none to assert: isolation
 * is per guardian and the NATS account provides it. `scripts/e2e-veilnet-test.sh`
 * is where that is demonstrated against a live server.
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
    // So that `realm.<r>.node.*` reads as "any machine in this realm" rather
    // than "any machine anywhere" — which matters if the traveller template is
    // ever adopted, and reads better regardless.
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
    expect(nodeSubject(REALM, NODE.toUpperCase())).toBe(
      nodeSubject(REALM, NODE),
    );
  });

  it('carries no address anywhere', () => {
    // An address is what a realm allocates and what the overlay routes on. It
    // is deliberately not a subject: a client resolves one to node subjects
    // over the realm subject instead.
    const subjects = [
      realmSubject(REALM),
      nodeSubject(REALM, NODE),
      inboxPrefix(NODE),
    ].join(' ');

    expect(subjects).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

describe('nodeTags', () => {
  it('names the realm and the node for a traveller template to substitute', () => {
    // Nothing reads these today. They are the only mechanism by which the
    // traveller could enforce this scheme without learning anything about this
    // deployment's database: `realm.{{tag(realm)}}.node.{{tag(node)}}` expands
    // from exactly these values, per connection, from one account JWT signed
    // once. Verified against nats-server 2.14.5.
    expect(nodeTags(REALM, NODE)).toEqual([`realm:${REALM}`, `node:${NODE}`]);
  });

  it('matches the subjects such a template would expand to', () => {
    const [realmTag, nodeTag] = nodeTags(REALM, NODE);
    const expanded = `realm.${realmTag.split(':')[1]}.node.${nodeTag.split(':')[1]}`;

    expect(expanded).toBe(nodeSubject(REALM, NODE));
  });
});
