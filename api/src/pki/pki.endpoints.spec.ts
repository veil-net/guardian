import { judged } from './pki.endpoints';
import { CertToolRefused, type Probed, type ProbedLeaf } from './pki.tool';

/**
 * What a probe's answer keeps, without a server: `judged` alone, over answers
 * written as conflux writes them. pki.tool.spec.ts probes a real one.
 */
describe('a probe, judged', () => {
  const leaf: ProbedLeaf = {
    subject: 'CN=intranet.office.example.gov',
    issuer: 'CN=Northern Command Issuing CA,O=Example',
    serial: '5E:0B:1D:9A:44:C2:73:08:AA:19:E4:60:3F:7D:21:B6',
    notBefore: '2026-10-08T09:07:00Z',
    notAfter: '2026-12-07T09:12:00Z',
  };

  const probed = (over: Partial<Probed> = {}): Probed => ({
    address: 'intranet.office.example.gov:443',
    peer: '10.20.0.40:443',
    serverName: 'intranet.office.example.gov',
    version: 'TLS 1.3',
    cipher: 'TLS_AES_128_GCM_SHA256',
    group: 'X25519MLKEM768',
    groupClass: 'hybrid',
    signature: 'ML-DSA-65',
    signatureExact: true,
    signatureClass: 'pqc',
    chain: {
      valid: true,
      authentication: 'pqc',
      purpose: 'server',
      name: 'intranet.office.example.gov',
      at: '2026-11-09T09:42:00Z',
      chain: [
        {
          subject: leaf.subject,
          serial: leaf.serial,
          key: { algorithm: 'ML-DSA-65', class: 'pqc' },
          signature: 'ML-DSA-65',
          signatureClass: 'pqc',
          notAfter: leaf.notAfter,
        },
      ],
    },
    presentedClass: 'pqc',
    leaf,
    ...over,
  });

  const dated = {
    leafNotBefore: leaf.notBefore,
    leafNotAfter: leaf.notAfter,
    leafIssuer: leaf.issuer,
  };

  it('dates and names the leaf of a chain that verified, and names the certificate from here', () => {
    const { outcome, report } = judged(probed(), true);
    expect(outcome).toBe('holds');
    expect(report).toMatchObject({
      chainValid: true,
      authentication: 'pqc',
      leafSerial: leaf.serial,
      ...dated,
    });
  });

  it('dates and names the leaf of a chain that did not verify, and names no certificate from here', () => {
    const other: ProbedLeaf = {
      ...leaf,
      issuer: 'CN=Example Public RSA CA 2024,O=Example Trust Services,C=US',
    };
    const { outcome, report } = judged(
      probed({
        signature: 'RSA 2048',
        signatureClass: 'classical',
        presentedClass: 'classical',
        chain: {
          valid: false,
          problem: 'x509: certificate signed by unknown authority',
          purpose: 'server',
          at: '2026-11-09T09:42:00Z',
        },
        leaf: other,
      }),
      true,
    );
    expect(outcome).toBe('holds');
    expect(report.chainValid).toBe(false);
    expect(report.leafSerial).toBeUndefined();
    expect(report.authentication).toBeUndefined();
    expect(report).toMatchObject({
      leafNotBefore: other.notBefore,
      leafNotAfter: other.notAfter,
      leafIssuer: 'CN=Example Public RSA CA 2024,O=Example Trust Services,C=US',
    });
  });

  it('keeps no serial of a chain the system’s roots vouch for, only here’s, but dates it', () => {
    // With no authority here, no chain is one of this guardian's, whatever conflux checked it against.
    const { report } = judged(probed(), false);
    expect(report.chainValid).toBe(false);
    expect(report.leafSerial).toBeUndefined();
    expect(report).toMatchObject(dated);
  });

  it('dates the leaf of an endpoint that fails the requirement too', () => {
    const { outcome, report } = judged(
      probed({ group: 'P-384', groupClass: 'classical' }),
      true,
    );
    expect(outcome).toBe('fails');
    expect(report).toMatchObject({
      problem: 'classical key exchange: P-384',
      ...dated,
    });
  });

  it('dates nothing when conflux reported no leaf, as one before 1.1.0 does', () => {
    const old = probed();
    delete old.leaf;
    const { outcome, report } = judged(old, true);
    expect(outcome).toBe('holds');
    expect(report.leafSerial).toBe(leaf.serial);
    for (const field of ['leafNotBefore', 'leafNotAfter', 'leafIssuer'])
      expect(report).not.toHaveProperty(field);
  });

  it('keeps only why, for a handshake that never completed', () => {
    const { outcome, report } = judged(
      new CertToolRefused(
        'intranet.office.example.gov:443: dial tcp 10.20.0.40:443: connect: connection refused',
      ),
      true,
    );
    expect(outcome).toBe('unreachable');
    expect(report).toEqual({
      problem: 'dial tcp 10.20.0.40:443: connect: connection refused',
    });
  });
});
