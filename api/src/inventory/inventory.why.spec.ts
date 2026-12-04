import { assess, blockerOf, type Policy } from './inventory.risk';
import { why, type Worst } from './inventory.why';

/** The detail sheet's sentence for each kind of handshake. */
const say = (
  over: Partial<Worst['row']>,
  policy: Policy = 'nist',
  serverReady = false,
): string => {
  const row: Worst['row'] = {
    keyExchange: 'classical',
    group: 'x25519',
    standing: null,
    lagging: null,
    protocol: 'tls',
    tlsVersion: 'TLS 1.3',
    cipher: 'TLS_AES_128_GCM_SHA256',
    clientOfferedPq: false,
    evidence: {},
    ...over,
  };
  const { risk, code, reason } = assess(row, policy);
  return why(
    { row, risk, code, reason },
    blockerOf(risk, row.lagging, row.protocol),
    serverReady,
    policy,
  );
};

describe('why', () => {
  it('names what the client offered and what the server chose, for a server that refused', () => {
    expect(
      say({
        lagging: 'server',
        clientOfferedPq: true,
        evidence: { 'tls.key_share_groups': ['X25519MLKEM768', 'x25519'] },
      }),
    ).toBe(
      'The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.',
    );
    expect(
      say({
        protocol: 'ssh',
        group: 'curve25519-sha256',
        lagging: 'server',
        clientOfferedPq: true,
        evidence: {
          'ssh.client_kex': ['sntrup761x25519-sha512', 'curve25519-sha256'],
        },
      }),
    ).toBe(
      'The client offered sntrup761x25519-sha512, but the server chose curve25519-sha256, which is quantum-vulnerable. The server must change.',
    );
  });

  it('says a WireGuard tunnel cannot be upgraded, and to move it to VeilNet', () => {
    const wireguard = {
      protocol: 'wireguard',
      tlsVersion: null,
      cipher: null,
      authentication: 'unobservable',
    };
    const expected =
      'WireGuard derives its keys from x25519 alone and cannot negotiate anything else, so neither end can be upgraded to post-quantum. Move this tunnel to VeilNet.';
    expect(say({ ...wireguard, lagging: 'client' })).toBe(expected);
    expect(say({ ...wireguard, lagging: 'unknown' })).toBe(expected);
  });

  it('puts it on the client that offered nothing, and says when the server is ready', () => {
    expect(say({ lagging: 'client' })).toBe(
      'The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change.',
    );
    expect(say({ lagging: 'client' }, 'nist', true)).toBe(
      'The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change; the server already negotiates post-quantum key exchange with other clients.',
    );
  });

  it('says when it cannot tell', () => {
    expect(
      say({
        lagging: 'unknown',
        clientOfferedPq: true,
        evidence: { 'tls.supported_groups': ['X25519MLKEM768', 'x25519'] },
      }),
    ).toBe(
      'The client listed ML-KEM-768 without sending a key share for it, and the ' +
        'server chose x25519. The server may have avoided an extra round trip, ' +
        'so it cannot be determined which side must change.',
    );
    expect(say({ lagging: 'unknown' })).toBe(
      "Only the server's choice, x25519, was observed, so it cannot be determined which side must change.",
    );
  });

  it('says there is nothing to assess where no cryptographic protocol is used', () => {
    expect(say({ keyExchange: 'none', protocol: 'dns', group: null })).toBe(
      'This traffic carries no cryptographic protocol, so there is no key exchange to assess.',
    );
  });

  it('says what is weak today, without a quantum computer', () => {
    expect(say({ tlsVersion: 'TLS 1.1' })).toBe(
      'TLS 1.1 is deprecated and has known weaknesses that need no quantum computer to exploit.',
    );
    expect(
      say({
        tlsVersion: 'TLS 1.2',
        group: 'rsa',
        cipher: 'TLS_RSA_WITH_AES_128_GCM_SHA256',
      }),
    ).toMatch(/RSA key/);
    expect(
      say({
        tlsVersion: 'TLS 1.2',
        group: null,
        cipher: 'TLS_ECDH_ECDSA_WITH_AES_128_GCM_SHA256',
      }),
    ).toMatch(/^TLS_ECDH_ECDSA_WITH_AES_128_GCM_SHA256 uses no ephemeral key/);
    expect(
      say({
        tlsVersion: 'TLS 1.2',
        group: null,
        cipher: 'TLS_ECDH_anon_WITH_AES_128_CBC_SHA',
      }),
    ).toBe(
      'The key exchange is unauthenticated, so an attacker on the network ' +
        'path can intercept the connection.',
    );
    expect(say({ protocol: 'ssh', group: 'diffie-hellman-group1-sha1' })).toBe(
      'diffie-hellman-group1-sha1 relies on SHA-1, which RFC 9142 deprecates.',
    );
  });

  it('says why post-quantum is not enough, or is', () => {
    const pq = { keyExchange: 'hybrid', lagging: null } as const;
    expect(
      say({ ...pq, group: 'sntrup761x25519-sha512', standing: 'non-nist' }),
    ).toBe(
      'sntrup761x25519-sha512 is post-quantum but not a NIST standard (FIPS 203).',
    );
    expect(
      say({ ...pq, group: 'X25519Kyber768Draft00', standing: 'obsolete' }),
    ).toBe(
      'X25519Kyber768Draft00 is a pre-standard Kyber draft, not ML-KEM (FIPS 203).',
    );
    expect(
      say({ ...pq, group: 'X25519MLKEM768', standing: 'nist' }, 'cnsa'),
    ).toBe(
      'X25519MLKEM768 uses ML-KEM-768 (FIPS 203), a NIST standard, but CNSA 2.0 requires ML-KEM-1024.',
    );
    expect(say({ ...pq, group: 'X25519MLKEM768', standing: 'nist' })).toBe(
      'The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).',
    );
    expect(
      say({ ...pq, group: 'SecP384r1MLKEM1024', standing: 'nist' }, 'cnsa'),
    ).toBe(
      'The key exchange used SecP384r1MLKEM1024 (ML-KEM-1024, FIPS 203), ' +
        'which meets CNSA 2.0.',
    );
  });

  it('names no group where none was recorded, and calls it quantum-vulnerable once', () => {
    expect(say({ group: null, lagging: 'server', clientOfferedPq: true })).toBe(
      'The client offered a post-quantum group, but the server chose a quantum-vulnerable group. The server must change.',
    );
    expect(say({ group: null, lagging: 'client' })).toBe(
      'The client offered no post-quantum group, so the server chose a quantum-vulnerable group. The client must change.',
    );
    const pq = { keyExchange: 'hybrid', group: null, lagging: null } as const;
    expect(say({ ...pq, standing: 'non-nist' })).toBe(
      'The group is post-quantum but not a NIST standard (FIPS 203).',
    );
    expect(say({ ...pq, standing: 'obsolete' })).toBe(
      'The group is a pre-standard Kyber draft, not ML-KEM (FIPS 203).',
    );
    expect(say({ ...pq, standing: 'nist' })).toBe(
      'The key exchange used a post-quantum group.',
    );
    expect(say({ ...pq, standing: 'nist' }, 'cnsa')).toBe(
      'The group uses ML-KEM (FIPS 203), a NIST standard, but CNSA 2.0 requires ML-KEM-1024.',
    );
  });

  it('says whose encryption the observer cannot read, and to check it by hand', () => {
    expect(
      say({
        keyExchange: 'unknown',
        group: null,
        protocol: null,
        tlsVersion: null,
        cipher: null,
        evidence: { 'network.protocol.name': 'mssql' },
      }),
    ).toBe(
      "SQL Server encrypts with its own protocol, which the observer cannot read, so its key exchange cannot be assessed. Check the server's encryption settings by hand.",
    );
  });

  it('says an application that may encrypt may, where its opening does not say it does', () => {
    // A PostgreSQL client that asked for GSSAPI, or for TLS and saw none; OPC
    // UA, RDP and SNMPv3, which may also run in the clear.
    expect(
      say({
        keyExchange: 'unknown',
        group: null,
        protocol: null,
        tlsVersion: null,
        cipher: null,
        evidence: { 'network.protocol.name': 'postgres' },
      }),
    ).toBe(
      "PostgreSQL may encrypt with its own protocol, which the observer cannot read, so its key exchange cannot be assessed. Check the server's encryption settings by hand.",
    );
  });

  it('says why nothing could be assessed', () => {
    expect(say({ keyExchange: 'resumed', group: null })).toBe(
      'Every flow resumed an earlier session, so no key exchange was observed.',
    );
    expect(say({ keyExchange: 'unknown', group: null })).toBe(
      'The full handshake was not observed, so the key exchange is unknown.',
    );
  });
});
