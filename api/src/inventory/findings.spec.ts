import { FINDINGS } from './findings';

describe('FINDINGS', () => {
  it('titles each finding in the words security reports use, NIST’s “quantum-vulnerable” for classical cryptography', () => {
    expect(FINDINGS.map((f) => [f.id, f.title])).toEqual([
      ['PQ-01', 'NULL cipher suite: traffic is not encrypted'],
      ['PQ-02', 'Deprecated TLS or SSL version (TLS 1.1 or older)'],
      ['PQ-03', 'RSA key transport'],
      ['PQ-04', 'No forward secrecy'],
      ['PQ-05', 'Unauthenticated key exchange'],
      ['PQ-06', 'SHA-1 SSH key exchange'],
      ['PQ-07', 'Quantum-vulnerable key exchange (harvest now, decrypt later)'],
      ['PQ-08', 'TLS endpoint negotiates a quantum-vulnerable key exchange'],
      ['PQ-09', 'Post-quantum, but not a NIST standard'],
      ['PQ-10', 'Post-quantum, but below CNSA 2.0'],
      ['PQ-11', 'Quantum-vulnerable signatures'],
      ['PQ-12', 'Key exchange not observed'],
      ['PQ-13', 'Encryption the observer cannot read'],
    ]);
  });

  it('says each in whole sentences, and never “classical” where it means quantum-vulnerable', () => {
    for (const f of FINDINGS) {
      for (const text of [
        f.owner,
        f.description,
        f.significance,
        f.remediation,
        f.fixCheck,
      ]) {
        expect(text).toMatch(/^[A-Z].*[.)]$/s);
      }
      for (const text of [
        f.title,
        f.owner,
        f.description,
        f.significance,
        f.remediation,
        f.fixCheck,
      ]) {
        expect(text).not.toMatch(/\bclassical\b/i);
      }
    }
  });
});
