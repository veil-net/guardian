import { isIP } from 'node:net';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

import { trim, trimLower } from '../common/dto';
import type {
  AuthorityTier,
  CertProfile,
  ProbeOutcome,
  ProbeReport,
} from '../database/schema';

/** The key algorithms `conflux cert` makes (docs/cert.md, Algorithms). */
export const ALGORITHMS = [
  'ml-dsa-44',
  'ml-dsa-65',
  'ml-dsa-87',
  'ecdsa-p256',
  'ecdsa-p384',
  'ecdsa-p521',
  'rsa-2048',
  'rsa-3072',
  'rsa-4096',
  'ed25519',
] as const;
export type Algorithm = (typeof ALGORITHMS)[number];

export const PROFILES: CertProfile[] = ['server', 'client', 'server+client'];

/**
 * The reasons a certificate here is revoked for. RFC 5280's, less
 * `certificateHold` (conflux's revocation is final) and the two that name a
 * CA's or an attribute authority's compromise, which no end-entity revocation
 * here could mean.
 */
export const REVOCATION_REASONS = [
  'superseded',
  'keyCompromise',
  'affiliationChanged',
  'cessationOfOperation',
  'unspecified',
] as const;
export type RevocationReason = (typeof REVOCATION_REASONS)[number];

const DNS_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const DNS_HOST = new RegExp(`^(?:${DNS_LABEL}\\.)*${DNS_LABEL}$`);
const DNS_NAME = new RegExp(`^(?:\\*\\.)?(?:${DNS_LABEL}\\.)*${DNS_LABEL}$`);
const ALL_NUMERIC_DOTS = /^[0-9.]+$/;

/**
 * Validates a DNS name or an IPv4/IPv6 literal using `node:net`'s `isIP`
 * (rejecting zone IDs `%`, ports like `1.2.3.4:443`, and malformed IPs like
 * `:::` or `999.999.999.999`).
 */
export function isValidPkiHostOrName(
  value: unknown,
  allowWildcard: boolean,
): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) {
    return false;
  }
  if (value.includes('%')) return false;
  if (value.includes(':') || ALL_NUMERIC_DOTS.test(value)) {
    return isIP(value) !== 0;
  }
  if (
    allowWildcard &&
    value.startsWith('*.') &&
    ALL_NUMERIC_DOTS.test(value.slice(2))
  ) {
    return false;
  }
  return allowWildcard ? DNS_NAME.test(value) : DNS_HOST.test(value);
}

@ValidatorConstraint({ name: 'validPkiName', async: false })
class ValidPkiName implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidPkiHostOrName(value, true);
  }
}

@ValidatorConstraint({ name: 'validPkiHost', async: false })
class ValidPkiHost implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidPkiHostOrName(value, false);
  }
}

/** A common name: printable, no control characters, at most X.509's 64. */
const COMMON_NAME = /^[^\p{Cc}\p{Cf}]{1,64}$/u;

export class CreateAuthorityDto {
  /** Its name: the root becomes `NAME Root CA`, the issuing CA `NAME Issuing CA`. */
  @trim()
  @IsString()
  @Length(1, 48)
  @Matches(/^[^\p{Cc}\p{Cf}/\\]+$/u, {
    message: 'name must not contain control characters, slashes or backslashes',
  })
  name!: string;

  @IsOptional()
  @trim()
  @IsString()
  @Length(1, 64)
  @Matches(/^[^\p{Cc}\p{Cf}/\\]+$/u, {
    message:
      'organization must not contain control characters, slashes or backslashes',
  })
  organization?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(120)
  purpose?: string;

  /** A root and an issuing CA beneath it (true), or a root that issues. */
  @IsBoolean()
  intermediate!: boolean;

  @IsOptional()
  @IsIn(ALGORITHMS)
  rootAlgorithm?: Algorithm;

  @IsOptional()
  @IsIn(ALGORITHMS)
  issuingAlgorithm?: Algorithm;

  @IsInt()
  @Min(1)
  @Max(825)
  leafDays!: number;

  @IsInt()
  @Min(1)
  @Max(31)
  crlDays!: number;
}

export class UpdateAuthorityDto {
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @trim()
  @IsString()
  @MaxLength(120)
  purpose?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(825)
  leafDays?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  crlDays?: number;
}

export class InspectRequestDto {
  /** A PKCS#10 request, PEM. */
  @IsString()
  @MinLength(64)
  @MaxLength(65_536)
  request!: string;
}

export class IssueDto {
  @IsUUID('4')
  authorityId!: string;

  /** A request (PEM) whose key stays where it was made. One of this or `algorithm`. */
  @ValidateIf((o: IssueDto) => o.algorithm === undefined)
  @IsString()
  @MinLength(64)
  @MaxLength(65_536)
  request?: string;

  /** Or a key made here, handed over once in a PKCS#12 file. */
  @ValidateIf((o: IssueDto) => o.request === undefined)
  @IsIn(ALGORITHMS)
  algorithm?: Algorithm;

  /** The PKCS#12 file's passphrase, with `algorithm`. Never stored. */
  @ValidateIf((o: IssueDto) => o.algorithm !== undefined)
  @IsString()
  @Length(8, 256)
  passphrase?: string;

  /** The subject's CN. Required with `algorithm`; with a request, replaces its. */
  @ValidateIf(
    (o: IssueDto) => o.algorithm !== undefined || o.commonName !== undefined,
  )
  @trim()
  @IsString()
  @Matches(COMMON_NAME, {
    message: 'commonName must be 1 to 64 printable characters',
  })
  commonName?: string;

  /**
   * Its alternative names; with a request, non-empty names that differ from the
   * CSR replace ALL CSR SANs (including email and URI SANs). Passing
   * `names: []` throws `400 Bad Request` if the CSR carries DNS/IP SANs and
   * otherwise emits no `--san` flags (preserving any email/URI SANs; `conflux`
   * `sansFromCN` fills from CN when all SANs are empty on `server` /
   * `server+client` CSRs, and regardless of profile in `conflux cert req` for
   * generated keys — in both paths only when all SANs are empty and CN is an IP
   * address or contains `.`).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ArrayUnique()
  @IsString({ each: true })
  @Validate(ValidPkiName, {
    each: true,
    message: 'each name must be a DNS name or an IP address',
  })
  names?: string[];

  @IsIn(PROFILES)
  profile!: CertProfile;

  /** How long it is valid for; the authority's default when absent. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(825)
  days?: number;
}

export class RenewDto {
  /** For a certificate whose key was made here: the new file's passphrase. */
  @IsOptional()
  @IsString()
  @Length(8, 256)
  passphrase?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(825)
  days?: number;
}

export class RevokeDto {
  @IsIn(REVOCATION_REASONS)
  reason!: RevocationReason;
}

export class WatchEndpointDto {
  @trimLower()
  @IsString()
  @Length(1, 253)
  @Validate(ValidPkiHost, {
    message: 'host must be a DNS name or an IP address, not a URL',
  })
  host!: string;

  @IsInt()
  @Min(1)
  @Max(65_535)
  port!: number;

  /** The name to send and check, where it is not the host. */
  @IsOptional()
  @trimLower()
  @IsString()
  @Length(1, 253)
  @Validate(ValidPkiHost, {
    message: 'serverName must be a DNS name or an IP address',
  })
  serverName?: string;
}

export const DOWNLOADS = ['pem', 'chain', 'der', 'ca'] as const;
export type Download = (typeof DOWNLOADS)[number];

export const AUTHORITY_FILES = ['chain', 'root', 'crl', 'root-crl'] as const;
export type AuthorityFile = (typeof AUTHORITY_FILES)[number];

// --- answers ---------------------------------------------------------------

/** A certificate's state, as the console filters on it. */
export type CertStatus = 'valid' | 'expiring' | 'expired' | 'revoked';

/** Whether this guardian can make certificates, and the conflux that does. */
export interface ToolkitView {
  available: boolean;
  reason: string | null;
  conflux: string | null;
}

export interface AuthorityView {
  id: string;
  name: string;
  slug: string;
  organization: string | null;
  purpose: string | null;
  intermediate: boolean;
  /** The CA that signs what this authority issues: `NAME Issuing CA`, or the root. */
  issuer: string;
  tiers: AuthorityTier[];
  /** Whether every tier is ML-DSA, so what it issues for an ML-DSA key is pqc throughout. */
  pqcThroughout: boolean;
  leafDays: number;
  crlDays: number;
  crl: {
    number: number;
    publishedAt: string;
    nextUpdate: string;
    revoked: number;
    url: string;
    rootUrl: string | null;
  };
  counts: { issued: number; valid: number; revoked: number; expired: number };
  createdAt: string;
  createdBy: string;
}

export interface EndpointRef {
  id: string;
  host: string;
  port: number;
  serverName: string | null;
}

export interface CertificateView {
  serial: string;
  authorityId: string;
  /** The CA that signed it. */
  issuer: string;
  commonName: string;
  subject: string;
  names: string[];
  profile: CertProfile;
  keyAlgorithm: string;
  keyClass: 'pqc' | 'classical';
  signature: string;
  authentication: 'pqc' | 'classical';
  notBefore: string;
  notAfter: string;
  status: CertStatus;
  revokedAt: string | null;
  revocationReason: string | null;
  keyOrigin: 'request' | 'generated';
  issuedAt: string;
  issuedBy: string;
  replaces: string | null;
  replacedBy: string | null;
  servedOn: EndpointRef[];
  /**
   * Whose it is to renew or revoke, as either signs with its authority's
   * key: an admin's (or a service account of every realm's) any; anyone
   * else's only one they issued from an authority they made. Authorship
   * alone: the routes still need pki-certificates:write (renew) and
   * pki-authorities:write (revoke), which no auditor holds.
   */
  mayChange: boolean;
}

export interface PkiEventView {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  outcome: 'done' | 'failed';
  authorityId: string | null;
  serial: string | null;
  details: Record<string, unknown>;
  message: string | null;
  /** As the API saw it. */
  sourceAddr: string | null;
}

export interface CertificateDetail extends CertificateView {
  sha256: string;
  spkiSha256: string;
  keyUsage: string[];
  extKeyUsage: string[];
  crlUrls: string[];
  sourceAddr: string | null;
  /** The chain checked now, against the authority's current lists. */
  verification: {
    at: string;
    valid: boolean;
    problem: string | null;
    name: string | null;
    purpose: string;
    authentication: 'pqc' | 'classical' | null;
    chain: {
      subject: string;
      serial: string;
      algorithm: string;
      signature: string;
      notAfter: string;
      root: boolean;
    }[];
    revocation: { subject: string; status: string; crlNumber: string | null }[];
  } | null;
  endpoints: EndpointView[];
  events: PkiEventView[];
}

/** What issuing answers: the certificate, and a key made here, once. */
export interface IssuedView {
  certificate: CertificateView;
  /** A PKCS#12 file of the key made here, its certificate and chain, base64. Never kept. */
  pkcs12: string | null;
  /** The endpoint guardian began probing for it, if any. */
  watching: EndpointRef | null;
}

export interface RequestView {
  subject: string;
  commonName: string;
  key: { algorithm: string; class: 'pqc' | 'classical' };
  names: string[];
  verifies: boolean;
  problem: string | null;
}

export interface EndpointView extends EndpointRef {
  origin: 'operator' | 'issued';
  addedAt: string;
  addedBy: string;
  probedAt: string | null;
  outcome: ProbeOutcome | null;
  report: ProbeReport | null;
  served: { serial: string; commonName: string } | null;
}
