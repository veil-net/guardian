import { AuthController } from './auth.controller';
import { OnboardingDto } from './onboarding.dto';
import type { OnboardingService } from './onboarding.service';
import { RealmAccessService } from './realm-access.service';
import {
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from './roles';

describe('AuthController', () => {
  const realmAccess = {
    humanRealmScope: jest.fn(() => Promise.resolve('all' as const)),
    membershipsForSubject: jest.fn(() => Promise.resolve([])),
  } as unknown as RealmAccessService;
  const record = jest.fn((_who: unknown, outcome: string) =>
    Promise.resolve({ onboarding: outcome }),
  );
  const onboarding = {
    stateOf: jest.fn(() => Promise.resolve('due' as const)),
    record,
  } as unknown as OnboardingService;
  const controller = new AuthController(realmAccess, onboarding);

  it('returns resolved catalogue permissions for human principals on GET /auth/me', async () => {
    const res = await controller.me({
      subject: 'u-1',
      username: 'auditor',
      roles: [GuardianRole.Auditor],
      kind: 'human',
    });
    expect(res).toMatchObject({
      kind: 'human',
      realmScope: 'all',
    });
    expect((res as { permissions?: string[] }).permissions).toContain(
      'service-accounts:read',
    );
    expect((res as { permissions?: string[] }).permissions).not.toContain(
      'nodes:write',
    );
  });

  it('returns expanded catalogue permissions for service accounts on GET /auth/me', async () => {
    const sa: GuardianPrincipal = {
      subject: 'sa-1',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      clientId: 'guardian-sa-test',
      serviceAccountId: '00000000-0000-4000-8000-000000000001',
      scopes: ['realms:write', 'telemetry:read'],
      realmScope: 'all',
    };
    const res = await controller.me(sa);
    expect((res as { permissions?: string[] }).permissions).toEqual([
      'realms:read',
      'realms:write',
      'telemetry:read',
    ]);
  });

  it('tells a person whether the console asks them to connect an AI', async () => {
    const res = await controller.me({
      subject: 'u-2',
      username: 'dana',
      roles: [GuardianRole.User],
      kind: 'human',
    });
    expect(res).toMatchObject({ kind: 'human', onboarding: 'due' });
  });

  it('keeps a person’s answer, connected or skipped, through PUT /auth/me/onboarding', async () => {
    const who: GuardianPrincipal = {
      subject: 'u-2',
      username: 'dana',
      roles: [GuardianRole.Manager],
      kind: 'human',
    };
    await expect(
      controller.answerOnboarding(who, { outcome: 'skipped' }),
    ).resolves.toEqual({ onboarding: 'skipped' });
    expect(record).toHaveBeenCalledWith(who, 'skipped');
  });

  it('returns realmScope specific and memberships on GET /auth/me for a dual-role scoped manager + auditor', async () => {
    const results: unknown[][] = [
      [{ realmScope: 'specific' }],
      [{ realmId: 'sub-1', realmName: 'lab', access: 'operator' }],
    ];
    let idx = 0;
    const next = () => Promise.resolve(results[idx++] ?? []);
    const chain = (): Record<string, unknown> => {
      const obj: Record<string, unknown> = {
        from: () => obj,
        innerJoin: () => obj,
        where: () => obj,
        limit: () => next(),
        orderBy: () => next(),
      };
      return obj;
    };
    const realAccess = new RealmAccessService({
      select: () => chain(),
    } as never);
    const ctrl = new AuthController(realAccess, onboarding);
    const res = await ctrl.me({
      subject: 'u-both',
      username: 'both',
      roles: [GuardianRole.Manager, GuardianRole.Auditor, GuardianRole.User],
      kind: 'human',
    });
    expect(res).toMatchObject({
      kind: 'human',
      realmScope: 'specific',
      memberships: [{ realmId: 'sub-1', realmName: 'lab', access: 'operator' }],
    });
  });

  it('takes connected or skipped, and nothing else', async () => {
    const { validate } = await import('class-validator');
    const { plainToInstance } = await import('class-transformer');
    for (const outcome of ['connected', 'skipped'])
      expect(
        await validate(plainToInstance(OnboardingDto, { outcome })),
      ).toHaveLength(0);
    for (const outcome of ['due', '', undefined])
      expect(
        (await validate(plainToInstance(OnboardingDto, { outcome }))).length,
      ).toBeGreaterThan(0);
  });
});
