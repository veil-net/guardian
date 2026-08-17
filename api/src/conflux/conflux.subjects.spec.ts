import {
  confluxPermissions,
  confluxSubject,
  confluxTags,
  inboxPrefix,
  realmSubject,
} from './conflux.subjects';

/**
 * The subject scheme is asserted here and exercised for real by
 * `scripts/e2e-veilnet-test.sh`, which checks a live nats-server actually
 * enforces what these permissions say. These tests pin the strings, because
 * three things have to agree on them — the permissions, the bundle a client
 * reads, and the traveller's permission template — and only one of the three is
 * in this repository.
 */

const REALM = '11111111-1111-4111-8111-111111111111';
const CONFLUX = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const OTHER = 'cccccccc-3333-4333-8333-cccccccccccc';

describe('subjects', () => {
  it('names a realm and a conflux inside it', () => {
    expect(realmSubject(REALM)).toBe(`realm.${REALM}`);
    expect(confluxSubject(REALM, CONFLUX)).toBe(
      `realm.${REALM}.conflux.${CONFLUX}`,
    );
  });

  it('nests the conflux subject under the realm', () => {
    // Load-bearing: a flat `conflux.<id>` would need `pub` on `conflux.*` for a
    // client to reach a peer, and that wildcard would cross every realm in the
    // deployment. Nesting bounds it.
    expect(
      confluxSubject(REALM, CONFLUX).startsWith(`${realmSubject(REALM)}.`),
    ).toBe(true);
  });

  it('gives each conflux its own inbox prefix', () => {
    expect(inboxPrefix(CONFLUX)).toBe(`_INBOX.${CONFLUX}`);
    expect(inboxPrefix(CONFLUX)).not.toBe(inboxPrefix(OTHER));
  });

  it('lowercases, because a subject is matched literally', () => {
    expect(realmSubject(REALM.toUpperCase())).toBe(realmSubject(REALM));
  });
});

describe('confluxPermissions', () => {
  const permissions = confluxPermissions(REALM, CONFLUX);

  it('publishes to the realm and to any conflux in it', () => {
    // Any peer, because sending one a message is the point.
    expect(permissions.pub?.allow).toEqual([
      `realm.${REALM}`,
      `realm.${REALM}.conflux.*`,
    ]);
  });

  it('subscribes to the realm and to its own subject only', () => {
    expect(permissions.sub?.allow).toEqual([
      `realm.${REALM}`,
      `realm.${REALM}.conflux.${CONFLUX}`,
      `_INBOX.${CONFLUX}.>`,
    ]);
  });

  it('does not let a conflux subscribe to a peer, or to the shared inbox', () => {
    const subscribable = permissions.sub?.allow ?? [];

    expect(subscribable).not.toContain(`realm.${REALM}.conflux.*`);
    expect(subscribable).not.toContain('_INBOX.>');
    expect(subscribable).not.toContain(confluxSubject(REALM, OTHER));
  });

  it('allows exactly one response per request rather than publishing to inboxes', () => {
    // The alternative is `pub` on `_INBOX.>`, which would let any conflux
    // publish into any other's replies. `resp` is the server remembering the
    // reply subject it just handed out.
    expect(permissions.resp?.max).toBe(1);
    expect(permissions.resp?.ttl).toBeGreaterThan(0);
    expect(permissions.pub?.allow).not.toContain('_INBOX.>');
  });
});

describe('confluxTags', () => {
  it('names the realm and the conflux for the traveller template to substitute', () => {
    // `realm.{{tag(realm)}}.conflux.{{tag(conflux)}}` in a scoped signing key's
    // template expands to the same subjects the local path enforces directly.
    expect(confluxTags(REALM, CONFLUX)).toEqual([
      `realm:${REALM}`,
      `conflux:${CONFLUX}`,
    ]);
  });
});
