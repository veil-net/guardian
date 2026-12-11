import { appProtocolOf, OWN_ENCRYPTION } from './app-protocols';

/**
 * What a handshake risks, in the words the console shows: one pure function,
 * applied to each inventory row on every read. The console never recomputes it.
 *
 * **From the row's own handshake, and from nothing else.** anchor's observer
 * already said how the keys were agreed (`key_exchange`), with what (`group`),
 * where a post-quantum group stands (`standing`) and which side held a
 * classical one back (`lagging`); this reads those, the TLS version and the
 * cipher, and says how exposed the traffic is:
 *
 * - **critical**, exposed now, no quantum computer needed: a NULL cipher suite,
 *   TLS 1.1 or older, TLS 1.2 or older agreeing its keys by RSA key transport
 *   or without forward secrecy, an SHA-1 SSH key exchange (RFC 9142);
 * - **high**, any other classical key exchange: harvest now, decrypt later;
 * - **medium**, post-quantum but not NIST's (sntrup761, the Kyber drafts), and
 *   under CNSA 2.0 a NIST group below ML-KEM-1024;
 * - **safe**, hybrid or post-quantum with ML-KEM (FIPS 203);
 * - **unassessed**, where no key exchange was seen: a resumed session, a
 *   handshake the observer did not see whole, or encryption it does not read
 *   (an application it named, such as SQL Server, under its own encryption);
 * - **none**, traffic that carries no cryptographic protocol at all (ICMP, DNS,
 *   service discovery, plain HTTP): there is no key exchange to rate, so it is
 *   neither at risk nor quantum-safe. Rated by the cryptography a flow uses,
 *   and by its own: an overlay flow is rated as it is, not as the tunnel that
 *   carries it.
 *
 * Re-assessed on every read rather than stored, so a policy is a query
 * parameter and a change to these rules applies to everything kept.
 *
 * Each verdict carries a stable `code` beside its words: what a report numbers
 * its findings by, since the words cannot be read back (an old TLS version is
 * said as its own label). The TLS endpoints guardian probes and the
 * certificates it issued are rated here too (`assessEndpoint`,
 * `assessCertificate`), on the same tiers, so risk stays one set of rules.
 */

export type Risk =
  'critical' | 'high' | 'medium' | 'safe' | 'none' | 'unassessed';
export type Policy = 'nist' | 'cnsa';
export type Blocker = 'server' | 'client' | 'replace' | 'unclear';

export const POLICIES: readonly Policy[] = ['nist', 'cnsa'];

/** The facts of one row that decide its risk. */
export interface Handshake {
  keyExchange: string;
  group: string | null;
  standing: string | null;
  lagging: string | null;
  protocol: string | null;
  tlsVersion: string | null;
  cipher: string | null;
  /** The row's evidence, where the application protocol anchor named is read (`app-protocols.ts`). */
  evidence?: Record<string, unknown>;
}

/**
 * Why, as a stable code: one per rule below, whatever the words. `legacy-tls`
 * is TLS 1.1 or older, any SSL, DTLS 1.0; `endpoint-classical` a probed
 * endpoint's classical key exchange; `classical-signature` and
 * `pqc-signature` a signature, on an issued certificate or a probed endpoint's
 * chain.
 */
export type RiskCode =
  | 'null-cipher'
  | 'legacy-tls'
  | 'rsa-key-transport'
  | 'no-forward-secrecy'
  | 'anonymous'
  | 'ssh-sha1'
  | 'classical'
  | 'endpoint-classical'
  | 'not-nist'
  | 'below-cnsa'
  | 'classical-signature'
  | 'pqc-signature'
  | 'hybrid'
  | 'pqc'
  | 'resumed'
  | 'not-observed'
  | 'unreadable'
  | 'none';

export interface Assessment {
  risk: Risk;
  code: RiskCode;
  /** A few words saying why, as the console's table shows them. */
  reason: string;
}

/**
 * How bad, for choosing a service pair's risk from its rows: the worst row
 * that was assessed. Not assessed ranks below quantum-safe, so a pair whose
 * full handshakes are hybrid and whose other flows resumed one of them is
 * quantum-safe, and a pair is "Not assessed" only when nothing of it was. No
 * cryptography ranks below any cryptography a pair was seen to use.
 */
const RANK: Record<Risk, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  safe: 2,
  none: 1,
  unassessed: 0,
};

/**
 * How urgent, for ordering what an operator reads: the at-risk tiers, then
 * what could not be assessed, then what is safe, then what uses no
 * cryptography.
 */
export const SEVERITY: Record<Risk, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  unassessed: 3,
  safe: 4,
  none: 5,
};

/** Whether `a` is a worse risk than `b`, for a pair made of rows. */
export const worse = (a: Risk, b: Risk): boolean => RANK[a] > RANK[b];

/** At risk: what the inventory exists to find. */
export const atRisk = (risk: Risk): boolean =>
  risk === 'critical' || risk === 'high' || risk === 'medium';

/** Each code's words, but `legacy-tls`'s: the version's own label. */
export const REASONS = {
  'null-cipher': 'NULL cipher suite: traffic not encrypted',
  'rsa-key-transport': 'RSA key transport, no forward secrecy',
  'no-forward-secrecy': 'No forward secrecy',
  anonymous: 'Unauthenticated key exchange',
  'ssh-sha1': 'SHA-1 SSH key exchange',
  classical: 'Classical key exchange: harvest now, decrypt later',
  'endpoint-classical': 'Classical key exchange: harvest now, decrypt later',
  'not-nist': 'Post-quantum, not NIST-standard',
  'below-cnsa': 'Post-quantum, below CNSA 2.0',
  'classical-signature': 'Classical signature',
  'pqc-signature': 'Post-quantum signature with ML-DSA',
  hybrid: 'Hybrid key exchange with ML-KEM',
  pqc: 'Post-quantum key exchange with ML-KEM',
  resumed: 'Resumed session: no key exchange observed',
  'not-observed': 'Key exchange not observed',
  unreadable: 'Encryption the observer cannot read',
  none: 'No cryptographic protocol',
} as const satisfies Record<Exclude<RiskCode, 'legacy-tls'>, string>;

/** A verdict, in its code's words. */
const said = (
  risk: Risk,
  code: Exclude<RiskCode, 'legacy-tls'>,
): Assessment => ({ risk, code, reason: REASONS[code] });

/** The risk of one row's handshake under `policy`. */
export function assess(h: Handshake, policy: Policy): Assessment {
  switch (h.keyExchange) {
    case 'none':
      return said('none', 'none');
    case 'classical':
      return classical(h);
    case 'pqc':
    case 'hybrid':
      return postQuantum(h, policy);
    case 'resumed':
      return said('unassessed', 'resumed');
    default:
      // anchor named the application from its opening and no protocol it
      // reads: the application's own encryption (`OWN_ENCRYPTION`).
      return h.keyExchange === 'unknown' &&
        !h.protocol &&
        Object.hasOwn(OWN_ENCRYPTION, appProtocolOf(h.evidence) ?? '')
        ? said('unassessed', 'unreadable')
        : said('unassessed', 'not-observed');
  }
}

function classical(h: Handshake): Assessment {
  const version = tlsVersion(h.tlsVersion, h.protocol);
  if (version?.legacy) {
    return { risk: 'critical', code: 'legacy-tls', reason: version.label };
  }

  // TLS 1.2 and older choose their key exchange with the cipher suite.
  if (version && !version.tls13) {
    switch (suiteClass(h.cipher ?? '')) {
      case 'null':
        return said('critical', 'null-cipher');
      case 'rsa':
        return said('critical', 'rsa-key-transport');
      case 'static':
        return said('critical', 'no-forward-secrecy');
      case 'anon':
        return said('critical', 'anonymous');
    }
  }

  // Every SHA-1 method: diffie-hellman-group1-sha1, -group14-sha1,
  // -group-exchange-sha1, rsa1024-sha1 and GSS-API's, which RFC 9142 retires.
  if (h.protocol === 'ssh' && h.group && /sha1(-|$)/.test(h.group)) {
    return said('critical', 'ssh-sha1');
  }

  return said('high', 'classical');
}

/** What a TLS 1.2 key exchange settles on its own. */
type SuiteClass = 'rsa' | 'static' | 'anon' | 'null';

/**
 * What a TLS 1.2 suite settles on its own, or null for an ephemeral,
 * authenticated key exchange (classical, High): read off how the suite agrees
 * its keys, as anchor reads it (`tls12KeyExchange` in internal/inspect/tls.go).
 *
 * anchor names every suite IANA assigns (`0x%04X` only a codepoint it does
 * not), and reads the family off that name, as this does: a flow's group,
 * which anchor fills with the family where no curve was read, says nothing the
 * name has not, and is empty wherever the name settles nothing.
 *
 * - `null`: a NULL cipher: the traffic is not encrypted at all.
 * - `anon`: ephemeral, but unauthenticated, so anybody in the path agrees it.
 * - `rsa`: RSA key transport.
 * - `static`: no ephemeral key: static (EC)DH, a pre-shared key alone or with
 *   RSA, Kerberos; and GOST's (RFC 9189), whose client agrees its ephemeral
 *   key with the key in the server's certificate, so whoever later holds that
 *   key reads every session.
 *
 * Every other family -- (EC)DHE and their PSK forms, SRP, ECCPWD and a suite
 * nobody has named -- is an ephemeral, authenticated exchange.
 */
function suiteClass(cipher: string): SuiteClass | null {
  if (cipher === 'TLS_NULL_WITH_NULL_NULL' || cipher.includes('_WITH_NULL_')) {
    return 'null';
  }
  // Its name says its hash, not how it agrees its keys: anchor reads no
  // family off it.
  if (cipher.startsWith('TLS_GOSTR341112_256_WITH_')) return 'static';
  switch (keyExchangeFamily(cipher)) {
    case 'null':
      return 'null';
    case 'ecdh_anon':
    case 'dh_anon':
      return 'anon';
    case 'rsa':
      return 'rsa';
    case 'rsa_psk':
    case 'ecdh':
    case 'dh':
    case 'psk':
    case 'krb5':
      return 'static';
    default:
      return null;
  }
}

/**
 * anchor's word for how a TLS 1.2 suite agrees its keys, from the part of its
 * IANA name between `TLS_` and `_WITH_`; null for a suite named some other way
 * (GOST's) or known only by number.
 */
function keyExchangeFamily(cipher: string): string | null {
  const kx = /^TLS_(.+?)_WITH_/.exec(cipher)?.[1];
  switch (kx) {
    case 'ECDHE_ECDSA':
    case 'ECDHE_RSA':
      return 'ecdhe';
    case 'ECDHE_PSK':
      return 'ecdhe_psk';
    case 'DHE_RSA':
    case 'DHE_DSS':
    case 'DHE_RSA_EXPORT':
    case 'DHE_DSS_EXPORT':
      return 'dhe';
    case 'DHE_PSK':
    case 'PSK_DHE':
      return 'dhe_psk';
    case 'RSA':
    case 'RSA_EXPORT':
      return 'rsa';
    case 'RSA_PSK':
      return 'rsa_psk';
    case 'ECDH_ECDSA':
    case 'ECDH_RSA':
      return 'ecdh';
    case 'DH_DSS':
    case 'DH_RSA':
    case 'DH_DSS_EXPORT':
    case 'DH_RSA_EXPORT':
      return 'dh';
    case 'ECDH_anon':
      return 'ecdh_anon';
    case 'DH_anon':
    case 'DH_anon_EXPORT':
      return 'dh_anon';
    case 'PSK':
      return 'psk';
    case 'KRB5':
    case 'KRB5_EXPORT':
      return 'krb5';
    case 'SRP_SHA':
    case 'SRP_SHA_RSA':
    case 'SRP_SHA_DSS':
      return 'srp';
    case 'ECCPWD':
      return 'eccpwd';
    default:
      return null;
  }
}

function postQuantum(h: Handshake, policy: Policy): Assessment {
  // anchor sets a standing on every post-quantum verdict; one without is not
  // taken on trust.
  if (h.standing !== 'nist') return said('medium', 'not-nist');
  if (policy === 'cnsa' && !mlkem1024(h.group)) {
    return said('medium', 'below-cnsa');
  }

  return said('safe', h.keyExchange === 'pqc' ? 'pqc' : 'hybrid');
}

/**
 * A TLS endpoint guardian probed, rated by what its last probe negotiated, on
 * a flow's tiers: a classical key exchange is high, harvest now, decrypt
 * later, and is the one thing that fails the requirement an endpoint is held
 * to (`judged` in `pki.endpoints.ts`); one that holds is medium under a
 * classical signature, which the signatures phase moves, and safe otherwise.
 * Not under a policy: the requirement is a post-quantum key exchange.
 */
export function assessEndpoint(probe: {
  groupClass: string;
  signatureClass?: string | null;
}): Assessment {
  if (probe.groupClass === 'classical')
    return said('high', 'endpoint-classical');
  if (probe.signatureClass === 'classical') {
    return said('medium', 'classical-signature');
  }
  return said('safe', probe.groupClass === 'pqc' ? 'pqc' : 'hybrid');
}

/**
 * A certificate an authority here issued, rated by its key: a classical one
 * is medium, which the signatures phase moves; an ML-DSA one is safe.
 */
export function assessCertificate(keyClass: 'pqc' | 'classical'): Assessment {
  return keyClass === 'classical'
    ? said('medium', 'classical-signature')
    : said('safe', 'pqc-signature');
}

/**
 * Protocols with one key exchange and nothing to negotiate: neither end can
 * be upgraded to post-quantum, so the protocol is replaced. WireGuard agrees
 * its keys with x25519 alone (wireguard.com/protocol).
 */
const FIXED_KEY_EXCHANGE = new Set(['wireguard']);

/**
 * Who must change, for a pair at critical or high risk: nobody, for a
 * protocol that cannot be upgraded, which is replaced; the server, when the
 * client offered post-quantum and it chose otherwise; the client, when it
 * offered nothing post-quantum; unclear otherwise. Null below those tiers.
 */
export function blockerOf(
  risk: Risk,
  lagging: string | null,
  protocol: string | null,
): Blocker | null {
  if (risk !== 'critical' && risk !== 'high') return null;
  if (protocol !== null && FIXED_KEY_EXCHANGE.has(protocol)) return 'replace';
  if (lagging === 'server') return 'server';
  if (lagging === 'client') return 'client';
  return 'unclear';
}

/**
 * Whether a group carries ML-KEM-1024, which CNSA 2.0 requires: the TLS
 * groups `MLKEM1024`, `SecP384r1MLKEM1024` and `MLKEM1024X448`, SSH's
 * `mlkem1024nistp384-sha384` and `mlkem1024-sha384`, IKE's `ml-kem-1024`.
 */
export function mlkem1024(group: string | null): boolean {
  return group !== null && /ml-?kem-?1024/i.test(group);
}

/** A TLS or DTLS version, as anchor names it (`TLS 1.2`, `SSLv3`, `DTLS 1.0`). */
interface TlsVersion {
  label: string;
  /** TLS 1.1 or older, DTLS 1.0 (TLS 1.1's), any SSL. */
  legacy: boolean;
  /** TLS 1.3 or DTLS 1.3, which choose no key exchange by cipher suite. */
  tls13: boolean;
}

const WIRE: Record<number, [string, number]> = {
  0x0300: ['SSLv3', 0],
  0x0301: ['TLS 1.0', 10],
  0x0302: ['TLS 1.1', 11],
  0x0303: ['TLS 1.2', 12],
  0x0304: ['TLS 1.3', 13],
  0xfeff: ['DTLS 1.0', 11],
  0xfefd: ['DTLS 1.2', 12],
  0xfefc: ['DTLS 1.3', 13],
};

/**
 * Reads a version as anchor writes it — bare (`1.3`, `1.2`, `1.0`, or `3` for
 * SSL 3.0 from `otelbridge/records.go`), crypto/tls's names (`TLS 1.2`,
 * `DTLS 1.0`, `SSLv3`), or `0x%04X` for an unassigned wire value. Pass
 * `protocol` (`tls` | `dtls`) so a bare DTLS version keeps its `DTLS` label.
 * Null for nothing, or nothing recognisable.
 */
export function tlsVersion(
  raw: string | null,
  protocol?: string | null,
): TlsVersion | null {
  if (!raw) return null;
  const value = raw.trim();
  const of = (label: string, level: number): TlsVersion => ({
    label,
    legacy: level <= 11,
    tls13: level >= 13,
  });

  if (/^ssl/i.test(value)) return of(value, 0);
  if (value === '3' || value === '3.0') return of('SSL 3.0', 0);

  const hex = /^0x([0-9a-f]{4})$/i.exec(value);
  if (hex) {
    const known = WIRE[Number.parseInt(hex[1], 16)];
    return known ? of(...known) : null;
  }

  const named = /^(d?tls)?\s*v?(\d+)\.(\d+)$/i.exec(value);
  if (!named) return null;
  const dtls =
    named[1] !== undefined
      ? named[1].toLowerCase() === 'dtls'
      : protocol?.toLowerCase() === 'dtls';
  const [major, minor] = [Number(named[2]), Number(named[3])];
  if (major !== 1) return null;
  // DTLS skipped 1.1: its 1.0 is TLS 1.1's, its 1.2 and 1.3 are TLS's.
  const level = dtls ? (minor === 0 ? 11 : 10 + minor) : 10 + minor;
  return of(`${dtls ? 'DTLS' : 'TLS'} ${major}.${minor}`, level);
}
