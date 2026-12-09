import {
  assess,
  assessCertificate,
  assessEndpoint,
  atRisk,
  blockerOf,
  mlkem1024,
  REASONS,
  SEVERITY,
  tlsVersion,
  worse,
  type Handshake,
  type Risk,
} from './inventory.risk';

/**
 * The risk function, case by case, from handshakes shaped as anchor's verdict
 * makes them (`internal/inspect/facts.go`): what each tier is, what it is not,
 * and the words the console shows.
 */
const handshake = (over: Partial<Handshake>): Handshake => ({
  keyExchange: 'classical',
  group: 'x25519',
  standing: null,
  lagging: 'client',
  protocol: 'tls',
  tlsVersion: 'TLS 1.3',
  cipher: 'TLS_AES_128_GCM_SHA256',
  ...over,
});

const tls12 = (cipher: string, group: string | null = 'secp256r1') =>
  handshake({ tlsVersion: 'TLS 1.2', cipher, group, lagging: 'unknown' });

describe('assess', () => {
  describe('none: no cryptography to rate', () => {
    it('is a flow with no cryptographic protocol, whatever else it says, under either policy', () => {
      expect(
        assess(
          handshake({ keyExchange: 'none', protocol: null, group: null }),
          'nist',
        ),
      ).toEqual({
        risk: 'none',
        code: 'none',
        reason: 'No cryptographic protocol',
      });
      // DNS is "none" to anchor too, and ICMP, and plain HTTP.
      for (const protocol of ['dns', 'icmp', 'http']) {
        expect(
          assess(handshake({ keyExchange: 'none', protocol }), 'cnsa').risk,
        ).toBe('none');
      }
    });

    it('is neither at risk nor quantum-safe, and names nobody to change', () => {
      expect(atRisk('none')).toBe(false);
      expect(blockerOf('none', 'client', 'tls')).toBeNull();
    });
  });

  describe('critical: exposed now, no quantum computer needed', () => {
    it.each([
      ['TLS 1.1', 'tls', 'TLS 1.1'],
      ['TLS 1.0', 'tls', 'TLS 1.0'],
      ['SSLv3', 'tls', 'SSLv3'],
      ['3', 'tls', 'SSL 3.0'],
      ['DTLS 1.0', 'dtls', 'DTLS 1.0'],
      ['1.0', 'dtls', 'DTLS 1.0'],
      ['1.1', 'tls', 'TLS 1.1'],
      ['0x0302', 'tls', 'TLS 1.1'],
    ])(
      'is TLS 1.1 or older: %s (%s), said as %s',
      (version, protocol, reason) => {
        expect(
          assess(
            handshake({
              protocol,
              tlsVersion: version,
              cipher: 'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA',
            }),
            'nist',
          ),
        ).toEqual({ risk: 'critical', code: 'legacy-tls', reason });
      },
    );

    it('is TLS 1.2 or DTLS 1.2 with RSA key transport, by its suite', () => {
      expect(assess(tls12('TLS_RSA_WITH_AES_128_GCM_SHA256'), 'nist')).toEqual({
        risk: 'critical',
        code: 'rsa-key-transport',
        reason: 'RSA key transport, no forward secrecy',
      });
      expect(
        assess(
          handshake({
            tlsVersion: 'DTLS 1.2',
            cipher: 'TLS_RSA_WITH_AES_256_CBC_SHA',
            group: 'rsa',
          }),
          'nist',
        ).risk,
      ).toBe('critical');
    });

    it('is TLS 1.2 with a suite that agrees no ephemeral key', () => {
      for (const suite of [
        'TLS_ECDH_ECDSA_WITH_AES_128_GCM_SHA256',
        'TLS_DH_RSA_WITH_AES_128_CBC_SHA',
        'TLS_PSK_WITH_AES_128_GCM_SHA256',
        // GOST's (RFC 9189): the client's ephemeral key against the key in
        // the server's certificate, which anchor names no family for.
        'TLS_GOSTR341112_256_WITH_KUZNYECHIK_CTR_OMAC',
        'TLS_GOSTR341112_256_WITH_MAGMA_CTR_OMAC',
        'TLS_GOSTR341112_256_WITH_28147_CNT_IMIT',
      ]) {
        expect(assess(tls12(suite, null), 'nist')).toEqual({
          risk: 'critical',
          code: 'no-forward-secrecy',
          reason: 'No forward secrecy',
        });
      }
    });

    // anchor names every suite IANA assigns, and sends the key exchange's
    // family as the group wherever no curve was read.
    it.each([
      ['TLS_RSA_WITH_AES_256_CBC_SHA256', 'rsa', 'rsa-key-transport'],
      ['TLS_RSA_PSK_WITH_AES_128_GCM_SHA256', 'rsa_psk', 'no-forward-secrecy'],
      ['TLS_ECDH_ECDSA_WITH_AES_256_CBC_SHA', 'ecdh', 'no-forward-secrecy'],
      ['TLS_PSK_WITH_AES_128_GCM_SHA256', 'psk', 'no-forward-secrecy'],
      ['TLS_KRB5_WITH_3DES_EDE_CBC_SHA', 'krb5', 'no-forward-secrecy'],
      ['TLS_DH_RSA_WITH_AES_128_CBC_SHA', 'dh', 'no-forward-secrecy'],
      ['TLS_DH_anon_WITH_AES_128_CBC_SHA', 'dh_anon', 'anonymous'],
      ['TLS_ECDH_anon_WITH_AES_128_CBC_SHA', 'x25519', 'anonymous'],
      ['TLS_ECDHE_ECDSA_WITH_NULL_SHA', 'x25519', 'null-cipher'],
      ['TLS_NULL_WITH_NULL_NULL', 'null', 'null-cipher'],
    ] as const)('is TLS 1.2 with %s, group %s', (suite, group, code) => {
      expect(assess(tls12(suite, group), 'nist')).toEqual({
        risk: 'critical',
        code,
        reason: REASONS[code],
      });
    });

    it('is TLS 1.2 with a suite named as NULL encryption or anonymous', () => {
      expect(
        assess(tls12('TLS_RSA_WITH_NULL_SHA256', null), 'nist').reason,
      ).toBe('NULL cipher suite: traffic not encrypted');
      expect(
        assess(tls12('TLS_ECDH_anon_WITH_AES_128_CBC_SHA', null), 'nist')
          .reason,
      ).toBe('Unauthenticated key exchange');
    });

    it.each([
      'diffie-hellman-group1-sha1',
      'diffie-hellman-group14-sha1',
      'diffie-hellman-group-exchange-sha1',
      'rsa1024-sha1',
      'gss-group14-sha1-toWM5Slw5Ew8Mqkay+al2g==',
    ])('is an SHA-1 SSH key exchange: %s', (kex) => {
      expect(
        assess(
          handshake({
            protocol: 'ssh',
            group: kex,
            tlsVersion: null,
            cipher: null,
          }),
          'nist',
        ),
      ).toEqual({
        risk: 'critical',
        code: 'ssh-sha1',
        reason: 'SHA-1 SSH key exchange',
      });
    });
  });

  describe('high: classical, harvest now, decrypt later', () => {
    it.each([
      ['TLS 1.3 with x25519', handshake({})],
      // anchor's verdict for any tunnel, a pre-shared key or none, since a
      // key mixed into the handshake leaves no mark on the wire.
      [
        'WireGuard with x25519',
        handshake({
          protocol: 'wireguard',
          tlsVersion: null,
          cipher: null,
          lagging: 'unknown',
        }),
      ],
      [
        'TLS 1.2 with ECDHE',
        tls12('TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', 'x25519'),
      ],
      ['TLS 1.2 with DHE', tls12('TLS_DHE_RSA_WITH_AES_128_GCM_SHA256', null)],
      [
        'TLS 1.2 with a DHE PSK suite',
        tls12('TLS_DHE_PSK_WITH_AES_128_GCM_SHA256', 'dhe_psk'),
      ],
      // Password-authenticated, and ephemeral: SRP and ECCPWD.
      [
        'TLS 1.2 with SRP',
        tls12('TLS_SRP_SHA_RSA_WITH_AES_128_CBC_SHA', 'srp'),
      ],
      [
        'TLS 1.2 with ECCPWD',
        tls12('TLS_ECCPWD_WITH_AES_128_GCM_SHA256', 'eccpwd'),
      ],
      // A number IANA has not assigned settles nothing either.
      ['TLS 1.2 with a suite nobody has named', tls12('0xFAFA', null)],
      [
        'SSH with curve25519',
        handshake({
          protocol: 'ssh',
          group: 'curve25519-sha256',
          tlsVersion: null,
          cipher: null,
        }),
      ],
      [
        'SSH with an SHA-2 group',
        handshake({
          protocol: 'ssh',
          group: 'diffie-hellman-group14-sha256',
          tlsVersion: null,
          cipher: null,
        }),
      ],
      [
        'IKEv2 with ecp256',
        handshake({
          protocol: 'ikev2',
          group: 'ecp256',
          tlsVersion: null,
          cipher: null,
        }),
      ],
      [
        'QUIC with x25519',
        handshake({ protocol: 'quic', tlsVersion: 'TLS 1.3' }),
      ],
    ])('is %s', (_, h) => {
      expect(assess(h, 'nist')).toEqual({
        risk: 'high',
        code: 'classical',
        reason: 'Classical key exchange: harvest now, decrypt later',
      });
    });

    it('does not take a TLS 1.3 suite for one without forward secrecy', () => {
      expect(
        assess(handshake({ cipher: 'TLS_AES_256_GCM_SHA384' }), 'nist').risk,
      ).toBe('high');
    });
  });

  describe('medium: post-quantum, but not NIST’s', () => {
    it.each([
      ['sntrup761x25519-sha512', 'non-nist', 'ssh'],
      ['sntrup761x25519-sha512@openssh.com', 'non-nist', 'ssh'],
      ['X25519Kyber768Draft00', 'obsolete', 'tls'],
      ['SecP256r1Kyber768Draft00', 'obsolete', 'tls'],
    ])('is %s (%s)', (group, standing, protocol) => {
      for (const policy of ['nist', 'cnsa'] as const) {
        expect(
          assess(
            handshake({
              keyExchange: 'hybrid',
              group,
              standing,
              protocol,
              lagging: null,
            }),
            policy,
          ),
        ).toEqual({
          risk: 'medium',
          code: 'not-nist',
          reason: 'Post-quantum, not NIST-standard',
        });
      }
    });

    it('does not take a post-quantum verdict with no standing on trust', () => {
      expect(
        assess(handshake({ keyExchange: 'pqc', group: 'MLKEM768' }), 'nist')
          .risk,
      ).toBe('medium');
    });

    it('is, under CNSA 2.0, a NIST group below ML-KEM-1024', () => {
      for (const group of [
        'X25519MLKEM768',
        'SecP256r1MLKEM768',
        'MLKEM512',
        'mlkem768x25519-sha256',
        'ecp256+ml-kem-768',
      ]) {
        const h = handshake({ keyExchange: 'hybrid', group, standing: 'nist' });
        expect(assess(h, 'cnsa')).toEqual({
          risk: 'medium',
          code: 'below-cnsa',
          reason: 'Post-quantum, below CNSA 2.0',
        });
        expect(assess(h, 'nist').risk).toBe('safe');
      }
    });
  });

  describe('safe: hybrid or post-quantum with ML-KEM', () => {
    it.each([
      ['X25519MLKEM768', 'hybrid', 'nist', 'Hybrid key exchange with ML-KEM'],
      [
        'SecP384r1MLKEM1024',
        'hybrid',
        'cnsa',
        'Hybrid key exchange with ML-KEM',
      ],
      ['MLKEM1024', 'pqc', 'cnsa', 'Post-quantum key exchange with ML-KEM'],
      ['MLKEM768', 'pqc', 'nist', 'Post-quantum key exchange with ML-KEM'],
      ['mlkem1024nistp384-sha384', 'hybrid', 'cnsa', REASONS.hybrid],
      ['mlkem768x25519-sha256', 'hybrid', 'nist', REASONS.hybrid],
      ['ml-kem-1024', 'pqc', 'cnsa', REASONS.pqc],
    ] as const)('is %s (%s) under %s', (group, keyExchange, policy, reason) => {
      expect(
        assess(
          handshake({ keyExchange, group, standing: 'nist', lagging: null }),
          policy,
        ),
      ).toEqual({ risk: 'safe', code: keyExchange, reason });
    });
  });

  describe('unassessed: no key exchange seen', () => {
    it('is a resumed session, and one the observer did not see whole', () => {
      expect(
        assess(handshake({ keyExchange: 'resumed', group: null }), 'nist'),
      ).toEqual({
        risk: 'unassessed',
        code: 'resumed',
        reason: 'Resumed session: no key exchange observed',
      });
      expect(
        assess(handshake({ keyExchange: 'unknown', group: null }), 'nist'),
      ).toEqual({
        risk: 'unassessed',
        code: 'not-observed',
        reason: 'Key exchange not observed',
      });
    });

    it('is encryption the observer cannot read, where it named the application and no protocol', () => {
      // SQL Server and Oracle encrypt with their own protocols, OPC UA under a
      // security policy, PostgreSQL after a GSSAPI request, RDP under its own
      // security and SNMPv3 under its user model: anchor names the application
      // from its opening and says unknown of the key exchange.
      for (const app of [
        'mssql',
        'oracle',
        'opcua',
        'postgres',
        'rdp',
        'snmpv3',
      ]) {
        expect(
          assess(
            handshake({
              keyExchange: 'unknown',
              group: null,
              protocol: null,
              tlsVersion: null,
              cipher: null,
              evidence: { 'network.protocol.name': app },
            }),
            'nist',
          ),
        ).toEqual({
          risk: 'unassessed',
          code: 'unreadable',
          reason: 'Encryption the observer cannot read',
        });
      }
      // A TLS handshake not seen whole, whatever it carries, was not observed.
      expect(
        assess(
          handshake({
            keyExchange: 'unknown',
            group: null,
            evidence: { 'network.protocol.name': 'postgres' },
          }),
          'nist',
        ).code,
      ).toBe('not-observed');
      // MySQL has no encryption of its own: after an SSLRequest it goes on to
      // TLS or to nothing, so one with no protocol is TLS not seen, as is an
      // application anchor names but this list does not.
      for (const app of ['mysql', 'http']) {
        expect(
          assess(
            handshake({
              keyExchange: 'unknown',
              group: null,
              protocol: null,
              tlsVersion: null,
              cipher: null,
              evidence: { 'network.protocol.name': app },
            }),
            'nist',
          ).code,
        ).toBe('not-observed');
      }
      // Nor is anything named no application.
      expect(
        assess(
          handshake({ keyExchange: 'unknown', group: null, protocol: null }),
          'nist',
        ).code,
      ).toBe('not-observed');
    });

    it('is a verdict it does not know, never safe', () => {
      expect(assess(handshake({ keyExchange: 'quantum' }), 'nist').risk).toBe(
        'unassessed',
      );
    });
  });

  it('codes every verdict apart, though the words repeat: an old version is its own label', () => {
    const verdicts = [
      assess(handshake({ tlsVersion: 'TLS 1.0' }), 'nist'),
      assess(handshake({ tlsVersion: 'SSLv3' }), 'nist'),
    ];
    expect(verdicts.map((v) => v.code)).toEqual(['legacy-tls', 'legacy-tls']);
    expect(verdicts.map((v) => v.reason)).toEqual(['TLS 1.0', 'SSLv3']);
  });
});

describe('assessEndpoint', () => {
  it('is high for a classical key exchange, whatever signs it: the one that fails a probe', () => {
    for (const signatureClass of ['classical', 'pqc', null]) {
      expect(
        assessEndpoint({ groupClass: 'classical', signatureClass }),
      ).toEqual({
        risk: 'high',
        code: 'endpoint-classical',
        reason: 'Classical key exchange: harvest now, decrypt later',
      });
    }
  });

  it('is medium for one that holds under a classical signature: the signatures phase', () => {
    for (const groupClass of ['hybrid', 'pqc']) {
      expect(
        assessEndpoint({ groupClass, signatureClass: 'classical' }),
      ).toEqual({
        risk: 'medium',
        code: 'classical-signature',
        reason: 'Classical signature',
      });
    }
  });

  it('is safe for a post-quantum key exchange signed post-quantum, or by what it did not say', () => {
    expect(
      assessEndpoint({ groupClass: 'hybrid', signatureClass: 'pqc' }),
    ).toEqual({
      risk: 'safe',
      code: 'hybrid',
      reason: 'Hybrid key exchange with ML-KEM',
    });
    expect(assessEndpoint({ groupClass: 'pqc' }).code).toBe('pqc');
  });
});

describe('assessCertificate', () => {
  it('is medium on a classical key, safe on an ML-DSA one', () => {
    expect(assessCertificate('classical')).toEqual({
      risk: 'medium',
      code: 'classical-signature',
      reason: 'Classical signature',
    });
    expect(assessCertificate('pqc')).toEqual({
      risk: 'safe',
      code: 'pqc-signature',
      reason: 'Post-quantum signature with ML-DSA',
    });
  });
});

describe('blockerOf', () => {
  it('says who must change for critical and high only', () => {
    expect(blockerOf('high', 'server', 'tls')).toBe('server');
    expect(blockerOf('high', 'client', 'tls')).toBe('client');
    expect(blockerOf('high', 'unknown', 'tls')).toBe('unclear');
    expect(blockerOf('critical', null, 'tls')).toBe('unclear');
    for (const risk of ['medium', 'safe', 'none', 'unassessed'] as Risk[]) {
      expect(blockerOf(risk, 'server', 'tls')).toBeNull();
    }
  });
});

describe('blockerOf, for a protocol that cannot be upgraded', () => {
  it('says the tunnel must be replaced, whichever end began it', () => {
    // WireGuard has one key exchange, x25519, and nothing to negotiate.
    expect(blockerOf('high', 'client', 'wireguard')).toBe('replace');
    expect(blockerOf('high', 'unknown', 'wireguard')).toBe('replace');
    expect(blockerOf('critical', null, 'wireguard')).toBe('replace');
    for (const risk of ['medium', 'safe', 'none', 'unassessed'] as Risk[]) {
      expect(blockerOf(risk, 'client', 'wireguard')).toBeNull();
    }
    // Every other protocol is read from its lagging side, as before.
    expect(blockerOf('high', 'client', 'openvpn')).toBe('client');
    expect(blockerOf('high', 'server', 'tls')).toBe('server');
    expect(blockerOf('high', null, null)).toBe('unclear');
  });
});

describe('ordering', () => {
  it('takes the worst assessed row for a pair, and Not assessed last', () => {
    expect(worse('critical', 'high')).toBe(true);
    expect(worse('high', 'medium')).toBe(true);
    expect(worse('medium', 'safe')).toBe(true);
    // A pair of full hybrid handshakes and resumptions of them is safe.
    expect(worse('safe', 'unassessed')).toBe(true);
    expect(worse('unassessed', 'safe')).toBe(false);
    // Any cryptography a pair was seen to use outranks none; none outranks
    // what could not be assessed.
    expect(worse('safe', 'none')).toBe(true);
    expect(worse('none', 'unassessed')).toBe(true);
  });

  it('shows at-risk tiers first, then what could not be assessed, then safe, then no cryptography', () => {
    const tiers = Object.entries(SEVERITY)
      .sort(([, a], [, b]) => a - b)
      .map(([risk]) => risk);
    expect(tiers).toEqual([
      'critical',
      'high',
      'medium',
      'unassessed',
      'safe',
      'none',
    ]);
    expect(['critical', 'high', 'medium'].every((r) => atRisk(r as Risk))).toBe(
      true,
    );
    expect(atRisk('safe') || atRisk('unassessed') || atRisk('none')).toBe(
      false,
    );
  });
});

describe('mlkem1024', () => {
  it('finds ML-KEM-1024 in every registry’s spelling, and nothing else', () => {
    for (const g of [
      'MLKEM1024',
      'SecP384r1MLKEM1024',
      'MLKEM1024X448',
      'mlkem1024nistp384-sha384',
      'mlkem1024-sha384',
      'ecp384+ml-kem-1024',
    ]) {
      expect(mlkem1024(g)).toBe(true);
    }
    for (const g of ['X25519MLKEM768', 'MLKEM512', 'x25519', null]) {
      expect(mlkem1024(g)).toBe(false);
    }
  });
});

describe('tlsVersion', () => {
  it('reads anchor’s names, bare versions and wire numbers', () => {
    expect(tlsVersion('TLS 1.3')).toEqual({
      label: 'TLS 1.3',
      legacy: false,
      tls13: true,
    });
    expect(tlsVersion('TLS 1.2')).toMatchObject({
      legacy: false,
      tls13: false,
    });
    expect(tlsVersion('DTLS 1.2')).toMatchObject({
      legacy: false,
      tls13: false,
    });
    expect(tlsVersion('DTLS 1.3')).toMatchObject({ tls13: true });
    expect(tlsVersion('DTLS 1.0')).toMatchObject({ legacy: true });
    expect(tlsVersion('1.2')).toMatchObject({ legacy: false, tls13: false });
    expect(tlsVersion('0x0304')).toMatchObject({
      label: 'TLS 1.3',
      tls13: true,
    });
    expect(tlsVersion('0xFEFF')).toMatchObject({
      label: 'DTLS 1.0',
      legacy: true,
    });
  });

  it('says nothing of nothing, or of what it cannot read', () => {
    expect(tlsVersion(null)).toBeNull();
    expect(tlsVersion('')).toBeNull();
    expect(tlsVersion('0x7F1C')).toBeNull();
    expect(tlsVersion('TLS 2.0')).toBeNull();
    expect(tlsVersion('banana')).toBeNull();
  });
});
