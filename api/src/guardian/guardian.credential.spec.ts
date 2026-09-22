import { parseGuardianCredential } from './guardian.credential';

/** A complete artifact, field for field as the issuing API emits one. */
const credential = {
  formatVersion: 1,
  kind: 'realm',
  guardianId: 'g-01HZY',
  guardianName: 'Example Agency',
  tier: 'tier2',
  realmId: 'realmmsrkb4ul4dpucj2235u3d5tx6g4qxdbpg3vzkaxrkwc5zip2fn7a',
  genesis: '00112233445566778899aabbccddeeff',
  parent: 'realmvqpgiie3qxioqf467a5mdjk6bz243orw5pka7up3eps4jssr22qq',
  pub: 'aabbccdd',
  key: 'ffeeddcc',
  chain: 'Y2hhaW4=',
  notAfter: '2026-12-13T04:12:00.000Z',
  severedAt: null,
  bootstrap: ['bootstrap.example.com:4700'],
  renewalUrl: 'https://api.example.com/guardians/g-01HZY/delegation',
  renewalToken: 'g-01HZY.c2VjcmV0',
  release: {
    manifestUrl: 'https://api.example.com/anchor/release',
    pin: null,
    binaries: [],
  },
  issuedAt: '2026-09-13T04:12:00.000Z',
};

const encoded = (doc: unknown) =>
  Buffer.from(JSON.stringify(doc), 'utf8').toString('base64');

describe('parseGuardianCredential', () => {
  it('accepts the artifact base64, which is how it is handed over', () => {
    const parsed = parseGuardianCredential(encoded(credential), 'test');

    expect(parsed.realmId).toBe(credential.realmId);
    expect(parsed.tier).toBe('tier2');
  });

  it('accepts the JSON directly', () => {
    // An operator who decoded it to look inside and saved that is a routine
    // thing to do, and refusing it teaches nothing.
    expect(
      parseGuardianCredential(JSON.stringify(credential), 'test').guardianId,
    ).toBe('g-01HZY');
  });

  it('refuses another format version by equality, not by range', () => {
    // A field change is a new number and a coordinated release. A stack holding
    // an older number does not get a migration; it gets a refusal and is
    // rebuilt.
    for (const formatVersion of [0, 2, 3]) {
      expect(() =>
        parseGuardianCredential(
          encoded({ ...credential, formatVersion }),
          'test',
        ),
      ).toThrow(/format version/);
    }
  });

  it('refuses an anchor manifest by name', () => {
    // The two are base64 of JSON holding a private key and are indistinguishable
    // at a glance, which is exactly why `kind` exists. An anchor manifest fed in
    // here would otherwise be missing thirty fields and report that instead.
    expect(() =>
      parseGuardianCredential(
        encoded({ ...credential, kind: 'anchor' }),
        'test',
      ),
    ).toThrow(/"anchor" manifest and this guardian needs a "realm" one/);
  });

  it('names every missing field at once', () => {
    const { pub, key, renewalToken, ...rest } = credential;
    void pub;
    void key;
    void renewalToken;

    // One per run turns provisioning into a guessing game, and in practice the
    // fields are all present or all absent: what is being read is either the
    // right document or the wrong one.
    expect(() => parseGuardianCredential(encoded(rest), 'test')).toThrow(
      /pub, key, renewalToken/,
    );
  });

  it('refuses a credential carrying no delegation', () => {
    // The unpaid tier is issued with a window that has already closed rather
    // than with no chain, precisely so a stack can be deployed and see it
    // verify its own tree. A null here is a document that cannot be used for
    // anything.
    expect(() =>
      parseGuardianCredential(encoded({ ...credential, chain: null }), 'test'),
    ).toThrow(/no delegation chain/);
  });

  it('refuses something that is neither base64 nor JSON', () => {
    expect(() => parseGuardianCredential('not a credential!!', 'test')).toThrow(
      /neither base64 nor JSON/,
    );
  });

  it('keeps severedAt as its own date rather than folding it into notAfter', () => {
    // Renewing does not move it: it is the link above this realm, and only the
    // issuer can renew that. Folding them would tell an operator their realm
    // expires on a date renewing cannot change.
    const parsed = parseGuardianCredential(
      encoded({ ...credential, severedAt: '2026-11-01T00:00:00.000Z' }),
      'test',
    );

    expect(parsed.severedAt).toBe('2026-11-01T00:00:00.000Z');
    expect(parsed.notAfter).toBe(credential.notAfter);
  });
});
