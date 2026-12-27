import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { GuardianChecklistService } from './guardian-checklist.service';
import { GuardianController } from './guardian.controller';
import type { GuardianService, GuardianStatus } from './guardian.service';

const full = {
  adopted: true,
  nodeCredentialDays: 90,
  delegationDays: 365,
  renewalLeadDays: 30,
  recordRetentionDays: 400,
  credentialRefused: null,
  credentialUnchecked: null,
  guardianId: 'g-1',
  guardianName: 'Northern',
  realmId: 'root-realm',
  genesis: 'genesis.example',
  parent: 'parent.example',
  pathLen: 2,
  notAfter: '2027-12-01T00:00:00.000Z',
  severedAt: null,
  renewal: 'ok',
  cut: null,
  lastRenewalAt: '2026-12-01T00:00:00.000Z',
  lastRenewalError: 'upstream said no',
  issuedAt: '2026-01-01T00:00:00.000Z',
  control: 'active',
  powers: [],
  quotas: {
    maxNodes: 50,
    maxRealms: 5,
    nodesUnlimited: false,
    realmsUnlimited: false,
    activeNodes: 11,
    activeSubRealms: 3,
  },
} as unknown as GuardianStatus;

/** `GET /guardian`, by who asks. */
describe('GuardianController.status', () => {
  const realmAccess = {
    isServiceAccount: (u: GuardianPrincipal) => u.kind === 'service',
    isUserOnly: (u: GuardianPrincipal) =>
      u.roles.length === 1 && u.roles[0] === GuardianRole.User,
    assertAllRealms: jest.fn(),
    readsEveryone: (u: GuardianPrincipal) =>
      u.kind !== 'service' &&
      (u.roles.includes(GuardianRole.Admin) ||
        u.roles.includes(GuardianRole.Auditor)),
  };
  const renewNow = jest.fn(() => Promise.resolve(full));
  const controller = new GuardianController(
    {
      status: () => Promise.resolve(full),
      renewNow,
    } as unknown as GuardianService,
    {} as GuardianChecklistService,
    realmAccess as unknown as RealmAccessService,
  );
  const as = (...roles: GuardianRole[]) =>
    controller.status({ subject: 's', roles });

  it('answers an admin and an auditor the whole status', async () => {
    expect(await as(GuardianRole.Admin, GuardianRole.Manager)).toEqual(full);
    expect(await as(GuardianRole.Auditor)).toEqual(full);
  });

  it('answers a manager of every realm only what the console runs on, as a scoped one', async () => {
    const seen = await as(GuardianRole.Manager, GuardianRole.User);
    expect(seen).toMatchObject({
      adopted: true,
      guardianName: 'Northern',
      nodeCredentialDays: 90,
      guardianId: '',
      realmId: '',
      genesis: '',
      parent: '',
      lastRenewalError: null,
    });
    expect(seen).not.toHaveProperty('tier');
  });

  it('answers a user the same with quotas redacted', async () => {
    expect(await as(GuardianRole.User)).toMatchObject({
      guardianId: '',
      realmId: '',
      quotas: null,
    });
  });

  it('redacts delegation fields for an all-realms service account without audit-logs:read', async () => {
    const seen = await controller.status({
      subject: 'sa-mgr',
      roles: ['guardian-service-account'],
      kind: 'service',
      realmScope: 'all',
      scopes: ['realms:read', 'nodes:read'],
    });
    expect(seen).toMatchObject({
      adopted: true,
      guardianName: 'Northern',
      guardianId: '',
      realmId: '',
      genesis: '',
      parent: '',
      lastRenewalError: null,
    });
  });

  it('answers an all-realms service account with audit-logs:read the whole status', async () => {
    const seen = await controller.status({
      subject: 'sa-admin',
      roles: ['guardian-service-account'],
      kind: 'service',
      realmScope: 'all',
      scopes: ['audit-logs:read'],
    });
    expect(seen).toEqual(full);
  });

  it('includes quotas in scoped responses without leaking delegation identifiers', async () => {
    const seen = await as(GuardianRole.Manager);
    expect(seen.quotas).toEqual(full.quotas);
    expect(seen.guardianId).toBe('');
  });

  it('delegates POST /guardian/renew to guardian.renewNow', async () => {
    expect(await controller.renew()).toEqual(full);
    expect(renewNow).toHaveBeenCalledTimes(1);
  });
});
