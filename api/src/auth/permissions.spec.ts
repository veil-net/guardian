import {
  ALL_PERMISSIONS,
  RESOURCE_CATALOGUE,
  ROLE_PERMISSIONS,
  SERVICE_ACCOUNT_PERMISSIONS,
  hasPermission,
  isPermission,
  isServiceAccountPermission,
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
      'telemetry',
      'inventory',
      'endpoints',
      'accounts',
      'service-accounts',
      'pki-authorities',
      'pki-certificates',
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

    // Auditor holds read-only permissions (no write, no stack).
    const auditorPerms = ROLE_PERMISSIONS[GuardianRole.Auditor];
    expect(auditorPerms.every((p) => p.endsWith(':read'))).toBe(true);
    expect(auditorPerms).not.toContain('stack:read');
    expect(auditorPerms).toContain('service-accounts:read');
    expect(auditorPerms).toContain('audit-logs:read');
    expect(auditorPerms).toContain('compliance:read');

    // Manager operates fleet, endpoints, and certificates, without global audit logs or admin-only writes.
    const managerPerms = ROLE_PERMISSIONS[GuardianRole.Manager];
    expect(managerPerms).toContain('nodes:write');
    expect(managerPerms).toContain('endpoints:write');
    expect(managerPerms).toContain('pki-certificates:write');
    expect(managerPerms).not.toContain('realms:write');
    expect(managerPerms).not.toContain('node-control:write');
    // People: the users of their realms (AccountsController), never a role.
    expect(managerPerms).toContain('accounts:write');
    // Service accounts: those within their realms and privileges (ServiceAccountsController).
    expect(managerPerms).toContain('service-accounts:read');
    expect(managerPerms).toContain('service-accounts:write');
    // Certificates: the authorities, certificates and endpoints they made (PkiController).
    expect(managerPerms).toContain('pki-authorities:write');
    // Activity in their scope, and the Audit product read whole (Q5 B).
    expect(managerPerms).toContain('audit-logs:read');
    expect(managerPerms).toContain('compliance:read');
    expect(managerPerms).toContain('audit-workspaces:read');
    expect(managerPerms).not.toContain('compliance:write');
    expect(managerPerms).not.toContain('stack:read');

    // User reads realms, nodes, and telemetry (blocks are allowed explicitly),
    // and their own nodes' flow records and findings (Q8 A): the findings
    // write is their agent's to report, a person's change of one needing a
    // realm's operator.
    expect(ROLE_PERMISSIONS[GuardianRole.User]).toEqual([
      'realms:read',
      'nodes:read',
      'flow-records:read',
      'findings:write',
      'telemetry:read',
    ]);

    // External auditor sits outside the ladder.
    expect(resolveHumanPermissions([EXTERNAL_AUDITOR])).toEqual([]);
  });

  it('grants the flow store and findings as the agent design gives them', () => {
    // flow-records: read only, by an auditor, a manager and an admin.
    // findings: read by those three, written by a manager and an admin.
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
