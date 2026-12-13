import { NotFoundException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import type { ServiceAccountView } from '../service-accounts/service-accounts.dto';
import { AgentAccountService, scopesAfter } from './agent-account.service';

const SA = '9c1b2a5e-0000-4000-8000-0000000000aa';
const ADMIN: Actor = {
  subject: 'root-sub',
  username: 'root',
  sourceAddr: null,
};
const BASE = ['realms:read', 'nodes:read', 'telemetry:read'];
const sorted = (s: readonly string[]) => [...s].sort();

function account(scopes: string[], revoked = false): ServiceAccountView {
  return {
    id: SA,
    name: 'ai-agent',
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

describe('the agent’s scopes', () => {
  it('are what its tasks need, each write without its read', () => {
    expect(
      sorted(
        scopesAfter(
          [],
          { tasks: [], block: false },
          {
            tasks: ['quantum-safety'],
            block: false,
          },
        ),
      ),
    ).toEqual(sorted([...BASE, 'inventory:write']));
    expect(
      sorted(
        scopesAfter(
          [],
          { tasks: [], block: false },
          {
            tasks: ['hunt'],
            block: true,
          },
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

/**
 * The one agent account, in front of a stand-in for the service accounts it
 * is made of and for `pg`: what is created, widened and narrowed.
 */
describe('AgentAccountService', () => {
  let statements: { text: string; values: unknown[] }[];
  let answers: [RegExp, unknown[][]][];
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
  const service = () =>
    new AgentAccountService(
      drizzle({ client, schema } as never) as unknown as Database,
      accounts as unknown as ServiceAccountsService,
    );
  /** The linked account, and which tasks are on. */
  const linked = (
    scopes: string[] | null,
    on: schema.AgentTask[],
    block = false,
    revoked = false,
  ) => {
    answers.push(
      [
        /from "agent_account"/,
        scopes ? [['agent', SA, block, new Date(), 'root-sub']] : [],
      ],
      [
        /from "agent_tasks"/,
        on.map((t) => [t, true, 60, new Date(), 'root-sub']),
      ],
    );
    if (scopes)
      accounts.findOne.mockResolvedValueOnce(account(scopes, revoked));
  };

  beforeEach(() => {
    statements = [];
    answers = [];
    for (const m of Object.values(accounts)) m.mockReset();
  });

  it('turning on Discover’s task then Protect’s leaves one account holding both', async () => {
    linked(null, []);
    accounts.create.mockResolvedValueOnce({
      serviceAccount: account([...BASE, 'inventory:write']),
      clientSecret: 'secret-shown-once',
      mcpUrl: 'https://guardian.example.gov/mcp',
      tokenUrl: 'https://guardian.example.gov/token',
    });
    const first = await service().turnOn('quantum-safety', {}, ADMIN);
    expect(first.clientSecret).toBe('secret-shown-once');
    expect(accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ai-agent',
        realmScope: 'all',
        expiresInDays: 365,
        scopes: expect.arrayContaining([...BASE, 'inventory:write']) as unknown,
      }),
      ADMIN,
    );
    expect(
      statements.some((s) => /^insert into "agent_account"/.test(s.text)),
    ).toBe(true);

    linked([...BASE, 'inventory:write'], ['quantum-safety']);
    accounts.update.mockResolvedValueOnce(account([]));
    const second = await service().turnOn('hunt', {}, ADMIN);
    expect(second.clientSecret).toBeUndefined();
    expect(accounts.create).toHaveBeenCalledTimes(1);
    const [id, change] = accounts.update.mock.calls[0] as [
      string,
      { scopes: string[] },
    ];
    expect(id).toBe(SA);
    expect(sorted(change.scopes)).toEqual(
      sorted([
        ...BASE,
        'inventory:write',
        'flow-records:read',
        'findings:write',
      ]),
    );
  });

  it('turning one off removes only what it alone needed, and keeps what an admin added', async () => {
    linked(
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
    await service().turnOff('hunt', ADMIN);
    const [, change] = accounts.update.mock.calls[0] as [
      string,
      { scopes: string[] },
    ];
    expect(sorted(change.scopes)).toEqual(
      sorted([...BASE, 'inventory:write', 'pki-certificates:read']),
    );
    const disable = statements.find((s) =>
      /^insert into "agent_tasks"/.test(s.text),
    )!;
    expect(disable.values).toEqual(expect.arrayContaining(['hunt', false]));
  });

  it('adds node-control:write only with the switch on, and takes it away again', async () => {
    linked(
      [...BASE, 'inventory:read', 'flow-records:read', 'findings:write'],
      ['hunt'],
    );
    accounts.update.mockResolvedValueOnce(account([]));
    await service().setBlock(true, ADMIN);
    expect(
      (accounts.update.mock.calls[0] as [string, { scopes: string[] }])[1]
        .scopes,
    ).toContain('node-control:write');

    linked(
      [
        ...BASE,
        'inventory:read',
        'flow-records:read',
        'findings:write',
        'node-control:write',
      ],
      ['hunt'],
      true,
    );
    accounts.update.mockResolvedValueOnce(account([]));
    await service().setBlock(false, ADMIN);
    expect(
      (accounts.update.mock.calls[1] as [string, { scopes: string[] }])[1]
        .scopes,
    ).not.toContain('node-control:write');
  });

  it('makes a new account when the linked one was revoked', async () => {
    linked([...BASE, 'inventory:write'], ['quantum-safety'], false, true);
    accounts.create.mockResolvedValueOnce({
      serviceAccount: account([]),
      clientSecret: 'new',
      mcpUrl: '',
      tokenUrl: '',
    });
    await service().turnOn(
      'hunt',
      { name: 'hunter', realmScope: 'all' },
      ADMIN,
    );
    expect(accounts.update).not.toHaveBeenCalled();
    expect(accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'hunter' }),
      ADMIN,
    );
  });

  it('rotates the secret of the linked account, and of none other', async () => {
    linked(null, []);
    await expect(service().rotate(ADMIN)).rejects.toThrow(NotFoundException);
    linked([...BASE], []);
    accounts.rotate.mockResolvedValueOnce({ clientSecret: 'rotated' });
    await service().rotate(ADMIN);
    expect(accounts.rotate).toHaveBeenCalledWith(SA, ADMIN);
  });
});
