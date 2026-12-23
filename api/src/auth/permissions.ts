/**
 * Authoritative RBAC resource catalogue for Guardian.
 *
 * Every protected resource is declared here once with its explicit `read` and
 * (where applicable) `write` privileges. Both human roles (Keycloak realm
 * roles) and machine service accounts (Keycloak `client_credentials` clients)
 * resolve against this single catalogue:
 *
 * - `write` on a resource implies `read` on the same resource.
 * - Resources with `serviceAccount: []` are strictly human-only (a service
 *   account can never be granted them, preventing privilege escalation).
 * - Published to the console and MCP via `GET /auth/me` (`permissions`) and
 *   `GET /service-accounts` (`catalogue`) so API, MCP, and Console never drift.
 */

export type PermissionAction = 'read' | 'write';

export type ResourceGroup =
  'Protect' | 'Discover' | 'Data' | 'Manage' | 'Audit' | 'Stack';

export type ResourceScope = 'realm' | 'global';

export interface ResourceDefinition<
  Id extends string = string,
  Priv extends PermissionAction = PermissionAction,
  SaPriv extends Priv = Priv,
> {
  readonly id: Id;
  readonly label: string;
  readonly group: ResourceGroup;
  readonly description: string;
  readonly scope: ResourceScope;
  readonly privileges: readonly Priv[];
  readonly serviceAccount: readonly SaPriv[];
  readonly readDetail: string;
  readonly writeDetail?: string;
}

export const RESOURCE_CATALOGUE = [
  {
    id: 'realms',
    label: 'Realms',
    group: 'Protect',
    description:
      'Overlay realms, sub-realm hierarchy, and Conflux release catalogue.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'List and inspect realms and Conflux releases within scope.',
    writeDetail: 'Mint, rename, and archive sub-realms.',
  },
  {
    id: 'nodes',
    label: 'Nodes',
    group: 'Protect',
    description:
      'Fleet nodes, commissioning, owners, manifests, fallback, and subnets.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'List and inspect nodes within scope.',
    writeDetail:
      'Commission, update owners/fallback/subnets, fetch manifests, revoke, and delete nodes.',
  },
  {
    id: 'node-control',
    label: 'Node control',
    group: 'Protect',
    description:
      'Peer blocks, compartment taints, and realm-scoped control events.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'Read active peer blocks and realm-scoped control events.',
    writeDetail:
      'Block/unblock peers, inspect and move compartment taints, and issue control orders.',
  },
  {
    id: 'realm-members',
    label: 'Sub-realm members',
    group: 'Protect',
    description: 'Scoped sub-realm manager accounts and realm allocations.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'List scoped accounts allocated to sub-realms.',
    writeDetail:
      'Provision, allocate, update, reset passwords for, and remove sub-realm members.',
  },
  {
    id: 'flow-records',
    label: 'Flow records',
    group: 'Protect',
    description:
      'Every observed flow record whole: ends, owner process, PID, user and client address included.',
    scope: 'realm',
    privileges: ['read'],
    serviceAccount: ['read'],
    readDetail:
      'Search, summarize and compare flow records, read one whole, and read observer coverage.',
  },
  {
    id: 'findings',
    label: 'Agent findings',
    group: 'Protect',
    description:
      'Findings an AI agent reports from the flow records, its runs, and what people decide about them.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail:
      "List findings, their evidence and timelines, and the agent's runs.",
    writeDetail:
      'Report and update findings and check in (an agent); acknowledge, mark not a threat and resolve (a person).',
  },
  {
    id: 'policies',
    label: 'Policies & active defense',
    group: 'Protect',
    description:
      'Overlay L4 rules, quarantine, rate limits, residency, canaries, crypto gates, split-DNS, and TTL-bounded active defense.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail:
      'List and inspect replicated overlay policies and active defense entries within scope.',
    writeDetail:
      'Publish, pause, update, and remove overlay policies and TTL-bounded active defense entries.',
  },
  {
    id: 'jit-grants',
    label: 'JIT access',
    group: 'Protect',
    description:
      'Time-bounded just-in-time access grants for overlay network paths and data buckets.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'List and inspect pending, active, and historical JIT grants.',
    writeDetail: 'Request, approve, deny, publish, and revoke JIT grants.',
  },
  {
    id: 'telemetry',
    label: 'Telemetry & flows',
    group: 'Discover',
    description: 'Node health, in-band metrics, network flows, and renewals.',
    scope: 'realm',
    privileges: ['read'],
    serviceAccount: ['read'],
    readDetail:
      'Read node health, live in-band metrics, Prometheus series, flows, and renewal history.',
  },
  {
    id: 'inventory',
    label: 'PQC inventory',
    group: 'Discover',
    description:
      'Cryptographic inventory, migration plans, readiness reports, and CycloneDX CBOM.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail:
      'Read cryptographic inventory, migration plans, readiness reports, CBOM, and CSV exports.',
    writeDetail:
      "Publish an AI agent's migration plan and readiness-report narrative beside the computed ones.",
  },
  {
    id: 'endpoints',
    label: 'TLS endpoints',
    group: 'Discover',
    description: 'Watched external TLS endpoints and on-demand probes.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'List watched TLS endpoints and probe results.',
    writeDetail: 'Watch new endpoints, trigger probes, and stop watching.',
  },
  {
    id: 'data-nodes',
    label: 'Data nodes & buckets',
    group: 'Data',
    description:
      'PQC RAID data nodes, bucket registry, access policies, and write freezes.',
    scope: 'realm',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail:
      'Inspect PQC data-node health, bucket metadata, access policies, and freeze state.',
    writeDetail:
      'Manage bucket metadata, access policies, residency pins, canaries, and anti-ransomware write freezes.',
  },
  {
    id: 'data-audit',
    label: 'Data audit',
    group: 'Data',
    description:
      'Observed PQC data operations, access refusals, corruption alerts, and canary hits.',
    scope: 'realm',
    privileges: ['read'],
    serviceAccount: ['read'],
    readDetail:
      'Search and inspect recorded data operations, refusals, corruption events, and canary hits.',
  },
  {
    id: 'accounts',
    label: 'People',
    group: 'Manage',
    description: 'Human Keycloak operator accounts, roles, and account events.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: [],
    readDetail: 'List and inspect human Keycloak operator accounts.',
    writeDetail:
      'Create, update role/scope/status, unlock, reset passwords, sign out, and delete human accounts.',
  },
  {
    id: 'service-accounts',
    label: 'Service accounts',
    group: 'Manage',
    description:
      'Confidential Keycloak client_credentials accounts for MCP and automation.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: [],
    readDetail: 'List service accounts and service-account lifecycle events.',
    writeDetail:
      'Create, configure, rotate secrets, disable, and revoke service accounts.',
  },
  {
    id: 'pki-authorities',
    label: 'Authorities',
    group: 'Manage',
    description: 'Certificate authorities, chains, and revocation lists.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail:
      'Inspect PKI toolkit, certificate authorities, and download CA chains and CRLs.',
    writeDetail:
      'Create authorities, update defaults, publish CRLs, and revoke certificates.',
  },
  {
    id: 'pki-certificates',
    label: 'Certificates',
    group: 'Manage',
    description:
      'X.509 and post-quantum certificates, CSR signing, and renewals.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail: 'List, inspect, and export certificates and chains.',
    writeDetail: 'Issue certificates, sign CSRs, and renew certificates.',
  },
  {
    id: 'idp-integrations',
    label: 'IdP integrations',
    group: 'Manage',
    description:
      'Optional identity-provider, posture, SCIM, PIM, and SIEM connectors and IdP-driven access mappings.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: [],
    readDetail:
      'Inspect connected identity providers, posture status, sync events, and SIEM forwarding settings.',
    writeDetail:
      'Configure IdP connectors, identity/group policy mappings, posture webhooks, and SIEM exports.',
  },
  {
    id: 'audit-logs',
    label: 'Audit logs',
    group: 'Audit',
    description:
      'Global control events, Keycloak sign-ins, and Keycloak admin changes.',
    scope: 'global',
    privileges: ['read'],
    serviceAccount: ['read'],
    readDetail:
      'Read global control, account, PKI, and service-account events, Keycloak sign-ins, admin changes, and CSV exports.',
  },
  {
    id: 'compliance',
    label: 'Compliance',
    group: 'Audit',
    description:
      'Compliance framework catalogue, automated tests, evidence packs, signing keys, and access reviews.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: ['read', 'write'],
    readDetail:
      'Read compliance catalogue, test results, evidence items, packs, signing keys, and access reviews.',
    writeDetail:
      'Run compliance tests, configure owners/deadlines, rotate signing keys, and conduct access reviews.',
  },
  {
    id: 'audit-workspaces',
    label: 'External audits',
    group: 'Audit',
    description:
      'External auditor workspaces, evidence requests, and audit membership.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: [],
    readDetail:
      'List and inspect external audit workspaces, scoped evidence, and packs.',
    writeDetail:
      'Open/close external audits, admit/remove external auditors, answer requests, and comment.',
  },
  {
    id: 'stack',
    label: 'Stack & checklist',
    group: 'Stack',
    description:
      'Deployment checklist, bootstrap-admin replacement, and release checks.',
    scope: 'global',
    privileges: ['read', 'write'],
    serviceAccount: [],
    readDetail: 'Inspect post-install compliance checklist status.',
    writeDetail:
      'Replace bootstrap-admin, attest/clear compliance drills, and trigger Conflux release checks.',
  },
] as const satisfies readonly ResourceDefinition[];

export type ResourceEntry = (typeof RESOURCE_CATALOGUE)[number];
export type ResourceId = ResourceEntry['id'];

export type Permission = {
  [E in ResourceEntry as E['id']]: `${E['id']}:${E['privileges'][number]}`;
}[ResourceId];

export type ServiceAccountPermission = {
  [
    E in ResourceEntry as E['serviceAccount'][number] extends never
      ? never
      : E['id']
  ]: `${E['id']}:${E['serviceAccount'][number]}`;
}[keyof {
  [
    E in ResourceEntry as E['serviceAccount'][number] extends never
      ? never
      : E['id']
  ]: true;
}];

export const ALL_PERMISSIONS: readonly Permission[] =
  RESOURCE_CATALOGUE.flatMap((r) =>
    r.privileges.map((action) => `${r.id}:${action}` as Permission),
  );

export const SERVICE_ACCOUNT_PERMISSIONS: readonly ServiceAccountPermission[] =
  RESOURCE_CATALOGUE.flatMap((r) =>
    r.serviceAccount.map(
      (action) => `${r.id}:${action}` as ServiceAccountPermission,
    ),
  );

const ALL_PERMISSION_SET = new Set<string>(ALL_PERMISSIONS);
const SA_PERMISSION_SET = new Set<string>(SERVICE_ACCOUNT_PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return ALL_PERMISSION_SET.has(value);
}

export function isServiceAccountPermission(
  value: string,
): value is ServiceAccountPermission {
  return SA_PERMISSION_SET.has(value);
}

/**
 * Checks whether `held` satisfies `required`.
 *
 * `write` on a resource implies `read` on the same resource.
 */
export function hasPermission(
  held: Iterable<string>,
  required: Permission,
): boolean {
  const set = held instanceof Set ? held : new Set(held);
  if (set.has(required)) return true;
  if (required.endsWith(':read')) {
    const resource = required.slice(0, -':read'.length);
    if (set.has(`${resource}:write`)) return true;
  }
  return false;
}

/**
 * Expands a list of raw permissions so any `<resource>:write` also includes
 * `<resource>:read` in canonical `ALL_PERMISSIONS` order.
 */
export function expandPermissions(held: Iterable<string>): Permission[] {
  const set = new Set<string>(held);
  return ALL_PERMISSIONS.filter((p) => hasPermission(set, p));
}

export type HumanRoleName =
  'guardian-admin' | 'guardian-manager' | 'guardian-auditor' | 'guardian-user';

/**
 * Authoritative mapping from the four Keycloak human roles to the resource
 * catalogue. `guardian-external-auditor` sits outside this mapping and is
 * admitted only by explicit external-auditor route metadata.
 */
export const ROLE_PERMISSIONS: Readonly<
  Record<HumanRoleName, readonly Permission[]>
> = {
  'guardian-admin': ALL_PERMISSIONS,
  'guardian-manager': [
    'realms:read',
    'nodes:read',
    'nodes:write',
    'node-control:read',
    'flow-records:read',
    'findings:write',
    'policies:read',
    'policies:write',
    'jit-grants:read',
    'jit-grants:write',
    'telemetry:read',
    'inventory:read',
    'endpoints:read',
    'endpoints:write',
    'data-nodes:read',
    'data-nodes:write',
    'data-audit:read',
    'accounts:read',
    'accounts:write',
    'service-accounts:read',
    'service-accounts:write',
    'pki-authorities:read',
    'pki-authorities:write',
    'pki-certificates:read',
    'pki-certificates:write',
    'audit-logs:read',
    'compliance:read',
    'audit-workspaces:read',
  ],
  'guardian-auditor': [
    'realms:read',
    'nodes:read',
    'node-control:read',
    'realm-members:read',
    'flow-records:read',
    'findings:read',
    'policies:read',
    'jit-grants:read',
    'telemetry:read',
    'inventory:read',
    'endpoints:read',
    'data-nodes:read',
    'data-audit:read',
    'accounts:read',
    'service-accounts:read',
    'pki-authorities:read',
    'pki-certificates:read',
    'idp-integrations:read',
    'audit-logs:read',
    'compliance:read',
    'audit-workspaces:read',
  ],
  // A user's own nodes' flow records, findings, JIT grants, and data audit
  // alone (`nodeOwnerOf`): the findings write is their agent's, reporting on
  // those nodes; a person's change of a finding needs a realm's operator,
  // which a user never is. Every future controller admitting `jit-grants:read`
  // or `data-audit:read` MUST enforce `nodeOwnerOf` / `requesterSubject`
  // scoping, including NULL-safe checks for `targetNodeId` / `clientNodeId`.
  'guardian-user': [
    'realms:read',
    'nodes:read',
    'flow-records:read',
    'findings:write',
    'jit-grants:read',
    'telemetry:read',
    'data-audit:read',
  ],
};

/** Resolves all effective catalogue permissions for a human's Keycloak roles. */
export function resolveHumanPermissions(
  roles: readonly string[],
): Permission[] {
  const collected = new Set<string>();
  for (const role of roles) {
    const granted = ROLE_PERMISSIONS[role as HumanRoleName];
    if (granted) {
      for (const p of granted) collected.add(p);
    }
  }
  return expandPermissions(collected);
}

/**
 * Resources a manager (or user) cannot hand directly to a service account or
 * AI agent:
 * - `pki-authorities`, `pki-certificates`, `endpoints`, and `audit-logs`, which
 *   carry no realm boundary on a service account (an account of every realm
 *   holding one would reach all of it);
 * - `policies`, `jit-grants`, and `data-nodes`, whose mutating overlay policy,
 *   JIT approval/revocation, and data-bucket policy scopes are admin-delegated
 *   for automation and AI agents (`data-audit` stays delegable as read-only
 *   within realm scope, matching `flow-records`).
 */
const ADMIN_DELEGATED: readonly ResourceId[] = [
  'pki-authorities',
  'pki-certificates',
  'endpoints',
  'audit-logs',
  'policies',
  'jit-grants',
  'data-nodes',
];

/**
 * What a person may hand to a service account (their own AI agent
 * included): what their roles hold, but for what an admin alone delegates.
 */
export function delegablePermissions(roles: readonly string[]): Permission[] {
  const held = resolveHumanPermissions(roles);
  if (roles.includes('guardian-admin')) return held;
  return held.filter(
    (p) => !ADMIN_DELEGATED.includes(p.slice(0, p.indexOf(':')) as ResourceId),
  );
}

/** Resolves effective catalogue permissions for any authenticated principal. */
export function resolvePrincipalPermissions(principal: {
  roles: readonly string[];
  kind?: 'human' | 'service';
  scopes?: readonly string[];
}): Permission[] {
  if (
    principal.kind === 'service' ||
    principal.roles.includes('guardian-service-account')
  ) {
    return expandPermissions(
      (principal.scopes ?? []).filter((s) => isServiceAccountPermission(s)),
    );
  }
  return resolveHumanPermissions(principal.roles);
}

/** JSON-serialisable catalogue entry exposed to the console and MCP clients. */
export interface ResourceCatalogueView {
  id: ResourceId;
  label: string;
  group: ResourceGroup;
  description: string;
  scope: ResourceScope;
  privileges: readonly PermissionAction[];
  serviceAccount: readonly PermissionAction[];
  readDetail: string;
  writeDetail?: string;
}

export function serviceAccountCatalogue(): ResourceCatalogueView[] {
  return RESOURCE_CATALOGUE.filter((r) => r.serviceAccount.length > 0).map(
    (r) => ({
      id: r.id,
      label: r.label,
      group: r.group,
      description: r.description,
      scope: r.scope,
      privileges: [...r.privileges],
      serviceAccount: [...r.serviceAccount],
      readDetail: r.readDetail,
      ...('writeDetail' in r && r.writeDetail
        ? { writeDetail: r.writeDetail }
        : {}),
    }),
  );
}
