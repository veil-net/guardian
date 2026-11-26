/**
 * What a guardian is given to stand its realm up: one base64 artifact, fed in
 * once at deploy time.
 *
 * **This is anchor's realm manifest** (`anchor/cmd/anchorctl/manifest.go`,
 * `realmManifest`): `genesis`, `parent`, `pub`, `key`, `chain`, `notAfter`,
 * `severedAt`, `bootstrap`, `release` and `issuedAt` are anchor's, as
 * `mint-realm` writes them. anchor's own loader needs only `genesis`, `pub`,
 * `key` and `chain`; guardian also requires `parent`, `notAfter` and
 * `issuedAt`, which it records and schedules by. What traveller adds when it
 * issues one — `guardianId`, `guardianName`, `tier`, `realmId` and the renewal
 * pair — is optional here, because a credential handed over directly for an
 * offline deployment is anchor's manifest alone. The renewal pair is both or
 * neither.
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

/**
 * The release shelf: where to fetch the binaries, and how to know they are right.
 *
 * Traveller's block describes anchor's release, which traveller stages and
 * serves, and also names its `channel`, `tag` and `commit`, and each binary's
 * `program`, `os` and `arch`. Guardian keeps none of them: it runs the conflux
 * release its own channel names, and stores this block only for the operator to
 * read (the guardian row's `release`). `release()` keeps the fields below, each
 * as the type it is read as, and drops the rest, a binary with a field of
 * another type among them, so a field traveller adds later breaks nothing.
 */
export interface CredentialRelease {
  manifestUrl: string;
  /**
   * The genesis realm id compiled into every `anchord` we are shipped.
   *
   * A stack finding it different from the realm its own delegation descends from
   * has been handed binaries for another tree. A public identifier, so carrying
   * it here leaks nothing.
   */
  pin: string | null;
  binaries: { name: string; bytes: number; sha256: string }[];
}

/** Where this stack renews its delegation, unattended. Absent offline. */
export interface CredentialRenewal {
  /** `https://…/guardians/<id>/delegation`, as traveller issues it. */
  url: string;

  /** Presented as `Authorization: Bearer <token>`. */
  token: string;
}

export interface GuardianCredential {
  formatVersion: number;
  kind: string;

  /** Traveller's name for this guardian, when traveller issued it. */
  guardianId: string | null;
  guardianName: string | null;
  tier: string | null;

  /**
   * This realm, named by its own root key, when the issuer says so. Checked
   * against the verified chain, which is what names it when this is absent.
   */
  realmId: string | null;

  /** Hex. The genesis root every anchor in the tree pins. */
  genesis: string;

  /** The realm this one was delegated from. */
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
  chain: string;

  /** When **this** delegation lapses — the window renewing moves. */
  notAfter: string;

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

  /** The issuer's bootstrap addresses, listed after this guardian's own. */
  bootstrap: string[];

  /** Null for a credential issued for a deployment with no egress. */
  renewal: CredentialRenewal | null;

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
 *
 * **An expired credential parses.** Expiry cuts this realm from the tree above
 * and stops nothing beneath it, so it is ingested with a warning
 * (`GuardianService`), never refused for that alone.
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
  // another shape is refused as such rather than as a list of missing fields.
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
        `starts a single node; a "realm" manifest issues node credentials. Both ` +
        `are base64-encoded JSON holding a private key, so they look identical; ` +
        `check which file was downloaded.`,
    );
  }

  const missing: string[] = [];
  const invalid: string[] = [];

  const required = (key: string): string => {
    const value = doc[key];
    if (typeof value !== 'string' || value === '') {
      missing.push(key);

      return '';
    }

    return value;
  };

  const optional = (key: string): string | null => {
    const value = doc[key];

    return typeof value === 'string' && value !== '' ? value : null;
  };

  const timestamp = (key: string, value: string | null): void => {
    if (value !== null && Number.isNaN(Date.parse(value))) {
      invalid.push(`${key} is not a timestamp`);
    }
  };

  const credential: GuardianCredential = {
    formatVersion: CREDENTIAL_FORMAT_VERSION,
    kind: CREDENTIAL_KIND,
    guardianId: optional('guardianId'),
    guardianName: optional('guardianName'),
    tier: optional('tier'),
    realmId: optional('realmId'),
    genesis: required('genesis'),
    parent: required('parent'),
    pub: required('pub'),
    key: required('key'),
    chain: required('chain'),
    notAfter: required('notAfter'),
    severedAt: optional('severedAt'),
    bootstrap: Array.isArray(doc.bootstrap)
      ? doc.bootstrap.filter((v): v is string => typeof v === 'string')
      : [],
    renewal: null,
    release: release(doc.release),
    issuedAt: required('issuedAt'),
  };

  if (missing.length > 0) {
    throw new Error(
      `${source} is missing: ${missing.join(', ')}. That is usually a truncated ` +
        `download or the wrong file entirely.`,
    );
  }

  for (const key of ['genesis', 'pub', 'key'] as const) {
    if (!/^(?:[0-9a-f]{2})+$/i.test(credential[key])) {
      invalid.push(`${key} is not hex`);
    }
  }
  timestamp('notAfter', credential.notAfter);
  timestamp('severedAt', credential.severedAt);
  timestamp('issuedAt', credential.issuedAt);
  if (credential.tier !== null && !TIERS.includes(credential.tier)) {
    invalid.push(`tier is ${credential.tier}, not one of ${TIERS.join(', ')}`);
  }

  /**
   * The renewal pair: both, or neither.
   *
   * Neither is a credential for a deployment with no egress, and this guardian
   * reports renewal as offline. One without the other is a document cut short,
   * and guessing which half was meant would either call out to the internet from
   * a deployment that was promised it would not, or never renew one that could.
   *
   * HTTPS only: the bearer is the one credential this deployment presents to
   * anybody, and it does not travel in the clear.
   */
  const url = optional('renewalUrl');
  const token = optional('renewalToken');
  if (url && token) {
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(url);
    } catch {
      invalid.push('renewalUrl is not a URL');
    }
    if (parsedUrl && parsedUrl.protocol !== 'https:') {
      invalid.push(
        `renewalUrl is ${parsedUrl.protocol}// and must be https://`,
      );
    }
    credential.renewal = { url, token };
  } else if (url || token) {
    invalid.push(
      `it carries ${url ? 'renewalUrl' : 'renewalToken'} without ` +
        `${url ? 'renewalToken' : 'renewalUrl'}; the renewal pair is both or neither`,
    );
  }

  if (invalid.length > 0) {
    throw new Error(`${source} is not usable: ${invalid.join('; ')}.`);
  }

  return credential;
}

/** The tiers traveller issues. Display only: the signed `pathLen` is what binds. */
const TIERS = ['tier0', 'tier1', 'tier2', 'tier3'];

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
  const binaries: CredentialRelease['binaries'] = [];
  for (const entry of Array.isArray(doc.binaries) ? doc.binaries : []) {
    const binary = (entry ?? {}) as Record<string, unknown>;
    if (
      typeof binary.name === 'string' &&
      typeof binary.bytes === 'number' &&
      Number.isSafeInteger(binary.bytes) &&
      binary.bytes >= 0 &&
      typeof binary.sha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(binary.sha256)
    ) {
      binaries.push({
        name: binary.name,
        bytes: binary.bytes,
        sha256: binary.sha256,
      });
    }
  }

  return {
    manifestUrl: typeof doc.manifestUrl === 'string' ? doc.manifestUrl : '',
    pin: typeof doc.pin === 'string' ? doc.pin : null,
    binaries,
  };
}
