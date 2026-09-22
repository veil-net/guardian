/**
 * What a guardian is given to stand its realm up: one base64 artifact, fed in
 * once at deploy time.
 *
 * **This is anchor's realm manifest**, and most of the field names below are
 * anchor's rather than ours — `genesis`, `parent`, `pub`, `key`, `chain`,
 * `notAfter`, `bootstrap`, `release`, `issuedAt`. The two the issuing service
 * supplies and anchor's own commands never write are the renewal pair.
 *
 * **One artifact, three things in it**: a realm root, the delegation proving
 * that root was blessed, and where to come back to renew it. Nothing else — no
 * broker configuration, no CA bundle, no per-service credential set. A guardian
 * that holds this can stand its realm up and needs nothing further handed to
 * it.
 *
 * The private half of the root is handed over, and that is the whole product:
 * with it this deployment admits its own anchors and delegates its own
 * sub-realms, at whatever lifetime it chooses, without asking anybody. Which is
 * also why a lapsed delegation separates this tree rather than stopping it.
 */

/**
 * The version, compared for **equality and refused on mismatch** rather than
 * negotiated.
 *
 * A field change is a new number and a coordinated release. The names travel to
 * a stack built in another repository, so a stack holding an older number does
 * not get a migration — it gets a refusal, and is rebuilt against a version that
 * knows the new names. `anchor/cmd/anchorctl/manifest.go` is the other side of
 * that contract and compares it the same way.
 */
export const CREDENTIAL_FORMAT_VERSION = 1;

/**
 * Which of the two manifests this is, also compared for equality.
 *
 * **`realm`**: it carries this realm's own root seed and the delegation that
 * admitted it, so it is what a deployment mints *from*. The other kind is
 * `anchor`, which starts a single machine — and that is exactly the artifact
 * this guardian goes on to issue, so the two travel through the same operator's
 * hands and are indistinguishable at a glance, both being base64 of JSON holding
 * a private key.
 *
 * anchor used to tell them apart by version alone, each loader comparing against
 * its own constant. That stops working the moment both say 1, and a version was
 * the wrong field for it anyway: a version says *when* a shape changed, and
 * reading identity out of it means two shapes can never share a number even when
 * they change together.
 */
export const CREDENTIAL_KIND = 'realm';

/** The release shelf: where to fetch the binaries, and how to know they are right. */
export interface CredentialRelease {
  manifestUrl: string;
  /**
   * The genesis realm id compiled into every `anchord` we are shipped.
   *
   * A stack finding it different from the realm its own delegation descends from
   * has been handed binaries for another tree and should refuse before starting
   * anything. A public identifier, so carrying it here leaks nothing.
   */
  pin: string | null;
  binaries: { name: string; bytes: number; sha256: string }[];
}

export interface GuardianCredential {
  formatVersion: number;
  kind: string;

  guardianId: string;
  guardianName: string;
  tier: string;

  /** This realm, named by its own root key. */
  realmId: string;

  /** Hex. The genesis root every anchor in the tree pins. */
  genesis: string;

  /** The realm this one was delegated from. Its anchors bootstrap and relay for ours. */
  parent: string;

  /** Hex ML-DSA public key. Safe to share. */
  pub: string;

  /**
   * The private half, hex.
   *
   * Sealed the moment it is read and never in a response body again. The cost,
   * stated plainly: whoever issued this has held it at least once, and once it
   * is handed over it cannot be taken back. Revocation is the delegation
   * expiring, never the key.
   */
  key: string;

  /** The chain proving this realm was delegated, base64. */
  chain: string | null;

  /** When **this** delegation lapses — the window renewing moves. */
  notAfter: string | null;

  /**
   * When the chain **above** this realm first lapses, if sooner. Null when
   * nothing above lapses first.
   *
   * A different date and a different remedy, which is why it is a second field.
   * Renewing does not move it: only the issuer can renew the link above ours.
   * Past it this realm is cut off from theirs and **keeps running within
   * itself** — so it is a reachability date, not an outage, and nothing here
   * acts on it.
   */
  severedAt: string | null;

  bootstrap: string[];

  /** Where this stack comes back for a fresh delegation, unattended. */
  renewalUrl: string;

  /** Presented as `Authorization: Bearer <renewalToken>`. */
  renewalToken: string;

  release: CredentialRelease;

  issuedAt: string;
}

/**
 * Parses and refuses.
 *
 * Accepts base64 of the JSON, or the JSON itself — an operator who base64-decoded
 * it to look inside and then saved that is a routine thing to do, and refusing it
 * teaches nothing.
 *
 * Every missing field is collected and reported **at once**. One per run turns
 * provisioning into a guessing game, and the fields are all present or all absent
 * in practice: what is being read is either the right document or the wrong one.
 */
export function parseGuardianCredential(
  raw: string,
  source: string,
): GuardianCredential {
  const text = decode(raw.trim(), source);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${source} is not a JSON document`);
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`${source} is not a JSON object`);
  }

  const doc = parsed as Record<string, unknown>;

  // Version and kind first, and before any field check, so that a document from
  // another shape is refused as such rather than as thirty missing fields.
  if (doc.formatVersion !== CREDENTIAL_FORMAT_VERSION) {
    throw new Error(
      `${source} is format version ${String(doc.formatVersion)} and this ` +
        `guardian understands ${CREDENTIAL_FORMAT_VERSION}. The two sides are ` +
        `changed together; download the credential again against a build that ` +
        `knows this version, or upgrade this one.`,
    );
  }

  if (doc.kind !== CREDENTIAL_KIND) {
    throw new Error(
      `${source} is a ${JSON.stringify(doc.kind)} manifest and this guardian ` +
        `needs a ${JSON.stringify(CREDENTIAL_KIND)} one. An "anchor" manifest ` +
        `starts a single machine; a "realm" manifest is what mints them. Both ` +
        `are base64 of JSON holding a private key, so they look identical — ` +
        `check which file was downloaded.`,
    );
  }

  const missing: string[] = [];

  const str = (key: keyof GuardianCredential): string => {
    const value = doc[key];
    if (typeof value !== 'string' || value === '') {
      missing.push(String(key));

      return '';
    }

    return value;
  };

  const nullable = (key: keyof GuardianCredential): string | null => {
    const value = doc[key];

    return typeof value === 'string' && value !== '' ? value : null;
  };

  const credential: GuardianCredential = {
    formatVersion: CREDENTIAL_FORMAT_VERSION,
    kind: CREDENTIAL_KIND,
    guardianId: str('guardianId'),
    guardianName: str('guardianName'),
    tier: str('tier'),
    realmId: str('realmId'),
    genesis: str('genesis'),
    parent: str('parent'),
    pub: str('pub'),
    key: str('key'),
    chain: nullable('chain'),
    notAfter: nullable('notAfter'),
    severedAt: nullable('severedAt'),
    bootstrap: Array.isArray(doc.bootstrap)
      ? doc.bootstrap.filter((v): v is string => typeof v === 'string')
      : [],
    renewalUrl: str('renewalUrl'),
    renewalToken: str('renewalToken'),
    release: release(doc.release),
    issuedAt: str('issuedAt'),
  };

  if (missing.length > 0) {
    throw new Error(
      `${source} is missing: ${missing.join(', ')}. That is usually a truncated ` +
        `download or the wrong file entirely.`,
    );
  }

  /**
   * A delegation is required, and a guardian without one is refused rather than
   * ingested as a realm that cannot reach anything.
   *
   * The unpaid tier is issued with a window that has **already closed** — a
   * chain every verifier refuses — rather than with no chain at all, precisely
   * so a stack can be deployed and see it verify its own tree before money
   * moves. So a null here is not "not yet paid for"; it is a document that
   * cannot be used for anything, and ingesting it would leave this guardian
   * unable to explain why nothing works.
   */
  if (!credential.chain || !credential.notAfter) {
    throw new Error(
      `${source} carries no delegation chain. Without one this guardian cannot ` +
        `verify where its realm sits and cannot issue anything. Download the ` +
        `credential again.`,
    );
  }

  return credential;
}

function decode(raw: string, source: string): string {
  if (raw.startsWith('{')) return raw;

  const compact = raw.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    throw new Error(`${source} is neither base64 nor JSON`);
  }

  return Buffer.from(compact, 'base64').toString('utf8');
}

function release(value: unknown): CredentialRelease {
  const doc = (
    typeof value === 'object' && value !== null ? value : {}
  ) as Record<string, unknown>;

  return {
    manifestUrl: typeof doc.manifestUrl === 'string' ? doc.manifestUrl : '',
    pin: typeof doc.pin === 'string' ? doc.pin : null,
    binaries: Array.isArray(doc.binaries)
      ? (doc.binaries as CredentialRelease['binaries'])
      : [],
  };
}
