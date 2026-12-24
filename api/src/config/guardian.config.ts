import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerAs } from '@nestjs/config';

import { toSealKey, type SealKey } from '../crypto/seal';
import { MARKING, PROFILES, type Profile } from './profiles';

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
   * Never absent: `loadGuardianConfig` refuses to start without one.
   */
  sealKey: SealKey;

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
   * The CA a node verifies the collector's endpoint against, PEM, from
   * `GUARDIAN_OTLP_CA_FILE`.
   *
   * Written into every export block as `caCert`, so a node trusts the stack's
   * own certificate there with nothing installed on the machine. setup.sh names
   * the stack's CA when `GUARDIAN_TLS=internal`. Null, for a certificate the
   * system roots verify, leaves anchord on the system pool.
   */
  otlpCaCert: string | null;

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
  collectorTokens: string;

  /**
   * How long a node credential is signed for.
   *
   * **This is the revocation latency and the only dial on it.** Revocation here
   * is expiry plus refusing to renew; nothing is pushed and there is no list to
   * distribute, so the window *is* the policy. It is bounded at ninety days,
   * and that bound is this guardian's own: anchor signs whatever lifetime it is
   * given, so nothing below would stop a longer window. Ninety by default.
   */
  nodeCredentialDays: number;

  /**
   * How long a sub-realm delegation is signed for, and how early it is renewed.
   *
   * Longer than a node credential on purpose, 180 days by default. Member node
   * credentials are clamped to their sub-realm's delegation, so a delegation
   * shorter than the node window would silently shorten every credential
   * beneath it and make the configured node window a number that never applies.
   */
  delegationDays: number;

  /** How long before `notAfter` a renewal is attempted. */
  renewalLeadDays: number;

  /**
   * How long the flow store keeps a record, in days from the interval's end:
   * `GUARDIAN_RECORD_RETENTION_DAYS`, 14 by default and at most 90, the
   * inventory's own window. Every record of every flow is a row, so this is
   * what sizes the database (docs/observability.md, "The flow store").
   */
  recordRetentionDays: number;

  /**
   * How often the admin nodes ask every node for its telemetry, in seconds. 30
   * by default: the console polls every 15, and a round that asked more often
   * than an operator looks would be orders nobody reads. The system suite runs
   * at 5.
   */
  inBandIntervalSeconds: number;

  /**
   * Whether operators block, move and route nodes from the console
   * (`GUARDIAN_CONSOLE_CONTROL=on`, the default), through the admin node of
   * each realm. Off, no admin node is ever given a power that acts on members,
   * and an operator does the same things from conflux, with a control
   * credential guardian issues them.
   */
  consoleControl: boolean;

  /**
   * Whether optional external IdP, SCIM, posture, PIM, CAE, workload identity,
   * and SIEM forwarder integrations are enabled (`GUARDIAN_IDP_CONNECTORS=on|off`,
   * default `off` so air-gapped stacks perform zero external egress).
   */
  idpConnectors: boolean;

  /**
   * How often a node exports its metrics over OTLP, in seconds, written into
   * every manifest's export block. 60 is anchor's own default and is left out of
   * the manifest; anything else is written as `metricIntervalNanos`. Like the
   * rest of the block it is seeded at enrolment, so a change reaches nodes
   * enrolled after it.
   */
  metricIntervalSeconds: number;

  /**
   * The jurisdiction profile, `GUARDIAN_PROFILE`, as setup.sh rendered
   * Keycloak from it: what a readiness report is marked and dated by.
   * `us-dod` unless set, as the console reads it; anything not a profile is
   * refused.
   */
  profile: Profile;

  /**
   * The handling marking every readiness report carries on every page:
   * `GUARDIAN_REPORT_MARKING`, or the profile's own (`MARKING`): one line in
   * the band at the top and foot of every printed page, so at most 64
   * printable characters, and none of `<`, `"` or `\`, which no marking holds
   * and which every place that writes it would otherwise have to escape.
   */
  reportMarking: string;
}

export const GUARDIAN_CONFIG = 'guardian';

/**
 * Reads the secret in the file the setting `name` points at, trimmed, or
 * returns null: the one reader for every `*_FILE` setting the API takes.
 *
 * A configured-but-unreadable path throws, naming the setting: that is a mount
 * that did not happen, and treating it as "absent" would start a deployment
 * that silently cannot do the thing it was configured for.
 *
 * An unset setting or an *empty* file is null rather than an error, and the
 * caller decides whether it runs without one: with no credential the API boots
 * with nothing adopted and says so (`setup.sh` refuses to run without one, so
 * only a stack started around it gets there); without a sealing key it does not
 * boot.
 */
export function readOptionalFile(
  env: NodeJS.ProcessEnv,
  name: string,
): string | null {
  const path = env[name];
  if (!path) return null;

  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new Error(`${name} points at ${path}, which is unreadable`, {
      cause,
    });
  }

  return contents.trim() || null;
}

export function loadGuardianConfig(
  env: NodeJS.ProcessEnv = process.env,
): GuardianConfig {
  // Required: setup.sh always generates it and compose always mounts it, and
  // nothing this API keeps can be written without it. Refused at boot rather
  // than as a 503 at the first thing that needed it.
  const sealKeyRaw = readOptionalFile(env, 'SEAL_KEY_FILE');
  if (!sealKeyRaw) {
    throw new Error(
      'SEAL_KEY_FILE names no sealing key. setup.sh generates one at ' +
        'secrets/guardian_seal_key and compose mounts it; re-run setup.sh.',
    );
  }

  const apiUrl = (env.GUARDIAN_API_URL ?? '').replace(/\/+$/, '');
  if (!apiUrl) {
    throw new Error(
      'GUARDIAN_API_URL is required. Every manifest this guardian issues ' +
        'carries it as the renewal endpoint, and a node checks the host it ' +
        'names against its own configuration — so it has to be the address you ' +
        'published rather than whatever a request happened to arrive on.',
    );
  }

  // An origin and nothing else. conflux renews only against the host it was
  // enrolled with and keeps no path, and caddy routes `/nodes/<id>/credential`
  // from the root, so a path here would be written into every manifest and
  // answered by nothing.
  let origin: URL | null = null;
  try {
    origin = new URL(apiUrl);
  } catch {
    // Refused below.
  }
  if (
    !origin ||
    !['https:', 'http:'].includes(origin.protocol) ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    origin.username ||
    origin.password
  ) {
    throw new Error(
      `GUARDIAN_API_URL is ${apiUrl} and wants an origin — https://host[:port] ` +
        'with no path — because every manifest carries it as the renewal ' +
        'endpoint and conflux keeps nothing after the host.',
    );
  }

  const otlpEndpoint = env.GUARDIAN_OTLP_ENDPOINT ?? '';
  const otlpMatch = otlpEndpoint.match(
    /^(?:\[[0-9A-Fa-f:.]+\]|[^\s/:[\]]+):(\d{1,5})$/,
  );
  const otlpPort = otlpMatch ? Number.parseInt(otlpMatch[1], 10) : 0;
  if (otlpEndpoint && (!otlpMatch || otlpPort < 1 || otlpPort > 65535)) {
    throw new Error(
      `GUARDIAN_OTLP_ENDPOINT is ${otlpEndpoint} and wants a host:port (port 1-65535), which ` +
        'conflux refuses every manifest without. The scheme follows ' +
        'GUARDIAN_OTLP_INSECURE.',
    );
  }

  // Checked here rather than by every node: each would be handed it in its
  // manifest, and one that is not a CA fails every export there, long after the
  // manifest was issued.
  const otlpCaCert = readOptionalFile(env, 'GUARDIAN_OTLP_CA_FILE');
  if (otlpCaCert) {
    let isCa = false;
    try {
      isCa = new X509Certificate(otlpCaCert).ca;
    } catch {
      // Refused below.
    }
    if (!isCa) {
      throw new Error(
        `GUARDIAN_OTLP_CA_FILE ${env.GUARDIAN_OTLP_CA_FILE} is not a CA ` +
          'certificate in PEM. Every export block would carry it, and every ' +
          'node would fail to verify the collector against it.',
      );
    }
  }

  const nodeCredentialDays = boundedInt('GUARDIAN_NODE_CREDENTIAL_DAYS', env, {
    fallback: 90,
    min: 1,
    max: 90,
    unit: 'days',
  });
  const delegationDays = boundedInt('GUARDIAN_DELEGATION_DAYS', env, {
    fallback: 180,
    min: 1,
    max: 3650,
    unit: 'days',
  });
  const renewalLeadDays = boundedInt('GUARDIAN_RENEWAL_LEAD_DAYS', env, {
    fallback: 14,
    min: 1,
    max: 365,
    unit: 'days',
  });
  // Against each other too, as setup.sh checks them. Each pairing runs, and
  // neither does what it says: a lead as long as the delegation has every
  // sub-realm due, and re-signed, at every pass; a delegation shorter than the
  // node window clamps every member credential to it, so the window never
  // applies.
  if (renewalLeadDays >= delegationDays) {
    throw new Error(
      `GUARDIAN_RENEWAL_LEAD_DAYS is ${renewalLeadDays} and must be shorter ` +
        `than GUARDIAN_DELEGATION_DAYS, ${delegationDays}, or every sub-realm ` +
        'is due, and re-signed, at every pass.',
    );
  }
  if (delegationDays < nodeCredentialDays) {
    throw new Error(
      `GUARDIAN_DELEGATION_DAYS is ${delegationDays}, shorter than ` +
        `GUARDIAN_NODE_CREDENTIAL_DAYS, ${nodeCredentialDays}: every member ` +
        'credential would be clamped to the delegation, and the node window ' +
        'would never apply.',
    );
  }

  const recordRetentionDays = boundedInt(
    'GUARDIAN_RECORD_RETENTION_DAYS',
    env,
    { fallback: 14, min: 1, max: 90, unit: 'days' },
  );

  const profile = (env.GUARDIAN_PROFILE?.trim() || 'us-dod') as Profile;
  if (!PROFILES.includes(profile)) {
    throw new Error(
      `GUARDIAN_PROFILE is ${profile}, and wants one of ${PROFILES.join(', ')}`,
    );
  }
  const reportMarking = env.GUARDIAN_REPORT_MARKING?.trim() || MARKING[profile];
  if (!/^[^\p{C}<"\\]{1,64}$/u.test(reportMarking)) {
    throw new Error(
      `GUARDIAN_REPORT_MARKING is ${JSON.stringify(reportMarking)}, and wants ` +
        'at most 64 printable characters, none of them <, " or \\: it is ' +
        'one line on every page of a readiness report.',
    );
  }

  return {
    credential: readOptionalFile(env, 'GUARDIAN_CREDENTIAL_FILE'),
    // The version every value is sealed under. Rotation is not implemented
    // (docs/compliance.md, gap 17), so anything but the version the database
    // was sealed under leaves every sealed value unopenable; a typo is refused.
    sealKey: toSealKey(
      sealKeyRaw,
      boundedInt('SEAL_KEY_VERSION', env, {
        fallback: 1,
        min: 1,
        max: 2_147_483_647,
        unit: 'version',
      }),
    ),
    apiUrl,
    otlpEndpoint,
    otlpInsecure: env.GUARDIAN_OTLP_INSECURE === 'true',
    otlpCaCert,
    collectorTokens: env.GUARDIAN_COLLECTOR_TOKENS ?? '',
    prometheusUrl: env.GUARDIAN_PROMETHEUS_URL ?? '',
    nodeCredentialDays,
    delegationDays,
    renewalLeadDays,
    recordRetentionDays,
    inBandIntervalSeconds: boundedInt('GUARDIAN_INBAND_INTERVAL_SECONDS', env, {
      fallback: 30,
      min: 5,
      max: 300,
      unit: 'seconds',
    }),
    consoleControl: onOff('GUARDIAN_CONSOLE_CONTROL', env, true),
    idpConnectors: onOff('GUARDIAN_IDP_CONNECTORS', env, false),
    metricIntervalSeconds: boundedInt('GUARDIAN_METRIC_INTERVAL_SECONDS', env, {
      fallback: 60,
      min: 5,
      max: 3600,
      unit: 'seconds',
    }),
    profile,
    reportMarking,
  };
}

/**
 * Clamped rather than merely parsed: a value out of range is refused at boot,
 * where the message can name the variable, rather than showing up as a node
 * window nobody meant. For the node window the upper bound is this guardian's
 * policy on revocation latency, not a limit borrowed from anchor, which no
 * longer has one.
 */
function boundedInt(
  name: string,
  env: NodeJS.ProcessEnv,
  bounds: { fallback: number; min: number; max: number; unit: string },
): number {
  const value = env[name];
  if (!value) return bounds.fallback;

  const n = Number(value);
  if (!Number.isInteger(n) || n < bounds.min || n > bounds.max) {
    throw new Error(
      `${name} is ${value}, and wants a whole number of ${bounds.unit} ` +
        `between ${bounds.min} and ${bounds.max}`,
    );
  }

  return n;
}

/** `on` or `off`, and nothing else: a typo is refused at boot, not read as off. */
function onOff(
  name: string,
  env: NodeJS.ProcessEnv,
  fallback: boolean,
): boolean {
  const value = env[name];
  if (!value) return fallback;
  if (value === 'on') return true;
  if (value === 'off') return false;

  throw new Error(`${name} is ${value}, and wants on or off`);
}

export default registerAs(GUARDIAN_CONFIG, () => loadGuardianConfig());
