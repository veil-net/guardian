import type { DeadlineScope } from '../config/deadlines';
import type { RiskCode } from './inventory.risk';

/**
 * A readiness report's findings, numbered by what the risk function decided
 * (`inventory.risk.ts`), each code in exactly one, and the API's words for
 * each, as the report names them: who must change, its description, its
 * risk, its recommendation, and how to verify the fix. Classical cryptography
 * is "quantum-vulnerable", NIST's word (IR 8547), in everything the report
 * prints, these words and the evidence lines (`inventory.why.ts`) included,
 * which the Inventory sheet and the Plan show too; the Discover pages' own
 * filter and badges keep "classical".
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
  'After the change, open a new report: each service leaves this finding from its next flow, and the Inventory shows what it negotiates now.';

export const FINDINGS: FindingSpec[] = [
  {
    id: 'PQ-01',
    codes: ['null-cipher'],
    title: 'NULL cipher suite: traffic is not encrypted',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server and the client: either can allow it.',
    description:
      'The connection negotiated a NULL cipher suite, so the traffic is at most authenticated and is never encrypted.',
    significance:
      'Anyone on the network path can read the traffic as it passes. No key and no quantum computer are needed.',
    remediation:
      'Remove every NULL cipher suite from the server and the client so that no handshake can negotiate one, and move to TLS 1.3, whose cipher suites all encrypt.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-02',
    codes: ['legacy-tls'],
    title: 'Deprecated TLS or SSL version (TLS 1.1 or older)',
    severity: 'critical',
    on: 'pairs',
    due: 'now',
    owner: 'The server: it chose the version.',
    description:
      'The handshake negotiated TLS 1.1 or older, DTLS 1.0, or SSL. RFC 8996 deprecates TLS 1.0, TLS 1.1 and DTLS 1.0, and RFC 6176 and RFC 7568 prohibit SSL 2.0 and SSL 3.0.',
    significance:
      'These versions have known weaknesses that need no quantum computer to exploit, and none of them can carry a post-quantum key exchange.',
    remediation:
      'Disable SSL, TLS 1.0 and TLS 1.1 on the server. Require TLS 1.2 at minimum, and offer TLS 1.3 with a hybrid ML-KEM group such as X25519MLKEM768.',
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
      "The client encrypted the session keys with the server's RSA key instead of agreeing them in an ephemeral key exchange.",
    significance:
      "Anyone who obtains the server's private key, now or in the future, can decrypt every recorded session. No quantum computer is needed.",
    remediation:
      'Allow only ephemeral (ECDHE) cipher suites with TLS 1.2, or move to TLS 1.3 and offer X25519MLKEM768. Then remove the RSA key-transport cipher suites.',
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
      'The cipher suite derives its keys without an ephemeral key: static (EC)DH, a pre-shared key, Kerberos, or GOST.',
    significance:
      'Anyone who later obtains the long-term key can decrypt every recorded session. No quantum computer is needed.',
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
      'The key exchange was anonymous (DH_anon or ECDH_anon), so neither end proved its identity.',
    significance:
      'An attacker on the network path can sit between the two ends and read or change the traffic.',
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
    owner:
      "The server: SSH takes the client's first choice among the methods the server allows, so the server must stop allowing these.",
    description:
      'The SSH key exchange used a SHA-1 method, such as diffie-hellman-group14-sha1, deprecated by RFC 9142.',
    significance:
      'SHA-1 is broken for collision resistance, and these methods use fixed or small groups, so they are weak today, without a quantum computer.',
    remediation:
      "Remove the SHA-1 methods from the server's KexAlgorithms, and offer mlkem768x25519-sha256 alongside curve25519-sha256.",
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-07',
    codes: ['classical'],
    title: 'Quantum-vulnerable key exchange (harvest now, decrypt later)',
    severity: 'high',
    on: 'pairs',
    due: ['key-exchange'],
    owner:
      'The side the observers saw holding it back, step by step; for a tunnel that is replaced, neither.',
    description:
      "The key exchange used only quantum-vulnerable cryptography: ECDHE, DHE, an SSH or IKE group with no post-quantum component, or a WireGuard tunnel's x25519.",
    significance:
      'An attacker can record this traffic now and decrypt it once a cryptographically relevant quantum computer exists. Data that must stay confidential for years is already exposed.',
    remediation:
      'Where the server must change, offer a hybrid ML-KEM group (X25519MLKEM768 in TLS 1.3, mlkem768x25519-sha256 in SSH). Where the client must change, update it to a version that offers one. Where the protocol cannot be upgraded (WireGuard), move the tunnel to VeilNet. The roadmap names the side for each server and application.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-08',
    codes: ['endpoint-classical'],
    title: 'TLS endpoint negotiates a quantum-vulnerable key exchange',
    severity: 'high',
    on: 'endpoints',
    due: ['key-exchange'],
    owner:
      'The server: guardian offered a post-quantum group, and the server chose a quantum-vulnerable one.',
    description:
      "Guardian's probe completed a TLS handshake with the endpoint and offered a post-quantum group, but the endpoint chose a quantum-vulnerable one.",
    significance:
      'An attacker can record this traffic now and decrypt it once a cryptographically relevant quantum computer exists.',
    remediation:
      "Enable a hybrid ML-KEM group (X25519MLKEM768 or SecP256r1MLKEM768) on the endpoint's TLS server. Both require TLS 1.3.",
    fixCheck:
      'Probe the endpoint again from Discover, TLS endpoints. It passes once it negotiates ML-KEM.',
  },
  {
    id: 'PQ-09',
    codes: ['not-nist'],
    title: 'Post-quantum, but not a NIST standard',
    severity: 'medium',
    on: 'pairs',
    due: ['key-exchange'],
    owner: 'Whichever side chose the group, most often the server.',
    description:
      'The key exchange was post-quantum but not ML-KEM (FIPS 203): sntrup761, or a pre-standard Kyber draft.',
    significance:
      'It is not a NIST standard, so it is not approved under FIPS 140-3. The Kyber drafts are obsolete and are being removed from clients.',
    remediation:
      'Offer ML-KEM instead: X25519MLKEM768 in TLS, mlkem768x25519-sha256 in SSH.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-10',
    codes: ['below-cnsa'],
    title: 'Post-quantum, but below CNSA 2.0',
    severity: 'medium',
    on: 'pairs',
    due: ['cnsa'],
    owner: 'Whichever side chose the group, most often the server.',
    description:
      'The key exchange used ML-KEM below ML-KEM-1024, the level CNSA 2.0 requires.',
    significance:
      "It is quantum-safe under NIST's guidance, but not under CNSA 2.0, which applies to national security systems.",
    remediation:
      'Offer an ML-KEM-1024 group: SecP384r1MLKEM1024 or MLKEM1024 in TLS, mlkem1024nistp384-sha384 in SSH.',
    fixCheck: NEW_REPORT,
  },
  {
    id: 'PQ-11',
    codes: ['classical-signature'],
    title: 'Quantum-vulnerable signatures',
    severity: 'medium',
    on: 'signatures',
    due: ['signatures'],
    owner: 'The issuer for each certificate; the server for each endpoint.',
    description:
      'Certificates this guardian issued on quantum-vulnerable keys (RSA or ECDSA), and endpoints that negotiate a post-quantum key exchange but present a certificate with a quantum-vulnerable signature.',
    significance:
      'A quantum computer could forge these signatures and impersonate what they vouch for. A signature only has to resist forgery while it is trusted, so this belongs to the later signatures phase.',
    remediation:
      'Re-issue each certificate on an ML-DSA key from Manage, Certificates, and serve a certificate chain signed with ML-DSA on each endpoint.',
    fixCheck:
      'A re-issued certificate leaves this finding in the next report, and an endpoint at its next probe.',
  },
  {
    id: 'PQ-12',
    codes: ['resumed', 'not-observed'],
    title: 'Key exchange not observed',
    severity: 'informational',
    on: 'pairs',
    due: null,
    owner:
      'Not yet known: a full handshake shows what, if anything, must change.',
    description:
      'No full handshake was seen: the sessions resumed earlier ones, or the observer did not see the whole handshake.',
    significance:
      "These pairs' key exchange cannot be assessed until a full handshake is seen.",
    remediation:
      'Observe for longer, or restart the client so that it makes a full handshake.',
    fixCheck: 'A later report rates them once a full handshake is seen.',
  },
  {
    id: 'PQ-13',
    codes: ['unreadable'],
    title: 'Encryption the observer cannot read',
    severity: 'informational',
    on: 'pairs',
    due: null,
    owner: "The server's operator: only its configuration shows what it uses.",
    description:
      "The service encrypts, or may encrypt, with its application's own protocol, which the observer cannot read: SQL Server's or Oracle's; OPC UA under a security policy; PostgreSQL after a GSSAPI request (or a TLS request whose handshake was not seen, which its opening cannot tell apart); RDP with its own security; SNMPv3 with its user-based security model.",
    significance:
      "Its key exchange cannot be assessed from the traffic, so it may be quantum-vulnerable and open to harvest now, decrypt later. (SNMPv3's keys are set in advance, outside any key exchange.)",
    remediation:
      'Check on each server which encryption it uses and with what key exchange. Where it offers TLS, move to TLS 1.3 with a hybrid ML-KEM group, which the observer can assess.',
    fixCheck:
      'These pairs stay here while they use their own encryption. A pair moved to TLS is rated from its next flow.',
  },
];

/**
 * Why the report leaves something out (`exclusions` in `report.ts`), in its
 * words; `lastOn` takes the day the last flow record arrived.
 */
export const LEFT_OUT = {
  silentSince: (lastOn: string) =>
    `No flow records in the reporting period; the last arrived on ${lastOn}.`,
  silentNever: 'Commissioned to observe, but no flow records have arrived yet.',
  notObserving:
    'Commissioned without the observer, and no flow records arrived from it in the reporting period.',
  noCryptography:
    'No cryptographic protocol, so there is no key exchange to assess. Each is listed in the CBOM and the CSV.',
  networkFilter:
    "Left out by the report's network filter, which reads one network.",
  otherRealms: 'Outside the selected scope: this report covers one realm.',
  noHandshake: 'No handshake completed, so there was nothing to assess.',
  othersMade:
    'Not yours: this report lists only the TLS endpoints and certificates you made.',
};
