import { readFileSync } from 'node:fs';
import { registerAs } from '@nestjs/config';

import { toSealKey, type SealKey } from '../crypto/seal';

/**
 * Everything this deployment needs that is not the database or the identity
 * provider.
 *
 * Read once at boot and thrown on rather than defaulted, so a half-configured
 * deployment fails immediately instead of serving traffic and refusing at the
 * first thing an operator tries.
 */
export interface GuardianConfig {
  /**
   * The realm credential, as it was written to disk, or null.
   *
   * **Null is a supported state.** A guardian with no credential boots,
   * authenticates against Keycloak, serves its UI, and refuses every route that
   * would mint or renew something with a reason. An operator stands the stack
   * up, sees it healthy, and then feeds it a credential — which is a better
   * order than a stack that will not start until it has one.
   */
  credential: string | null;

  /**
   * The key the few secrets this deployment holds at rest are sealed with.
   *
   * Null is *not* a supported state for anything that mints. See
   * `crypto/seal.service.ts` for the refusal.
   */
  sealKey: SealKey | null;

  /**
   * This API's base URL, as a node reaches it: `GUARDIAN_API_URL`.
   *
   * **Required, and not derived from a request.** It is written into the
   * `renewalUrl` of every manifest issued, which is a value the node will hold
   * for the life of its credential and check against its own configuration —
   * so it has to be the address the operator published, not whichever Host
   * header the commissioning request happened to carry.
   *
   * Not the console's address (`GUARDIAN_APP_URL`): nodes renew against the
   * API's own published port, and the console is a different listener.
   */
  apiUrl: string;

  /**
   * Where nodes send telemetry: `host:port` of the OTLP/gRPC collector.
   *
   * Empty turns export off in every manifest issued, which is the default. A URL
   * here is a mistake worth catching early — anchor takes a host and a port, and
   * the scheme is decided by `insecure`.
   */
  otlpEndpoint: string;

  /** Whether the collector is reached without TLS. For a local test deployment. */
  otlpInsecure: boolean;

  /**
   * Where the metrics store is, as this API reaches it.
   *
   * Empty is a supported deployment — one with no collector — and the telemetry
   * routes then say so rather than returning an empty fleet, because "nothing
   * is configured" and "nothing is reporting" are different answers and only
   * one of them is a problem.
   */
  prometheusUrl: string;

  /**
   * Where the collector's per-node credential file is written.
   *
   * Empty turns the whole mechanism off, which is what a deployment with no
   * collector wants: there is nothing to authenticate to.
   */
  collectorHtpasswd: string;

  /**
   * How long a node credential is signed for.
   *
   * **This is the revocation latency and the only dial on it.** Revocation here
   * is expiry plus refusing to renew; nothing is pushed and there is no list to
   * distribute, so the window *is* the policy. It is bounded at ninety days,
   * and that bound is this guardian's own: anchor signs whatever lifetime it is
   * given (anchor #31 removed its ninety-day `MaxCredLifetime`), so nothing
   * below would stop a longer window.
   */
  nodeCredentialDays: number;

  /**
   * How long a sub-realm delegation is signed for, and how early it is renewed.
   *
   * Longer than a node credential on purpose. Node credentials are clamped to
   * their realm's delegation, so a delegation shorter than the node window would
   * silently shorten every credential beneath it and make the configured node
   * window a number that never applies.
   */
  delegationDays: number;

  /** How long before `notAfter` a renewal is attempted. */
  renewalLeadDays: number;
}

export const GUARDIAN_CONFIG = 'guardian';

/**
 * Reads a secret from a file, or returns null.
 *
 * A configured-but-unreadable path throws: that is a mount that did not happen,
 * and treating it as "absent" would start a deployment that silently cannot do
 * the thing it was configured for.
 *
 * An *empty* file is null rather than an error, and deliberately — `setup.sh`
 * writes an empty `guardian_credential` so compose can declare the secret on a
 * deployment that has not been given one yet.
 */
function readOptionalFile(path: string | undefined): string | null {
  if (!path) return null;

  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`${path} is configured but unreadable`);
  }

  const trimmed = contents.trim();

  return trimmed === '' ? null : trimmed;
}

export function loadGuardianConfig(
  env: NodeJS.ProcessEnv = process.env,
): GuardianConfig {
  const sealKeyRaw = readOptionalFile(env.SEAL_KEY_FILE);

  const apiUrl = (env.GUARDIAN_API_URL ?? '').replace(/\/+$/, '');
  if (!apiUrl) {
    throw new Error(
      'GUARDIAN_API_URL is required. Every manifest this guardian issues ' +
        'carries it as the renewal endpoint, and a node checks the host it ' +
        'names against its own configuration — so it has to be the address you ' +
        'published rather than whatever a request happened to arrive on.',
    );
  }

  const otlpEndpoint = env.GUARDIAN_OTLP_ENDPOINT ?? '';
  if (otlpEndpoint.includes('://')) {
    throw new Error(
      `GUARDIAN_OTLP_ENDPOINT is ${otlpEndpoint} and wants a host:port rather ` +
        'than a URL. The scheme follows GUARDIAN_OTLP_INSECURE.',
    );
  }

  return {
    credential: readOptionalFile(env.GUARDIAN_CREDENTIAL_FILE),
    sealKey: sealKeyRaw
      ? toSealKey(sealKeyRaw, Number.parseInt(env.SEAL_KEY_VERSION ?? '1', 10))
      : null,
    apiUrl,
    otlpEndpoint,
    otlpInsecure: env.GUARDIAN_OTLP_INSECURE === 'true',
    collectorHtpasswd: env.GUARDIAN_COLLECTOR_HTPASSWD ?? '',
    prometheusUrl: env.GUARDIAN_PROMETHEUS_URL ?? '',
    nodeCredentialDays: positiveInt(env.GUARDIAN_NODE_CREDENTIAL_DAYS, 30, 90),
    delegationDays: positiveInt(env.GUARDIAN_DELEGATION_DAYS, 90, 3650),
    renewalLeadDays: positiveInt(env.GUARDIAN_RENEWAL_LEAD_DAYS, 14, 365),
  };
}

/**
 * Clamped rather than merely parsed: a value out of range is refused at boot,
 * where the message can name the variable, rather than showing up as a node
 * window nobody meant. For the node window the upper bound is this guardian's
 * policy on revocation latency, not a limit borrowed from anchor, which no
 * longer has one.
 */
function positiveInt(
  value: string | undefined,
  fallback: number,
  max: number,
): number {
  if (!value) return fallback;

  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new Error(
      `${value} is not a whole number of days between 1 and ${max}`,
    );
  }

  return n;
}

export default registerAs(GUARDIAN_CONFIG, () => loadGuardianConfig());
