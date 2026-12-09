import type { InventoryFlowRow } from '../database/schema';
import {
  appProtocolName,
  appProtocolOf,
  OWN_ENCRYPTION,
} from './app-protocols';
import {
  mlkem1024,
  tlsVersion,
  type Blocker,
  type Policy,
  type Risk,
  type RiskCode,
} from './inventory.risk';

/** The row a pair's risk is read from, and that risk. */
export interface Worst {
  row: Pick<
    InventoryFlowRow,
    | 'keyExchange'
    | 'group'
    | 'standing'
    | 'lagging'
    | 'protocol'
    | 'tlsVersion'
    | 'cipher'
    | 'clientOfferedPq'
    | 'evidence'
  >;
  risk: Risk;
  code: RiskCode;
  reason: string;
}

/**
 * The detail sheet's one sentence: why this risk, from the handshake's own
 * evidence, and who must change ("The client offered ML-KEM-768, but the
 * server chose x25519, which is quantum-vulnerable. The server must
 * change."), or that the protocol cannot be upgraded and is replaced. Where
 * no group was recorded, the sentence names none.
 */
export function why(
  worst: Worst,
  blocker: Blocker | null,
  serverReady: boolean,
  policy: Policy,
): string {
  const { row, code } = worst;

  switch (worst.risk) {
    case 'critical':
      return critical(row, code, worst.reason);

    case 'none':
      return 'This traffic carries no cryptographic protocol, so there is no key exchange to assess.';

    case 'high': {
      if (blocker === 'replace') return replace(row);
      const offered = offeredPostQuantum(row.evidence);
      const chosen = row.group ?? 'a quantum-vulnerable group';
      // What the server chose, said to be quantum-vulnerable once.
      const vulnerable = row.group
        ? `${chosen}, which is quantum-vulnerable`
        : chosen;
      if (blocker === 'server') {
        return (
          `The client offered ${offered ?? 'a post-quantum group'}, but the ` +
          `server chose ${vulnerable}. The server must change.`
        );
      }
      if (blocker === 'client') {
        return (
          `The client offered no post-quantum group, so the server chose ${vulnerable}. ` +
          (serverReady
            ? 'The client must change; the server already negotiates ' +
              'post-quantum key exchange with other clients.'
            : 'The client must change.')
        );
      }
      return row.clientOfferedPq
        ? `The client listed ${offered ?? 'post-quantum groups'} without sending ` +
            `a key share for it, and the server chose ${chosen}. The server may ` +
            'have avoided an extra round trip, so it cannot be determined ' +
            'which side must change.'
        : `Only the server's choice, ${chosen}, was observed, so it cannot be ` +
            'determined which side must change.';
    }

    case 'medium': {
      const group = row.group ?? 'The group';
      return code === 'below-cnsa'
        ? `${group} uses ${(row.group && mlkem(row.group)) ?? 'ML-KEM'} (FIPS 203), ` +
            'a NIST standard, but CNSA 2.0 requires ML-KEM-1024.'
        : row.standing === 'obsolete'
          ? `${group} is a pre-standard Kyber draft, not ML-KEM (FIPS 203).`
          : `${group} is post-quantum but not a NIST standard (FIPS 203).`;
    }

    case 'safe': {
      const ml = row.group && mlkem(row.group);
      return (
        `The key exchange used ${row.group ?? 'a post-quantum group'}` +
        (ml ? ` (${ml}, FIPS 203)` : '') +
        (policy === 'cnsa' && mlkem1024(row.group)
          ? ', which meets CNSA 2.0.'
          : '.')
      );
    }

    default:
      if (code === 'unreadable') {
        // The sentence's last is the change the console's sheet shows on its
        // own line (`service-sheet.tsx`, UNREADABLE_CHANGE), which the sheet strips
        // from this sentence.
        const app = appProtocolOf(row.evidence) ?? '';
        return (
          `${appProtocolName(app)} ${OWN_ENCRYPTION[app] === 'does' ? 'encrypts' : 'may encrypt'} ` +
          'with its own protocol, which the observer cannot read, so its key ' +
          "exchange cannot be assessed. Check the server's encryption settings " +
          'by hand.'
        );
      }
      return row.keyExchange === 'resumed'
        ? 'Every flow resumed an earlier session, so no key exchange was observed.'
        : 'The full handshake was not observed, so the key exchange is unknown.';
  }
}

/**
 * A protocol whose one key exchange cannot be negotiated away: WireGuard
 * (`blockerOf`). The tunnel is replaced, by VeilNet's. The last sentence is
 * the change the console's sheet shows on its own line (`changeWords` in
 * `app/components/console/discover/plan.ts`), which the sheet strips from
 * this sentence.
 */
function replace(row: Worst['row']): string {
  return (
    `WireGuard derives its keys from ${row.group ?? 'x25519'} alone and cannot ` +
    'negotiate anything else, so neither end can be upgraded to post-quantum. Move ' +
    'this tunnel to VeilNet.'
  );
}

function critical(row: Worst['row'], code: RiskCode, reason: string): string {
  switch (code) {
    case 'null-cipher':
      return 'The connection negotiated a NULL cipher suite, so its traffic is not encrypted.';
    case 'rsa-key-transport':
      return (
        "The session keys were encrypted with the server's RSA key, so anyone " +
        'who obtains that key can decrypt recorded traffic without a quantum ' +
        'computer.'
      );
    case 'no-forward-secrecy':
      return (
        `${row.cipher ?? 'The cipher suite'} uses no ephemeral key, so anyone ` +
        "who obtains the server's key can decrypt recorded traffic."
      );
    case 'anonymous':
      return (
        'The key exchange is unauthenticated, so an attacker on the network ' +
        'path can intercept the connection.'
      );
    case 'ssh-sha1':
      return `${row.group ?? 'The SSH key exchange'} relies on SHA-1, which RFC 9142 deprecates.`;
    default:
      return `${tlsVersion(row.tlsVersion, row.protocol)?.label ?? reason} is deprecated and has known weaknesses that need no quantum computer to exploit.`;
  }
}

/** What the client offered that is post-quantum, by name: a key share first. */
function offeredPostQuantum(evidence: Worst['row']['evidence']): string | null {
  for (const key of [
    'tls.key_share_groups',
    'tls.supported_groups',
    'ssh.client_kex',
  ]) {
    const list = evidence[key];
    if (!Array.isArray(list)) continue;
    const pq = list.find((g) => /ml-?kem|kyber|sntrup/i.test(g));
    if (pq) return mlkem(pq) ?? pq;
  }
  return null;
}

/** "ML-KEM-768" for any group built on it, by any registry's spelling. */
function mlkem(group: string): string | null {
  const m = /ml-?kem-?(512|768|1024)/i.exec(group);
  return m ? `ML-KEM-${m[1]}` : null;
}
