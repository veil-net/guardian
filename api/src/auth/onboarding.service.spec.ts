import { ForbiddenException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { pgStandIn } from '../testing/pg-stand-in';
import { OnboardingService } from './onboarding.service';
import {
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from './roles';

const pg = pgStandIn();
const { client, statements, answers } = pg;
const service = new OnboardingService(
  drizzle({ client, schema } as never) as unknown as Database,
);

const person = (role: GuardianRole, subject = 'u-1'): GuardianPrincipal => ({
  subject,
  username: 'dana',
  roles: [role],
  kind: 'human',
});

beforeEach(() => pg.reset());

describe('OnboardingService', () => {
  it.each([GuardianRole.Admin, GuardianRole.Manager, GuardianRole.User])(
    'asks a %s who has not answered to connect an AI, from what the database holds',
    async (role) => {
      await expect(service.stateOf(person(role))).resolves.toBe('due');
      expect(statements).toHaveLength(1);
      expect(statements[0].text).toMatch(/from "account_onboarding"/);
      expect(statements[0].text).toMatch(
        /case when exists \(.*from "agent_accounts".*then 'connected' else 'due' end/i,
      );
      expect(statements[0].values).toEqual(['u-1', 'u-1']);
    },
  );

  it('does not ask someone who already linked an agent of their own', async () => {
    answers.push([/from "account_onboarding"/, [['connected']]]);
    await expect(service.stateOf(person(GuardianRole.Manager))).resolves.toBe(
      'connected',
    );
    expect(statements).toHaveLength(1);
    expect(statements[0].text).toMatch(/coalesce\(/i);
  });

  it('never asks again once the person answered, on any browser: the answer is the account’s', async () => {
    answers.push([/from "account_onboarding"/, [['skipped']]]);
    await expect(service.stateOf(person(GuardianRole.User))).resolves.toBe(
      'skipped',
    );
    answers.push([/from "account_onboarding"/, [['connected']]]);
    await expect(service.stateOf(person(GuardianRole.Admin))).resolves.toBe(
      'connected',
    );
  });

  it('never asks an auditor or a service account, and reads nothing for them', async () => {
    await expect(service.stateOf(person(GuardianRole.Auditor))).resolves.toBe(
      'none',
    );
    const sa: GuardianPrincipal = {
      subject: 'sa-1',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      clientId: 'guardian-sa-x',
      serviceAccountId: '00000000-0000-4000-8000-000000000001',
      scopes: [],
      realmScope: 'all',
    };
    await expect(service.stateOf(sa)).resolves.toBe('none');
    expect(statements).toHaveLength(0);
  });

  it('keeps the answer per account, the latest one standing', async () => {
    await expect(
      service.record(person(GuardianRole.Manager, 'u-9'), 'skipped'),
    ).resolves.toEqual({ onboarding: 'skipped' });
    const write = statements.find((s) =>
      /^insert into "account_onboarding"/.test(s.text),
    );
    expect(write?.text).toMatch(/on conflict \("subject"\) do update/);
    expect(write?.values).toEqual(expect.arrayContaining(['u-9', 'skipped']));
  });

  it('refuses an answer from anyone who has no agent to connect', async () => {
    await expect(
      service.record(person(GuardianRole.Auditor), 'connected'),
    ).rejects.toThrow(ForbiddenException);
    expect(statements).toHaveLength(0);
  });
});
