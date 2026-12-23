import {
  ALL_PERMISSIONS,
  RESOURCE_CATALOGUE,
  ROLE_PERMISSIONS,
  SERVICE_ACCOUNT_PERMISSIONS,
  hasPermission,
  isPermission,
  isServiceAccountPermission,
  delegablePermissions,
  resolveHumanPermissions,
  resolvePrincipalPermissions,
  type Permission,
} from './permissions';
import {
  EXTERNAL_AUDITOR,
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  SERVICE_ACCOUNT_SCOPES,
} from './roles';

describe('RBAC resource catalogue', () => {
  it('defines unique resources with read/write privileges only', () => {
    const ids = RESOURCE_CATALOGUE.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'realms',
      'nodes',
      'node-control',
      'realm-members',
      'flow-records',
      'findings',
      'policies',
      'jit-grants',
      'telemetry',
      'inventory',
      'endpoints',
      'data-nodes',
      'data-audit',
      'accounts',
      'service-accounts',
      'pki-authorities',
      'pki-certificates',
      'idp-integrations',
      'audit-logs',
      'compliance',
      'audit-workspaces',
      'stack',
    ]);

    for (const resource of RESOURCE_CATALOGUE) {
      expect(resource.privileges.length).toBeGreaterThan(0);
      expect(resource.privileges).toContain('read');
      for (const action of resource.privileges) {
        expect(['read', 'write']).toContain(action);
      }
      for (const saAction of resource.serviceAccount) {
        expect(resource.privileges).toContain(saAction);
      }
    }
  });

  it('rejects legacy ad-hoc scope strings and exposes only <resource>:read|write', () => {
    for (const perm of ALL_PERMISSIONS) {
      expect(perm).toMatch(/^[a-z-]+:(read|write)$/);
      expect(isPermission(perm)).toBe(true);
    }
    for (const legacy of [
      'realms:manage',
      'nodes:manage',
      'nodes:control',
      'accounts:provision-scoped',
      'pki:read',
      'pki:manage',
      'audit:read',
    ]) {
      expect(isPermission(legacy)).toBe(false);
      expect(isServiceAccountPermission(legacy)).toBe(false);
    }
    expect(SERVICE_ACCOUNT_SCOPES).toEqual(SERVICE_ACCOUNT_PERMISSIONS);
  });

  it('keeps human-only resources ungrantable to service accounts', () => {
    const forbiddenForSa: Permission[] = [
      'accounts:read',
      'accounts:write',
      'service-accounts:read',
      'service-accounts:write',
      'idp-integrations:read',
      'idp-integrations:write',
      'audit-workspaces:read',
      'audit-workspaces:write',
      'stack:read',
      'stack:write',
    ];
    for (const perm of forbiddenForSa) {
      expect(SERVICE_ACCOUNT_PERMISSIONS).not.toContain(perm);
      expect(isServiceAccountPermission(perm)).toBe(false);
    }
    expect(SERVICE_ACCOUNT_PERMISSIONS).toContain('pki-authorities:write');
    expect(SERVICE_ACCOUNT_PERMISSIONS).toContain('compliance:write');
    expect(isPermission('data-audit:write')).toBe(false);
    for (const allowedForSa of [
      'policies:read',
      'policies:write',
      'jit-grants:read',
      'jit-grants:write',
      'data-nodes:read',
      'data-nodes:write',
      'data-audit:read',
    ]) {
      expect(isServiceAccountPermission(allowedForSa)).toBe(true);
    }
  });

  it('treats write as implying read on the same resource only', () => {
    expect(hasPermission(['nodes:write'], 'nodes:read')).toBe(true);
    expect(hasPermission(['nodes:write'], 'nodes:write')).toBe(true);
    expect(hasPermission(['nodes:read'], 'nodes:write')).toBe(false);
    expect(hasPermission(['nodes:write'], 'realms:read')).toBe(false);
    expect(hasPermission([], 'realms:read')).toBe(false);
  });

  it('maps the four human roles cleanly and leaves external-auditor empty', () => {
    // Admin holds every permission in the catalogue.
    expect(ROLE_PERMISSIONS[GuardianRole.Admin]).toEqual(ALL_PERMISSIONS);

    // Auditor and manager, pinned whole: anything added or taken off is
    // a decision, not drift.
    expect(ROLE_PERMISSIONS[GuardianRole.Auditor]).toEqual([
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
    ]);
    // A manager: fleet operations, the people and service accounts of their
    // realms, the PKI they made, Activity in scope and the Audit product
    // read whole (Q5 B); never a realm's making or its members (L2) or IdP
    // integrations.
    expect(ROLE_PERMISSIONS[GuardianRole.Manager]).toEqual([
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
    ]);

    // User reads realms, nodes, and telemetry (blocks are allowed explicitly),
    // and their own nodes' flow records, findings, JIT grants, and data audit
    // (Q8 A): the findings write is their agent's to report, a person's change
    // of one needing a realm's operator.
    expect(ROLE_PERMISSIONS[GuardianRole.User]).toEqual([
      'realms:read',
      'nodes:read',
      'flow-records:read',
      'findings:write',
      'jit-grants:read',
      'telemetry:read',
      'data-audit:read',
    ]);

    // External auditor sits outside the ladder.
    expect(resolveHumanPermissions([EXTERNAL_AUDITOR])).toEqual([]);
  });

  it('leaves what a manager reaches only in part to an admin to delegate', () => {
    // An account of every realm holding one would reach all of it: every
    // authority, certificate and endpoint, and the stack's records; mutating
    // policy, JIT, and data-node scopes are likewise admin-delegated.
    const manager = delegablePermissions([GuardianRole.Manager]);
    for (const p of [
      'pki-authorities:read',
      'pki-certificates:write',
      'endpoints:read',
      'audit-logs:read',
      'policies:read',
      'policies:write',
      'jit-grants:read',
      'jit-grants:write',
      'data-nodes:read',
      'data-nodes:write',
      'idp-integrations:read',
    ] as Permission[]) {
      expect(manager).not.toContain(p);
    }
    expect(manager).toContain('nodes:write');
    expect(manager).toContain('findings:write');
    expect(manager).toContain('data-audit:read');
    expect(delegablePermissions([GuardianRole.Admin])).toEqual(ALL_PERMISSIONS);
    expect(delegablePermissions([GuardianRole.User])).toEqual(
      resolveHumanPermissions([GuardianRole.User]).filter(
        (p) => p !== 'jit-grants:read',
      ),
    );
  });

  it('grants the flow store and findings as the agent design gives them', () => {
    // flow-records: read only, by every role (a user, their own nodes').
    // findings: read by every role, written by a manager and an admin, and
    // a user's agent (a person's own change needs a realm's operator).
    // inventory: written by an admin, or an agent's service account alone.
    const holds = (role: GuardianRole) => resolveHumanPermissions([role]);
    expect(holds(GuardianRole.Admin)).toEqual(
      expect.arrayContaining([
        'flow-records:read',
        'findings:read',
        'findings:write',
        'inventory:write',
      ]),
    );
    expect(holds(GuardianRole.Manager)).toEqual(
      expect.arrayContaining([
        'flow-records:read',
        'findings:read',
        'findings:write',
      ]),
    );
    expect(holds(GuardianRole.Manager)).not.toContain('inventory:write');
    expect(holds(GuardianRole.Auditor)).toEqual(
      expect.arrayContaining(['flow-records:read', 'findings:read']),
    );
    expect(holds(GuardianRole.Auditor)).not.toContain('findings:write');
    expect(holds(GuardianRole.Auditor)).not.toContain('inventory:write');
    // A user reads their own nodes' flow records and findings, their agent
    // reports findings on them (Q8 A), and nothing writes inventory.
    expect(holds(GuardianRole.User)).toEqual(
      expect.arrayContaining([
        'flow-records:read',
        'findings:read',
        'findings:write',
      ]),
    );
    expect(holds(GuardianRole.User)).not.toContain('inventory:read');
    expect(holds(GuardianRole.User)).not.toContain('inventory:write');

    // There is no flow-records:write: the store is the observers' alone.
    expect(isPermission('flow-records:write')).toBe(false);
    // Each is grantable to a service account: the agent's.
    for (const p of [
      'flow-records:read',
      'findings:read',
      'findings:write',
      'inventory:write',
    ]) {
      expect(isServiceAccountPermission(p)).toBe(true);
    }
    expect(
      resolvePrincipalPermissions({
        roles: [SERVICE_ACCOUNT_ROLE],
        kind: 'service',
        scopes: ['findings:write', 'inventory:write', 'flow-records:read'],
      }),
    ).toEqual([
      'flow-records:read',
      'findings:read',
      'findings:write',
      'inventory:read',
      'inventory:write',
    ]);
  });

  it('resolves service-account principal permissions with write implying read', () => {
    const perms = resolvePrincipalPermissions({
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      scopes: ['realms:write', 'telemetry:read'],
    });
    expect(perms).toEqual(['realms:read', 'realms:write', 'telemetry:read']);
  });
});
