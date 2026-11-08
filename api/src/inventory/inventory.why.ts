import type { InventoryFlowRow } from '../database/schema';
import {
  mlkem1024,
  REASONS,
  tlsVersion,
  type Blocker,
  type Policy,
  type Risk,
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
  reason: string;
}

/**
 * The detail sheet's one sentence: why this risk, from the handshake's own
 * evidence, and who must change ("The client offered ML-KEM-768; the server
 * chose x25519. The server must change.").
 */
export function why(
  worst: Worst,
  blocker: Blocker | null,
  serverReady: boolean,
  policy: Policy,
): string {
  const { row, reason } = worst;
  const chosen = row.group ?? 'a classical group';

  switch (worst.risk) {
    case 'critical':
      return critical(row, reason);

    case 'none':
      return 'This traffic carries no cryptographic protocol, so there is no key exchange to assess.';

    case 'high': {
      const offered = offeredPostQuantum(row.evidence);
      if (blocker === 'server') {
        return (
          `The client offered ${offered ?? 'post-quantum'}; the server chose ` +
          `${chosen}. The server must change.`
        );
      }
      if (blocker === 'client') {
        return (
          `The client offered nothing post-quantum, so the server chose ${chosen}. ` +
          (serverReady
            ? 'The server already agrees post-quantum with others: upgrade the ' +
              'client and it becomes quantum-safe.'
            : 'The client must change.')
        );
      }
      return row.clientOfferedPq
        ? `The client listed ${offered ?? 'post-quantum groups'} without sending ` +
            `a key share for it, and the server chose ${chosen}: it may only ` +
            'have saved a round trip, so the side that must change cannot be determined.'
        : `Only the server's choice, ${chosen}, was seen, so the side that must ` +
            'change cannot be determined.';
    }

    case 'medium':
      return reason === REASONS.belowCnsa
        ? `${chosen} is NIST-standard, but CNSA 2.0 requires ML-KEM-1024.`
        : row.standing === 'obsolete'
          ? `${chosen} is a pre-standard Kyber draft, not ML-KEM (FIPS 203).`
          : `${chosen} is post-quantum but not NIST-standard (FIPS 203).`;

    case 'safe':
      return (
        `The keys were agreed with ${chosen}` +
        (mlkem(chosen) ? ` (${mlkem(chosen)}, FIPS 203)` : '') +
        (policy === 'cnsa' && mlkem1024(row.group)
          ? ', which meets CNSA 2.0.'
          : '.')
      );

    default:
      return row.keyExchange === 'resumed'
        ? 'Every flow resumed an earlier session, so no key exchange was seen.'
        : 'The handshake was not seen whole, so its key exchange is not known.';
  }
}

function critical(row: Worst['row'], reason: string): string {
  switch (reason) {
    case REASONS.nullCipher:
      return 'The connection negotiated a NULL cipher suite, so its traffic is not encrypted.';
    case REASONS.rsa:
      return (
        "The keys travelled under the server's RSA key, so recorded traffic " +
        'opens to anyone who ever obtains that key: no quantum computer needed.'
      );
    case REASONS.noForwardSecrecy:
      return (
        `${row.cipher ?? 'The cipher suite'} agrees no ephemeral key, so recorded ` +
        "traffic opens to anyone who ever obtains the server's key."
      );
    case REASONS.sshSha1:
      return `${row.group ?? 'The SSH key exchange'} relies on SHA-1, which RFC 9142 retires.`;
    default:
      return `${tlsVersion(row.tlsVersion)?.label ?? reason} is broken today, quantum computer or not.`;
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
