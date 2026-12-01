import type { DeadlineScope } from '../config/deadlines';
import type { RiskCode } from './inventory.risk';

/**
 * A readiness report's findings, numbered by what the risk function decided
 * (`inventory.risk.ts`), each code in exactly one, and the API's words for
 * each: what was seen, why it matters, what to do, and how to see it done.
 * The order is the report's: worst first, then as numbered.
 */

export type Severity = 'critical' | 'high' | 'medium' | 'informational';

export interface FindingSpec {
  id: string;
  codes: RiskCode[];
  title: string;
  severity: Severity;
  /** What it is found in: the observed pairs, or guardian-wide. */
  on: 'pairs' | 'endpoints' | 'signatures';
  /** What its fix is due by: now, or the first deadline for these; null for nothing to fix. */
  due: 'now' | DeadlineScope[] | null;
  /** Who must change, where nothing observed says. */
  owner: string;
  description: string;
  significance: string;
  remediation: string;
  fixCheck: string;
}

const NEW_REPORT =
  'Open a new report after the change: the services leave this finding from their next flow, and the Inventory shows what they agree now.';

export const FINDINGS: FindingSpec[] = [
  {
    id: 'PQ-01',
    codes: ['null-cipher'],
    title: 'NULL cipher suite: traffic not encrypted',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server and the client: either may allow it.',
    description:
      'The connection agreed a NULL cipher suite: the traffic is at most authenticated, never encrypted.',
    significance:
      'Anyone on the network path reads the traffic as it passes. No key, and no quantum computer, is needed.',
    remediation:
      'Remove every NULL cipher suite from the server and the client, so no handshake can agree one, and move to TLS 1.3, whose suites all encrypt.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-02',
    codes: ['legacy-tls'],
    title: 'Deprecated TLS or SSL (TLS 1.1 or older)',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server: it chose the version.',
    description:
      'The handshake agreed TLS 1.1 or older, DTLS 1.0, or SSL, which RFC 8996 deprecates.',
    significance:
      'These versions rest on cryptography that is weak today, without a quantum computer, and none of them can carry a post-quantum key exchange.',
    remediation:
      'Disable SSL, TLS 1.0 and TLS 1.1 on the server; allow TLS 1.2 at least, and offer TLS 1.3 with a hybrid ML-KEM group such as X25519MLKEM768.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-03',
    codes: ['rsa-key-transport'],
    title: 'RSA key transport',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server: it chose the cipher suite.',
    description:
      "The client encrypted the session keys with the server's RSA key. There is no ephemeral key exchange.",
    significance:
      "Anyone who ever obtains the server's private key can decrypt every recorded session, with no quantum computer needed. This is the weakest transport protection the observers saw.",
    remediation:
      'Allow only ephemeral (ECDHE) cipher suites with TLS 1.2, or move to TLS 1.3 and offer X25519MLKEM768; then retire the RSA key-transport suites.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-04',
    codes: ['no-forward-secrecy'],
    title: 'No forward secrecy',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server: it chose the cipher suite.',
    description:
      "The cipher suite agrees its keys without an ephemeral key: static (EC)DH, a pre-shared key, Kerberos, or GOST's.",
    significance:
      'Whoever later holds the long-term key decrypts every recorded session, with no quantum computer needed.',
    remediation:
      'Allow only ephemeral (ECDHE or DHE) cipher suites, or move to TLS 1.3 with a hybrid ML-KEM group.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-05',
    codes: ['anonymous'],
    title: 'Unauthenticated key exchange',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server: it chose the cipher suite.',
    description:
      'The key exchange was anonymous (DH_anon or ECDH_anon): neither end proved who it was.',
    significance:
      'Anyone on the network path can stand between the two ends and read or change the traffic.',
    remediation:
      'Remove the anonymous cipher suites, authenticate the server with a certificate, and move to TLS 1.3.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-06',
    codes: ['ssh-sha1'],
    title: 'SHA-1 SSH key exchange',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server: it chose the method.',
    description:
      'The SSH key exchange was a SHA-1 method, such as diffie-hellman-group14-sha1, which RFC 9142 deprecates.',
    significance:
      'SHA-1 is broken for collision resistance, and these methods use fixed or small groups.',
    remediation:
      "Remove the SHA-1 methods from the server's KexAlgorithms and offer mlkem768x25519-sha256 beside curve25519-sha256.",
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-07',
    codes: ['classical'],
    title: 'Classical key exchange: harvest now, decrypt later',
    severity: 'high',
    on: 'pairs',
    due: ['key-exchange'],
    owner:
      'The side the observers saw hold it back, step by step, or nobody, for a tunnel that is replaced.',
    description:
      "The key exchange was classical alone: ECDHE, DHE, an SSH or IKE group with no post-quantum part, or a WireGuard tunnel's x25519.",
    significance:
      'Traffic recorded today can be decrypted once a cryptographically relevant quantum computer exists, so data that must stay confidential for years is exposed now.',
    remediation:
      'Where the server must change, offer a hybrid ML-KEM group (X25519MLKEM768 in TLS 1.3, mlkem768x25519-sha256 in SSH); where the client must, update it to one that offers one; where the protocol cannot be upgraded (WireGuard), move the tunnel to VeilNet. The roadmap names the side for each server and application.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-08',
    codes: ['endpoint-classical'],
    title: 'TLS endpoint agrees a classical key exchange',
    severity: 'high',
    on: 'endpoints',
    due: ['key-exchange'],
    owner:
      'The server: guardian offered a post-quantum group, and it chose a classical one.',
    description:
      "Guardian's probe completed a handshake with the endpoint, offering a post-quantum group, and the endpoint agreed a classical one.",
    significance:
      'Traffic recorded today can be decrypted once a cryptographically relevant quantum computer exists.',
    remediation:
      "Enable a hybrid ML-KEM group (X25519MLKEM768 or SecP256r1MLKEM768) on the endpoint's TLS server, which takes TLS 1.3.",
    fixCheck:
      'Probe the endpoint again from Discover, TLS endpoints: it passes once it agrees ML-KEM.',
  },
  {
    id: 'PQ-09',
    codes: ['not-nist'],
    title: 'Post-quantum, not NIST-standard',
    severity: 'medium',
    on: 'pairs',
    due: ['key-exchange'],
    owner: 'Whichever end chose the group; most often the server.',
    description:
      'The key exchange was post-quantum but not ML-KEM (FIPS 203): sntrup761, or a pre-standard Kyber draft.',
    significance:
      'Not a NIST standard, so not approved under FIPS 140-3; the Kyber drafts are obsolete and leaving clients.',
    remediation:
      'Offer ML-KEM in its place: X25519MLKEM768 in TLS, mlkem768x25519-sha256 in SSH.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-10',
    codes: ['below-cnsa'],
    title: 'Post-quantum, below CNSA 2.0',
    severity: 'medium',
    on: 'pairs',
    due: ['cnsa'],
    owner: 'Whichever end chose the group; most often the server.',
    description:
      'The key exchange used ML-KEM below ML-KEM-1024, which CNSA 2.0 requires.',
    significance:
      'Quantum-safe by NIST, but not by CNSA 2.0, which national security systems are held to.',
    remediation:
      'Offer an ML-KEM-1024 group: SecP384r1MLKEM1024 or MLKEM1024 in TLS, mlkem1024nistp384-sha384 in SSH.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-11',
    codes: ['classical-signature'],
    title: 'Classical signatures',
    severity: 'medium',
    on: 'signatures',
    due: ['signatures'],
    owner: 'The issuer, for each certificate; the server, for each endpoint.',
    description:
      "Certificates this guardian issued on classical keys (RSA or ECDSA), and endpoints that agree a post-quantum key exchange under a classical certificate's signature.",
    significance:
      'A quantum computer could forge these signatures and impersonate what they vouch for. A signature matters only while it is trusted, so this is the later, signatures phase.',
    remediation:
      'Re-issue each certificate on an ML-DSA key from Manage, Certificates, and serve a chain signed with ML-DSA on each endpoint.',
    fixCheck:
      'A re-issued certificate leaves this finding in the next report; an endpoint at its next probe.',
  },
  {
    id: 'PQ-12',
    codes: ['resumed', 'not-observed'],
    title: 'Key exchange not observed',
    severity: 'informational',
    on: 'pairs',
    due: null,
    owner: 'Nobody yet: nothing was seen to change.',
    description:
      'No full handshake was seen: the sessions resumed earlier ones, or the observer did not see the handshake whole.',
    significance:
      "Nothing can be said of these pairs' key exchange until a full handshake is seen.",
    remediation:
      'Observe longer, or restart the client so it makes a full handshake.',
    fixCheck: 'A later report rates them once a full handshake is seen.',
  },
  {
    id: 'PQ-13',
    codes: ['unreadable'],
    title: 'Encryption the observer cannot read',
    severity: 'informational',
    on: 'pairs',
    due: null,
    owner: "The server's operator: only its configuration says.",
    description:
      "The service encrypts, or may, with its application's own protocol, which the observer does not read: SQL Server's or Oracle's; OPC UA under a security policy, PostgreSQL after a GSSAPI request (or a TLS one whose handshake went unseen, which its opening cannot tell apart), RDP under its own security, SNMPv3 under its user model.",
    significance:
      "Its key exchange cannot be rated from the traffic, so it may be classical and open to harvest now, decrypt later (SNMPv3's rests on keys set beforehand, outside any exchange).",
    remediation:
      'Check on each server which encryption it uses, and with what key exchange; where it offers TLS, move to TLS 1.3 with a hybrid ML-KEM group, which the observer rates.',
    fixCheck:
      'These pairs stay here while they use their own encryption; one moved to TLS is rated from its next flow.',
  },
];
