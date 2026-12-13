import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import type { ServiceAccountView } from '../service-accounts/service-accounts.dto';
import {
  AgentAccountService,
  checkRedirect,
  scopesAfter,
} from './agent-account.service';

const SA = '9c1b2a5e-0000-4000-8000-0000000000aa';
const SA_2 = '9c1b2a5e-0000-4000-8000-0000000000bb';
const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const OTHER = '0b6c1a5e-0000-4000-8000-0000000000bb';
const ROOT: GuardianPrincipal = {
  subject: 'root-sub',
  username: 'root',
  roles: [GuardianRole.Admin],
};
const ALICE: GuardianPrincipal = {
  subject: 'alice-sub',
  username: 'Alice',
  roles: [GuardianRole.Manager],
};
const actorOf = (who: GuardianPrincipal): Actor => ({
  subject: who.subject,
  username: who.username ?? null,
  sourceAddr: null,
});
const BASE = ['realms:read', 'nodes:read', 'telemetry:read'];
const sorted = (s: readonly string[]) => [...s].sort();

function account(
  scopes: string[],
  revoked = false,
  id = SA,
): ServiceAccountView {
  return {
    id,
    name: 'agent-root',
    description: '',
    clientId: 'guardian-sa-0123456789ab',
    subject: 'service-account-guardian-sa-0123456789ab',
    scopes: scopes as ServiceAccountView['scopes'],
    realmScope: 'all',
    realmIds: [],
    enabled: true,
    expired: false,
    revoked,
    expiresAt: '2027-12-13T00:00:00.000Z',
    lastUsedAt: null,
    createdBy: 'root',
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    revokedBy: null,
    revokedAt: null,
  };
}

/** A row as `pg` hands it in array mode, in the table's column order. */
function arrayRow<T extends Record<string, unknown>>(
  table: Parameters<typeof getTableColumns>[0],
  row: T,
): unknown[] {
  return Object.keys(getTableColumns(table)).map((k) => row[k]);
}

describe('the agent’s scopes', () => {
  it('are what its tasks need, each write without its read', () => {
    expect(
      sorted(
        scopesAfter(
          [],
          { tasks: [], block: false },
          { tasks: ['quantum-safety'], block: false },
        ),
      ),
    ).toEqual(sorted([...BASE, 'inventory:write']));
    expect(
      sorted(
        scopesAfter(
          [],
          { tasks: [], block: false },
          { tasks: ['hunt'], block: true },
        ),
      ),
    ).toEqual(
      sorted([
        ...BASE,
        'inventory:read',
        'flow-records:read',
        'findings:write',
        'node-control:write',
      ]),
    );
  });
});

describe('where an AI client may send its owner back', () => {
  it('is https, or http to localhost, whole and as given', () => {
    for (const ok of [
      'https://claude.ai/api/mcp/auth_callback',
      'https://chatgpt.com/connector_platform_oauth_redirect',
      'http://localhost:33418/callback',
      'http://127.0.0.1:8976/oauth/callback',
    ]) {
      expect(checkRedirect(ok)).toBe(ok);
    }
    for (const bad of [
      'http://claude.ai/api/mcp/auth_callback',
      'https://claude.ai/cb#fragment',
      'https://user:pass@claude.ai/cb',
      'javascript:alert(1)',
      'not an address',
    ]) {
      expect(() => checkRedirect(bad)).toThrow(BadRequestException);
    }
  });
});

/**
 * Each person's agent account, in front of stand-ins for the service accounts
 * it is made of, for realm access and for `pg`: what is created, widened,
 * narrowed and refused.
 */
describe('AgentAccountService', () => {
  let statements: { text: string; values: unknown[] }[];
  let answers: [RegExp, unknown[][]][];
  let managerScope: 'all' | 'specific';
  let memberships: { realmId: string; access: 'viewer' | 'operator' }[];
  const client = {
    query: jest.fn(
      (config: { text: string } | string, values: unknown[] = []) => {
        const text = typeof config === 'string' ? config : config.text;
        statements.push({ text, values });
        const at = answers.findIndex(([re]) => re.test(text));
        const rows = at >= 0 ? answers.splice(at, 1)[0][1] : [];
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    ),
  };
  const accounts = {
    create: jest.fn(),
    update: jest.fn(),
    rotate: jest.fn(),
    findOne: jest.fn(),
  };
  const realmAccess = {
    isAdmin: (who: GuardianPrincipal) => who.roles.includes(GuardianRole.Admin),
    managerRealmScope: () => Promise.resolve(managerScope),
    membershipsForSubject: () =>
      Promise.resolve(memberships.map((m) => ({ ...m, realmName: m.realmId }))),
  } as unknown as RealmAccessService;
  const service = () =>
    new AgentAccountService(
      drizzle({ client, schema } as never) as unknown as Database,
      accounts as unknown as ServiceAccountsService,
      realmAccess,
    );
  /** The person's agent as the store holds it (none when `scopes` is null), and which tasks are on. */
  const linked = (
    who: GuardianPrincipal,
    scopes: string[] | null,
    on: schema.AgentTask[],
    { block = false, revoked = false, id = SA } = {},
  ) => {
    answers.push([
      /from "agent_accounts"/,
      scopes
        ? [
            arrayRow(schema.agentAccounts, {
              ownerSubject: who.subject,
              ownerName: who.username,
              serviceAccountId: id,
              blockNodes: block,
              redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
              updatedAt: new Date(),
            }),
          ]
        : [],
    ]);
    if (!scopes) return;
    answers.push([
      /from "agent_tasks"/,
      on.map((task) =>
        arrayRow(schema.agentTasks, {
          ownerSubject: who.subject,
          task,
          enabled: true,
          cadenceMinutes: 60,
          updatedAt: new Date(),
        }),
      ),
    ]);
    accounts.findOne.mockResolvedValueOnce(account(scopes, revoked, id));
  };
  const made = (scopes: string[], id = SA) =>
    accounts.create.mockResolvedValueOnce({
      serviceAccount: account(scopes, false, id),
      clientSecret: 'secret-shown-once',
      mcpUrl: 'https://guardian.example.gov/mcp',
      tokenUrl: 'https://guardian.example.gov/token',
    });
  const createdWith = (call: number) =>
    (accounts.create.mock.calls[call] as [Record<string, unknown>])[0];
  const scopesOf = (call: number) =>
    sorted(
      (accounts.update.mock.calls[call] as [string, { scopes: string[] }])[1]
        .scopes,
    );

  beforeEach(() => {
    statements = [];
    answers = [];
    managerScope = 'all';
    memberships = [];
    for (const m of Object.values(accounts)) m.mockReset();
  });

  it('turning on Discover’s task then Protect’s leaves the person one account holding both', async () => {
    linked(ROOT, null, []);
    made([...BASE, 'inventory:write']);
    const first = await service().turnOn(
      ROOT,
      'quantum-safety',
      {},
      actorOf(ROOT),
    );
    expect(first.clientSecret).toBe('secret-shown-once');
    expect(accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'agent-root',
        realmScope: 'all',
        expiresInDays: 365,
        scopes: expect.arrayContaining([...BASE, 'inventory:write']) as unknown,
      }),
      actorOf(ROOT),
    );
    const link = statements.find((s) =>
      /^insert into "agent_accounts"/.test(s.text),
    )!;
    expect(link.values).toEqual(expect.arrayContaining(['root-sub', SA]));

    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety']);
    accounts.update.mockResolvedValueOnce(account([]));
    const second = await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(second.clientSecret).toBeUndefined();
    expect(second.tasks).toEqual({ hunt: true, 'quantum-safety': true });
    expect(accounts.create).toHaveBeenCalledTimes(1);
    expect(accounts.update).toHaveBeenCalledWith(
      SA,
      expect.anything(),
      expect.anything(),
    );
    expect(scopesOf(0)).toEqual(
      sorted([
        ...BASE,
        'inventory:write',
        'flow-records:read',
        'findings:write',
      ]),
    );
  });

  it('gives two people two accounts, each linked to its owner', async () => {
    linked(ROOT, null, []);
    made([...BASE, 'inventory:read', 'flow-records:read', 'findings:write']);
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    linked(ALICE, null, []);
    made(
      [...BASE, 'inventory:read', 'flow-records:read', 'findings:write'],
      SA_2,
    );
    await service().turnOn(ALICE, 'hunt', {}, actorOf(ALICE));

    expect(accounts.create).toHaveBeenCalledTimes(2);
    expect(createdWith(1)).toMatchObject({
      name: 'agent-alice',
    });
    const owners = statements
      .filter((s) => /^insert into "agent_accounts"/.test(s.text))
      .map((s) => s.values.slice(0, 3));
    expect(owners).toEqual([
      ['root-sub', 'root', SA],
      ['alice-sub', 'Alice', SA_2],
    ]);
    // Each person's own row is the one read.
    const reads = statements.filter((s) =>
      /from "agent_accounts" where "agent_accounts"."owner_subject" = \$1/.test(
        s.text,
      ),
    );
    expect(reads.map((s) => s.values[0])).toEqual(['root-sub', 'alice-sub']);
  });

  it('holds no more than a manager does: no plan, no blocking', async () => {
    linked(ALICE, null, []);
    await expect(
      service().turnOn(ALICE, 'quantum-safety', {}, actorOf(ALICE)),
    ).rejects.toThrow(/does not hold inventory:write/);
    linked(ALICE, null, []);
    await expect(
      service().turnOn(ALICE, 'hunt', { blockNodes: true }, actorOf(ALICE)),
    ).rejects.toThrow(/does not hold node-control:write/);
    linked(ALICE, [...BASE, 'inventory:read', 'findings:write'], ['hunt']);
    await expect(
      service().setBlock(ALICE, true, actorOf(ALICE)),
    ).rejects.toThrow(ForbiddenException);
    expect(accounts.create).not.toHaveBeenCalled();
    expect(accounts.update).not.toHaveBeenCalled();
  });

  it('sees only the realms a manager of some realms operates', async () => {
    managerScope = 'specific';
    memberships = [
      { realmId: REALM, access: 'operator' },
      { realmId: OTHER, access: 'viewer' },
    ];
    linked(ALICE, null, []);
    made([...BASE, 'inventory:read', 'flow-records:read', 'findings:write']);
    await service().turnOn(ALICE, 'hunt', {}, actorOf(ALICE));
    expect(createdWith(0)).toMatchObject({
      realmScope: 'specific',
      realmIds: [REALM],
    });

    for (const dto of [
      { realmScope: 'all' as const },
      { realmScope: 'specific' as const, realmIds: [OTHER] },
    ]) {
      linked(ALICE, null, []);
      await expect(
        service().turnOn(ALICE, 'hunt', dto, actorOf(ALICE)),
      ).rejects.toThrow(ForbiddenException);
    }
    expect(accounts.create).toHaveBeenCalledTimes(1);
  });

  it('turning one off removes only what it alone needed, and keeps what an admin added', async () => {
    linked(
      ROOT,
      [
        ...BASE,
        'inventory:write',
        'flow-records:read',
        'findings:write',
        'pki-certificates:read',
      ],
      ['hunt', 'quantum-safety'],
    );
    accounts.update.mockResolvedValueOnce(account([]));
    await service().turnOff(ROOT, 'hunt', actorOf(ROOT));
    expect(scopesOf(0)).toEqual(
      sorted([...BASE, 'inventory:write', 'pki-certificates:read']),
    );
    const disable = statements.find((s) =>
      /^insert into "agent_tasks"/.test(s.text),
    )!;
    expect(disable.values).toEqual(
      expect.arrayContaining(['root-sub', 'hunt', false]),
    );
  });

  it('adds node-control:write only with the switch on, and takes it away again', async () => {
    const hunting = [
      ...BASE,
      'inventory:read',
      'flow-records:read',
      'findings:write',
    ];
    linked(ROOT, hunting, ['hunt']);
    accounts.update.mockResolvedValueOnce(account([]));
    await service().setBlock(ROOT, true, actorOf(ROOT));
    expect(scopesOf(0)).toContain('node-control:write');

    linked(ROOT, [...hunting, 'node-control:write'], ['hunt'], {
      block: true,
    });
    accounts.update.mockResolvedValueOnce(account([]));
    await service().setBlock(ROOT, false, actorOf(ROOT));
    expect(scopesOf(1)).not.toContain('node-control:write');
  });

  it('makes a new account when the person’s was revoked', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      revoked: true,
    });
    made([], SA_2);
    await service().turnOn(
      ROOT,
      'hunt',
      { name: 'hunter', realmScope: 'all' },
      actorOf(ROOT),
    );
    expect(accounts.update).not.toHaveBeenCalled();
    expect(accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'hunter' }),
      actorOf(ROOT),
    );
  });

  it('rotates the secret of the person’s own account, and of none other', async () => {
    linked(ROOT, null, []);
    await expect(service().rotate(ROOT, actorOf(ROOT))).rejects.toThrow(
      NotFoundException,
    );
    linked(ROOT, [...BASE], []);
    accounts.rotate.mockResolvedValueOnce({ clientSecret: 'rotated' });
    await service().rotate(ROOT, actorOf(ROOT));
    expect(accounts.rotate).toHaveBeenCalledWith(SA, actorOf(ROOT));
  });

  it('shows the person where their agent’s AI clients may return, the defaults before it is made', async () => {
    linked(ALICE, [...BASE], ['hunt']);
    await expect(service().view(ALICE)).resolves.toMatchObject({
      tasks: { hunt: true, 'quantum-safety': false },
      redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
    });
    linked(ROOT, null, []);
    await expect(service().view(ROOT)).resolves.toEqual({
      account: null,
      tasks: { hunt: false, 'quantum-safety': false },
      blockNodes: false,
      redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
    });
  });

  it('keeps each person’s schedule and return addresses on their own agent', async () => {
    linked(ALICE, [...BASE], ['hunt']);
    await service().setCadence(ALICE, 'hunt', 15);
    const upsert = statements.find((s) =>
      /^insert into "agent_tasks"/.test(s.text),
    )!;
    expect(upsert.text).toMatch(
      /on conflict \("owner_subject","task"\) do update/,
    );
    expect(upsert.values).toEqual(
      expect.arrayContaining(['alice-sub', 'hunt', 15]),
    );

    linked(ALICE, [...BASE], ['hunt']);
    await expect(
      service().setRedirects(ALICE, [
        'http://localhost:33418/callback',
        'http://localhost:33418/callback',
      ]),
    ).resolves.toEqual(['http://localhost:33418/callback']);
    const update = statements.find((s) =>
      /^update "agent_accounts"/.test(s.text),
    )!;
    expect(update.text).toMatch(
      /where "agent_accounts"."owner_subject" = \$\d+/,
    );
    expect(update.values).toContain('alice-sub');

    linked(ROOT, null, []);
    await expect(service().setCadence(ROOT, 'hunt', 15)).rejects.toThrow(
      NotFoundException,
    );
  });
});
