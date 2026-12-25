import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getTableColumns, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import {
  SERVICE_ACCOUNT_PERMISSIONS,
  type ServiceAccountPermission,
} from '../auth/permissions';
import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import type { ServiceAccountView } from '../service-accounts/service-accounts.dto';
import { AgentAccountService, scopesAfter } from './agent-account.service';
import { checkRedirect } from './redirects';
import { arrayRow, pgStandIn } from '../testing/pg-stand-in';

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
/** A person whose role is user alone: their agent reads only their nodes. */
const CAROL: GuardianPrincipal = {
  subject: 'carol-sub',
  username: 'carol',
  roles: [GuardianRole.User],
};
const actorOf = (who: GuardianPrincipal): Actor => ({
  subject: who.subject,
  username: who.username ?? null,
  sourceAddr: null,
});
const BASE = ['realms:read', 'nodes:read', 'telemetry:read'];
const HUNT_SCOPES = ['flow-records:read', 'findings:write'];
const ALL_REALMS = 'all' as ServiceAccountView['realmScope'];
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

describe('the agent’s scopes, around one its tasks do not explain', () => {
  it('keeps such a read while a task’s write comes and goes', () => {
    const on = scopesAfter(
      [
        ...BASE,
        'inventory:read',
        'flow-records:read',
        'findings:write',
        'node-control:read',
      ],
      { tasks: ['hunt'], block: false },
      { tasks: ['hunt'], block: true },
    );
    expect(on).toEqual(
      expect.arrayContaining(['node-control:read', 'node-control:write']),
    );
    const off = scopesAfter(
      on,
      { tasks: ['hunt'], block: true },
      { tasks: ['hunt'], block: false },
    );
    expect(off).toContain('node-control:read');
    expect(off).not.toContain('node-control:write');
  });
});

describe('where an AI client may send its owner back', () => {
  it('is stored, before its owner changes it, as the defaults shown before the agent is made', () => {
    const { redirectUris } = getTableColumns(schema.agentAccounts);
    const { sql } = new PgDialect().sqlToQuery(redirectUris.default as SQL);
    expect(sql).toBe(`'{${schema.DEFAULT_AGENT_REDIRECTS.join(',')}}'::text[]`);
    expect(sql).toBe(
      "'{https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback,https://chatgpt.com/connector_platform_oauth_redirect}'::text[]",
    );
  });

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

/** Realm access and `pg` as both describes below stand them in. */
let managerScope: 'all' | 'specific';
let memberships: { realmId: string; access: 'viewer' | 'operator' }[];
const pg = pgStandIn();
const { client, statements, answers } = pg;
const realmAccess = {
  isAdmin: (who: GuardianPrincipal) => who.roles.includes(GuardianRole.Admin),
  managerRealmScope: (who: GuardianPrincipal) =>
    Promise.resolve(
      who.roles.includes(GuardianRole.Admin) ? 'all' : managerScope,
    ),
  membershipsForSubject: () =>
    Promise.resolve(memberships.map((m) => ({ ...m, realmName: m.realmId }))),
  operatedRealmIds: (who: GuardianPrincipal) =>
    Promise.resolve(
      who.roles.includes(GuardianRole.Admin)
        ? null
        : !who.roles.includes(GuardianRole.Manager)
          ? []
          : managerScope === 'all'
            ? null
            : memberships
                .filter((m) => m.access === 'operator')
                .map((m) => m.realmId),
    ),
} as unknown as RealmAccessService;
/** The service in front of this stand-in for the service accounts. */
const serviceOver = (accounts: object) =>
  new AgentAccountService(
    drizzle({ client, schema } as never) as unknown as Database,
    accounts as unknown as ServiceAccountsService,
    realmAccess,
  );
/** The task rows written, as [task, enabled]. */
const taskWrites = () =>
  statements
    .filter((s) => /^insert into "agent_tasks"/.test(s.text))
    .map((s) => [s.values[1], s.values[2]]);
const resetShared = () => {
  pg.reset();
  managerScope = 'all';
  memberships = [];
};

/**
 * Each person's agent account, in front of stand-ins for the service accounts
 * it is made of, for realm access and for `pg`: what is created, widened,
 * narrowed and refused.
 */
describe('AgentAccountService', () => {
  /** Each service account as the store holds it now, by id. */
  let stored: Map<string, ServiceAccountView>;
  /** Whether guardian paused each, as the service accounts' own turn reads it. */
  let pausedIn: Map<string, boolean>;
  /** What an admin took off or gave each, as the service accounts’ own turn reads it. */
  let adminIn: Map<string, { withheld: string[]; granted: string[] }>;
  /** What each update wrote, worked out from the account as it stood. */
  let applied: Record<string, unknown>[];
  const rotate = jest.fn();
  const rotateIfImpl = (
    id: string,
    onlyIf: (current: ServiceAccountView) => boolean,
    actor: Actor,
  ) => {
    const current = stored.get(id)!;
    if (!onlyIf(current)) return Promise.resolve(null);
    return rotate(id, actor) as Promise<{
      id: string;
      clientId: string;
      clientSecret: string;
    }>;
  };
  const accounts = {
    create: jest.fn(),
    update: jest.fn(
      (
        id: string,
        change:
          | Record<string, unknown>
          | ((
              current: ServiceAccountView,
              paused: boolean,
              admin: { withheld: string[]; granted: string[] },
            ) => Record<string, unknown>),
      ) => {
        const current = stored.get(id)!;
        const body =
          typeof change === 'function'
            ? change(
                current,
                pausedIn.get(id) ?? false,
                adminIn.get(id) ?? { withheld: [], granted: [] },
              )
            : change;
        applied.push(body);
        const next = {
          ...current,
          ...(body.scopes ? { scopes: body.scopes } : {}),
          ...(body.realmScope ? { realmScope: body.realmScope } : {}),
          ...(body.realmIds ? { realmIds: body.realmIds } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        } as ServiceAccountView;
        stored.set(id, next);
        return Promise.resolve(next);
      },
    ),
    rotate,
    rotateIf: jest.fn(rotateIfImpl),
    revoke: jest.fn(),
    findOne: jest.fn(),
    findMany: jest.fn(),
    note: jest.fn(),
  };
  const service = () => serviceOver(accounts);
  /** The person's agent as the store holds it (none when `scopes` is null), and which tasks are on. */
  const linked = (
    who: GuardianPrincipal,
    scopes: string[] | null,
    on: schema.AgentTask[],
    {
      block = false,
      revoked = false,
      id = SA,
      enabled = true,
      expired = false,
      realmScope = ALL_REALMS,
      realmIds = [] as string[],
      paused = false,
      expiresAt = '2027-12-13T00:00:00.000Z',
      // The end guardian last gave it: the account's own, unless an admin moved it.
      endGiven = undefined as string | null | undefined,
      // What an admin took off it, and gave it, on Service accounts.
      withheld = [] as string[],
      granted = [] as string[],
    } = {},
  ) => {
    const given = endGiven === undefined ? expiresAt : endGiven;
    answers.push([
      /from "agent_accounts"/,
      scopes
        ? [
            arrayRow(schema.agentAccounts, {
              ownerSubject: who.subject,
              ownerName: who.username,
              serviceAccountId: id,
              blockNodes: block,
              pausedByTasks: paused,
              redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
              expiresAt: given === null ? null : new Date(given),
              withheldScopes: withheld,
              grantedScopes: granted,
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
    const view = {
      ...account(scopes, revoked, id),
      enabled,
      expired,
      expiresAt,
      realmScope,
      realmIds,
    };
    stored.set(id, view);
    pausedIn.set(id, paused);
    adminIn.set(id, { withheld, granted });
    accounts.findOne.mockResolvedValueOnce(view);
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
  const scopesOf = (call: number) => sorted(applied[call].scopes as string[]);
  const blockWrites = () =>
    statements
      .filter((s) => /^insert into "agent_accounts"/.test(s.text))
      .map((s) => s.values[3]);
  /** Each write of whether guardian paused the account, in order: a statement that sets it. */
  const pausedWrites = () =>
    statements
      .filter(
        (s) =>
          /"paused_by_tasks" = \$/.test(s.text) &&
          /^(insert|update)/.test(s.text),
      )
      .map((s) => {
        const at = /^update/.test(s.text)
          ? 0
          : s.text.split('"paused_by_tasks" =')[0].split('$').length - 1;
        return s.values[at] as boolean;
      });

  beforeEach(() => {
    resetShared();
    stored = new Map();
    pausedIn = new Map();
    adminIn = new Map();
    applied = [];
    for (const m of Object.values(accounts)) m.mockClear();
    for (const m of [
      accounts.create,
      accounts.rotate,
      accounts.rotateIf,
      accounts.revoke,
      accounts.findOne,
      accounts.findMany,
      accounts.note,
    ]) {
      m.mockReset();
    }
    accounts.rotateIf.mockImplementation(rotateIfImpl);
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
    const second = await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(second.clientSecret).toBeUndefined();
    expect(second.tasks).toEqual({ hunt: true, 'quantum-safety': true });
    expect(accounts.create).toHaveBeenCalledTimes(1);
    expect(accounts.update).toHaveBeenCalledWith(
      SA,
      expect.anything(),
      expect.anything(),
      'agent',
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

  it('gives a user an agent that hunts on their own nodes alone, and nothing more', async () => {
    linked(CAROL, null, []);
    made([...BASE, ...HUNT_SCOPES]);
    await service().turnOn(CAROL, 'hunt', {}, actorOf(CAROL));
    expect(createdWith(0)).toMatchObject({
      realmScope: 'owned-nodes',
      realmIds: [],
    });
    // The base reads its owner holds: no inventory, which is not a user's.
    expect(sorted(createdWith(0).scopes as string[])).toEqual(
      sorted([...BASE, ...HUNT_SCOPES]),
    );

    // No plan, no blocking, no realm of its own.
    linked(CAROL, null, []);
    await expect(
      service().turnOn(CAROL, 'quantum-safety', {}, actorOf(CAROL)),
    ).rejects.toThrow(/does not hold inventory:write/);
    linked(CAROL, null, []);
    await expect(
      service().turnOn(CAROL, 'hunt', { blockNodes: true }, actorOf(CAROL)),
    ).rejects.toThrow(/does not hold node-control:write/);
    for (const dto of [
      { realmScope: 'all' as const },
      { realmScope: 'specific' as const, realmIds: [REALM] },
    ]) {
      linked(CAROL, null, []);
      await expect(
        service().turnOn(CAROL, 'hunt', dto, actorOf(CAROL)),
      ).rejects.toThrow(/only your own nodes/);
    }
    expect(accounts.create).toHaveBeenCalledTimes(1);
  });

  it('never gives a user’s agent back a read their role lacks, turning a task or blocking off (S4)', async () => {
    // Carol's agent hunts, and drifted to hold inventory:read and blocking.
    linked(CAROL, [...BASE, 'inventory:read', ...HUNT_SCOPES], ['hunt'], {
      realmScope: 'owned-nodes' as ServiceAccountView['realmScope'],
    });
    await service().turnOff(CAROL, 'hunt', actorOf(CAROL));
    expect(scopesOf(0)).not.toContain('inventory:read');
    linked(CAROL, [...BASE, ...HUNT_SCOPES, 'node-control:write'], ['hunt'], {
      block: true,
    });
    await service().setBlock(CAROL, false, actorOf(CAROL));
    expect(scopesOf(1)).not.toContain('inventory:read');
    expect(scopesOf(1)).not.toContain('node-control:write');
  });

  it('keeps nothing its owner does not hold when a task comes on, whatever the account drifted to (S4)', async () => {
    linked(CAROL, [...BASE, 'endpoints:read', 'inventory:read'], [], {
      realmScope: 'owned-nodes' as ServiceAccountView['realmScope'],
    });
    await service().turnOn(CAROL, 'hunt', {}, actorOf(CAROL));
    expect(scopesOf(0)).toEqual(sorted([...BASE, ...HUNT_SCOPES]));
  });

  it('re-scopes an owned-nodes agent when its promoted owner turns a task on', async () => {
    linked(ALICE, [...BASE, ...HUNT_SCOPES], [], {
      realmScope: 'owned-nodes' as ServiceAccountView['realmScope'],
      enabled: false,
      paused: true,
    });
    await service().turnOn(ALICE, 'hunt', {}, actorOf(ALICE));
    expect(applied[0]).toMatchObject({
      realmScope: 'all',
      realmIds: [],
      enabled: true,
    });
  });

  it('gives a manager’s agent nothing a manager may not hand on: no PKI, endpoints or records (S1)', async () => {
    linked(ALICE, [...BASE, 'inventory:read', 'endpoints:read'], []);
    await service().turnOn(ALICE, 'hunt', {}, actorOf(ALICE));
    expect(scopesOf(0)).not.toContain('endpoints:read');
    const view = await (async () => {
      linked(ALICE, [...BASE, 'inventory:read', ...HUNT_SCOPES], ['hunt']);
      return service().view(ALICE);
    })();
    expect(
      view.mayHold.some((s) => /^(pki-|endpoints|audit-logs)/.test(s)),
    ).toBe(false);
  });

  it('makes no agent for one who is an auditor and a user both (S11)', async () => {
    const both: GuardianPrincipal = {
      ...CAROL,
      roles: [GuardianRole.User, GuardianRole.Auditor],
    };
    linked(both, null, []);
    await expect(
      service().turnOn(both, 'hunt', {}, actorOf(both)),
    ).rejects.toThrow(ForbiddenException);
    expect(accounts.create).not.toHaveBeenCalled();
  });

  it('turns back on no agent, nor blocking, for one who is an auditor and a user both (R2B-1)', async () => {
    const both: GuardianPrincipal = {
      ...CAROL,
      roles: [GuardianRole.User, GuardianRole.Auditor],
    };
    // The agent they had as a user alone, since disabled by followOwner.
    linked(both, [...BASE, 'flow-records:read', 'findings:write'], [], {
      realmScope: 'owned-nodes' as ServiceAccountView['realmScope'],
      enabled: false,
      paused: true,
    });
    await expect(
      service().turnOn(both, 'hunt', {}, actorOf(both)),
    ).rejects.toThrow(ForbiddenException);
    await expect(service().setBlock(both, true, actorOf(both))).rejects.toThrow(
      ForbiddenException,
    );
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

  it('turning one off removes only what it alone needed, and keeps a scope its tasks do not explain', async () => {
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

  it('keeps off a privilege an admin took off when a task that needs it is turned on', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      withheld: ['findings:write'],
    });
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(scopesOf(0)).toEqual(
      sorted([...BASE, 'inventory:write', 'flow-records:read']),
    );
  });

  it('keeps a privilege an admin gave when the task that needs it goes off', async () => {
    linked(
      ROOT,
      [...BASE, 'inventory:write', ...HUNT_SCOPES],
      ['hunt', 'quantum-safety'],
      { granted: ['findings:write'] },
    );
    await service().turnOff(ROOT, 'hunt', actorOf(ROOT));
    expect(scopesOf(0)).toEqual(
      sorted([...BASE, 'inventory:write', 'findings:write']),
    );
  });

  it('shows its owner which privileges an admin took off their agent', async () => {
    linked(ROOT, [...BASE, 'flow-records:read'], ['hunt'], {
      withheld: ['findings:write'],
    });
    expect((await service().view(ROOT)).withheld).toEqual(['findings:write']);
  });

  it('tells its owner which privileges they may give their agent: what their role holds', async () => {
    linked(ALICE, BASE, ['hunt']);
    const mayHold = (await service().view(ALICE)).mayHold;
    expect(mayHold).toContain('flow-records:read');
    expect(mayHold).toContain('findings:write');
    expect(mayHold).not.toContain('inventory:write');
    expect(mayHold).not.toContain('node-control:write');
    expect((await service().view(ROOT)).mayHold).toContain(
      'node-control:write',
    );
  });

  it('writes the task off before the account change, so an admin’s enable reads it off', async () => {
    const seen: unknown[][] = [];
    const update = accounts.update.getMockImplementation()!;
    accounts.update.mockImplementationOnce((id, change) => {
      seen.push(...taskWrites());
      return update(id, change);
    });
    linked(
      ROOT,
      [...BASE, 'inventory:read', 'flow-records:read', 'findings:write'],
      ['hunt'],
    );
    const view = await service().turnOff(ROOT, 'hunt', actorOf(ROOT));
    expect(seen).toEqual([['hunt', false]]);
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(view.pausedByTasks).toBe(true);
  });

  it('takes the task’s scopes off whatever its row says, so a retry after a failed account change finishes the job', async () => {
    // The hunt's row went off, and the account change after it failed: the
    // account still holds the hunt's scopes beside the plan's.
    linked(
      ROOT,
      [...BASE, 'inventory:write', ...HUNT_SCOPES],
      ['quantum-safety'],
    );
    await service().turnOff(ROOT, 'hunt', actorOf(ROOT));
    expect(scopesOf(0)).toEqual(sorted([...BASE, 'inventory:write']));
    expect(applied[0].enabled).toBeUndefined();
  });

  it('takes node-control:write off whatever the switch’s row says, so a retry finishes the job', async () => {
    // Blocking was switched on and its row never written: switching it off
    // takes the scope all the same.
    linked(
      ROOT,
      [...BASE, 'inventory:read', ...HUNT_SCOPES, 'node-control:write'],
      ['hunt'],
    );
    await service().setBlock(ROOT, false, actorOf(ROOT));
    expect(scopesOf(0)).toEqual(
      sorted([...BASE, 'inventory:read', ...HUNT_SCOPES]),
    );
  });

  it('never puts a scope back while narrowing: a turn-off or a block-off adds only the base reads', async () => {
    // Blocking was switched off and its row never written: the row says on,
    // the account holds no node-control:write. Turning a task off must not
    // give it back.
    linked(
      ROOT,
      [...BASE, 'inventory:write', ...HUNT_SCOPES],
      ['hunt', 'quantum-safety'],
      { block: true },
    );
    await service().turnOff(ROOT, 'hunt', actorOf(ROOT));
    expect(scopesOf(0)).toEqual(sorted([...BASE, 'inventory:write']));
  });

  it('a turn-off puts back the base read a write that goes stood for', async () => {
    // Quantum-safety off with the hunt still on: inventory:write goes and the
    // inventory:read it stood for comes back.
    linked(
      ROOT,
      [...BASE, 'inventory:write', ...HUNT_SCOPES],
      ['hunt', 'quantum-safety'],
    );
    await service().turnOff(ROOT, 'quantum-safety', actorOf(ROOT));
    expect(scopesOf(0)).toEqual(
      sorted([...BASE, 'inventory:read', ...HUNT_SCOPES]),
    );
  });

  it('switching blocking off puts back no task scope the account does not hold', async () => {
    // Defensive: no path leaves a task's row on without its scopes, but
    // should one drift so, switching blocking off does not widen it.
    linked(ROOT, [...BASE, 'inventory:read', 'node-control:write'], ['hunt'], {
      block: true,
    });
    await service().setBlock(ROOT, false, actorOf(ROOT));
    expect(scopesOf(0)).toEqual(sorted([...BASE, 'inventory:read']));
  });

  it('adds node-control:write only with the switch on, and takes it away again', async () => {
    const hunting = [
      ...BASE,
      'inventory:read',
      'flow-records:read',
      'findings:write',
    ];
    linked(ROOT, hunting, ['hunt']);
    await service().setBlock(ROOT, true, actorOf(ROOT));
    expect(scopesOf(0)).toContain('node-control:write');

    linked(ROOT, [...hunting, 'node-control:write'], ['hunt'], {
      block: true,
    });
    await service().setBlock(ROOT, false, actorOf(ROOT));
    expect(scopesOf(1)).not.toContain('node-control:write');
  });

  it('makes a new account when the person’s was revoked, starting fresh: no old task, no blocking unless asked', async () => {
    linked(
      ROOT,
      [...BASE, 'inventory:write', 'node-control:write'],
      ['quantum-safety'],
      { revoked: true, block: true },
    );
    made([], SA_2);
    const change = await service().turnOn(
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
    expect(sorted(createdWith(0).scopes as string[])).toEqual(
      sorted([
        ...BASE,
        'inventory:read',
        'flow-records:read',
        'findings:write',
      ]),
    );
    expect(change.tasks).toEqual({ hunt: true, 'quantum-safety': false });
    expect(change.blockNodes).toBe(false);
    expect(blockWrites()).toEqual([false]);
    expect(taskWrites()).toEqual(
      expect.arrayContaining([
        ['hunt', true],
        ['quantum-safety', false],
      ]),
    );
  });

  it('starts a remade agent with no admin choice about the revoked one', async () => {
    linked(ROOT, [...BASE, 'audit-logs:read'], ['hunt'], {
      revoked: true,
      withheld: ['flow-records:read'],
      granted: ['audit-logs:read'],
    });
    made([], SA_2);
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    const write = statements.find((x) =>
      /^insert into "agent_accounts"/.test(x.text),
    )!;
    // On the conflict's update: the person's row outlives the account it named.
    const setTo = (column: string) =>
      [...write.text.matchAll(new RegExp(`"${column}" = \\$(\\d+)`, 'g'))].map(
        (m) => write.values[Number(m[1]) - 1],
      );
    expect(setTo('withheld_scopes')).toEqual(['{}']);
    expect(setTo('granted_scopes')).toEqual(['{}']);
  });

  it('shows a revoked agent with every task off, as the next one starts', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      revoked: true,
      block: true,
    });
    await expect(service().view(ROOT)).resolves.toMatchObject({
      account: null,
      tasks: { hunt: false, 'quantum-safety': false },
      blockNodes: false,
    });
  });

  it('disables the account when its last task goes off, and enables it when one comes on again, saying which', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety']);
    const off = await service().turnOff(ROOT, 'quantum-safety', actorOf(ROOT));
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(off.pausedByTasks).toBe(true);
    // Guardian's pause is the service accounts' to record, in the same turn
    // as the disable (`ServiceAccountsService.update`), never a write after it.
    expect(pausedWrites()).toEqual([]);
    expect(accounts.update).toHaveBeenCalledWith(
      SA,
      expect.any(Function),
      actorOf(ROOT),
      'agent',
    );

    statements.length = 0;
    linked(ROOT, [...BASE], [], { enabled: false, paused: true });
    const on = await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[1]).toMatchObject({ enabled: true });
    expect(on.pausedByTasks).toBe(false);
  });

  it('enables only an account guardian paused as the service accounts’ turn finds it, not as read before', async () => {
    // Read as guardian's pause; an admin's disable then took the service
    // accounts' turn first, and that is what the change is worked out from.
    linked(ROOT, [...BASE], [], { enabled: false, paused: true });
    pausedIn.set(SA, false);
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[0].enabled).toBeUndefined();
  });

  it('tells the person whether guardian paused their agent’s account, or someone else disabled it', async () => {
    linked(ROOT, [...BASE], [], { enabled: false, paused: true });
    await expect(service().view(ROOT)).resolves.toMatchObject({
      pausedByTasks: true,
    });
    linked(ROOT, [...BASE], ['hunt'], { enabled: false, paused: false });
    await expect(service().view(ROOT)).resolves.toMatchObject({
      pausedByTasks: false,
    });
    // A revoked agent starts fresh.
    linked(ROOT, [...BASE], [], { revoked: true, paused: true });
    await expect(service().view(ROOT)).resolves.toMatchObject({
      pausedByTasks: false,
    });
  });

  it('never enables an account an admin disabled, whatever its tasks did since', async () => {
    // Disabled by an admin with a task on; every task then went off; one comes on.
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      enabled: false,
    });
    const off = await service().turnOff(ROOT, 'quantum-safety', actorOf(ROOT));
    expect(applied[0].enabled).toBeUndefined();
    // Told it is disabled, not paused: no task turned on enables it.
    expect(off.pausedByTasks).toBe(false);
    linked(ROOT, [...BASE], [], { enabled: false, paused: false });
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[1].enabled).toBeUndefined();
  });

  it('leaves an account an admin disabled alone while a task is still on', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      enabled: false,
    });
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[0].enabled).toBeUndefined();
    linked(
      ROOT,
      [...BASE, 'inventory:write', 'flow-records:read', 'findings:write'],
      ['quantum-safety', 'hunt'],
      { enabled: false },
    );
    await service().turnOff(ROOT, 'hunt', actorOf(ROOT));
    expect(applied[1].enabled).toBeUndefined();
  });

  /** The end each write of the person's agent row gave it, in order (undefined: left as it was). */
  const endWrites = () =>
    statements
      .filter((s) => /^insert into "agent_accounts"/.test(s.text))
      .map((s) => {
        const [columns, rest] = s.text.split(') values (');
        const at = columns
          .split(',')
          .findIndex((c) => c.includes('"expires_at"'));
        const param = /^\$(\d+)$/.exec(
          rest.split(')')[0].split(',')[at]?.trim() ?? '',
        );
        return param ? s.values[Number(param[1]) - 1] : undefined;
      });

  it('renews an expired account only with a new secret, shown once, so the old one stays dead', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expired: true,
    });
    accounts.rotate.mockResolvedValueOnce({
      id: SA,
      clientId: 'guardian-sa-0123456789ab',
      clientSecret: 'a-new-secret',
    });
    const out = await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[0]).toMatchObject({ expiresInDays: 365 });
    expect(accounts.rotate).toHaveBeenCalledWith(SA, actorOf(ROOT));
    // Rotated before it is valid again: a renewal that then fails leaves it
    // expired, and never brings the old secret back.
    expect(accounts.rotate.mock.invocationCallOrder[0]).toBeLessThan(
      accounts.update.mock.invocationCallOrder[0],
    );
    expect(out.clientSecret).toBe('a-new-secret');

    // Renewed and rotated, then the tasks could not be saved: the answer says
    // a new secret was made, and where to get one, never a bare error.
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expired: true,
    });
    accounts.rotate.mockResolvedValueOnce({
      id: SA,
      clientId: 'guardian-sa-0123456789ab',
      clientSecret: 'another-secret',
    });
    pg.failing = /^insert into "agent_accounts"/;
    await expect(
      service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT)),
    ).rejects.toThrow(
      "Your agent's account was renewed with a new secret, but the change could not be finished: rotate its secret on Setup for one to give your AI clients, and turn the task on again.",
    );

    // An admin set its end between the rotation and the renewal: rotated, not
    // renewed, and the answer says only what was done.
    pg.reset();
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expired: true,
    });
    accounts.rotate.mockImplementationOnce(() => {
      stored.set(SA, {
        ...stored.get(SA)!,
        expiresAt: '2026-01-01T00:00:00.000Z',
      });
      return Promise.resolve({
        id: SA,
        clientId: 'guardian-sa-0123456789ab',
        clientSecret: 'a-third-secret',
      });
    });
    pg.failing = /^insert into "agent_accounts"/;
    await expect(
      service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT)),
    ).rejects.toThrow(
      "Your agent's account was given a new secret, but the change could not be finished: rotate its secret on Setup for one to give your AI clients, and turn the task on again.",
    );
    expect(applied.at(-1)!.expiresInDays).toBeUndefined();

    // Rotated, then accounts.update itself throws: the owner must still be
    // warned that a new secret was already created and directed to Setup.
    pg.reset();
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expired: true,
    });
    accounts.rotate.mockResolvedValueOnce({
      id: SA,
      clientId: 'guardian-sa-0123456789ab',
      clientSecret: 'lost-secret',
    });
    accounts.update.mockRejectedValueOnce(new Error('keycloak down'));
    await expect(
      service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT)),
    ).rejects.toThrow(
      "Your agent's account was given a new secret, but the change could not be finished: rotate its secret on Setup for one to give your AI clients, and turn the task on again.",
    );
  });

  it('does not rotate or renew when an admin extends expiresAt between find() and rotate', async () => {
    const expiredAt = '2026-01-01T00:00:00.000Z';
    const extendedAt = new Date(
      Date.now() + 180 * 24 * 60 * 60 * 1000,
    ).toISOString();
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expired: true,
      expiresAt: expiredAt,
    });
    const svc = service();
    const found = await svc.find(ROOT.subject);
    // Admin PATCH /service-accounts/:id extends expiresAt into the future
    // between find() and rotate entering ServiceAccountsService.changes.
    stored.set(SA, {
      ...stored.get(SA)!,
      expired: false,
      expiresAt: extendedAt,
    });
    jest.spyOn(svc, 'find').mockResolvedValueOnce(found);
    accounts.rotate.mockResolvedValueOnce({
      id: SA,
      clientId: 'guardian-sa-0123456789ab',
      clientSecret: 'should-not-have-rotated',
    });

    const out = await svc.turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(accounts.rotate).not.toHaveBeenCalled();
    expect(out.clientSecret).toBeUndefined();
    expect(applied[0].expiresInDays).toBeUndefined();
    expect(out.expiryByAdmin).toBe(true);
  });

  it('renews an end guardian gave, leaving its record to the service accounts’ turn; never one an admin set', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const soon = new Date(Date.now() + 10 * DAY).toISOString();
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expiresAt: soon,
    });
    accounts.update.mockImplementationOnce((id: string, change: unknown) => {
      const current = stored.get(id)!;
      applied.push(
        (change as (c: ServiceAccountView, p: boolean) => object)(
          current,
          false,
        ) as Record<string, unknown>,
      );
      return Promise.resolve({
        ...current,
        expiresAt: '2027-12-23T00:00:00.000Z',
      });
    });
    const renewed = await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[0]).toMatchObject({ expiresInDays: 365 });
    expect(renewed.expiryByAdmin).toBe(false);
    // Kept as the end guardian gave by the renewal's own turn
    // (`ServiceAccountsService.update`), never by a write apart from it.
    expect(endWrites()).not.toContain('2027-12-23T00:00:00.000Z');

    // An admin moved its end on Service accounts: it is theirs, expired or near.
    for (const expired of [false, true]) {
      linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
        expiresAt: soon,
        expired,
        endGiven: '2027-12-13T00:00:00.000Z',
      });
      const out = await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
      expect(applied.at(-1)!.expiresInDays).toBeUndefined();
      expect(out.clientSecret).toBeUndefined();
      expect(out.expiryByAdmin).toBe(true);
    }
    expect(accounts.rotate).not.toHaveBeenCalled();
  });

  it('says whose the end is when it reads the agent, an end from before guardian kept one taken as its own', async () => {
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      endGiven: '2027-01-01T00:00:00.000Z',
    });
    expect((await service().view(ROOT)).expiryByAdmin).toBe(true);
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      endGiven: null,
    });
    expect((await service().view(ROOT)).expiryByAdmin).toBe(false);
  });

  it('renews an account expiring within 30 days when its owner turns a task on, and not one with longer left', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expiresAt: new Date(Date.now() + 10 * DAY).toISOString(),
    });
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[0]).toMatchObject({ expiresInDays: 365 });

    linked(ROOT, [...BASE, 'inventory:write'], ['quantum-safety'], {
      expiresAt: new Date(Date.now() + 40 * DAY).toISOString(),
    });
    await service().turnOn(ROOT, 'hunt', {}, actorOf(ROOT));
    expect(applied[1].expiresInDays).toBeUndefined();
    // Not expired: its secret still works, so none is made.
    expect(accounts.rotate).not.toHaveBeenCalled();
  });

  it('lets an owner whose role has narrowed take blocking away', async () => {
    // Was an admin with Discover's task and blocking on; now a manager.
    linked(
      ALICE,
      [...BASE, 'inventory:write', 'node-control:write'],
      ['quantum-safety'],
      { block: true },
    );
    await service().setBlock(ALICE, false, actorOf(ALICE));
    expect(scopesOf(0)).not.toContain('node-control:write');
  });

  it('refuses realms named without "specific", and a name once the account is made', async () => {
    await expect(
      service().turnOn(ROOT, 'hunt', { realmIds: [REALM] }, actorOf(ROOT)),
    ).rejects.toThrow(/realmScope/);
    linked(ROOT, [...BASE], ['quantum-safety']);
    await expect(
      service().turnOn(ROOT, 'hunt', { name: 'renamed' }, actorOf(ROOT)),
    ).rejects.toThrow(BadRequestException);
    expect(accounts.create).not.toHaveBeenCalled();
    expect(accounts.update).not.toHaveBeenCalled();
  });

  it('keeps a scoped manager’s agent to the realms they still operate when a task is turned on again', async () => {
    managerScope = 'specific';
    memberships = [{ realmId: REALM, access: 'operator' }];
    linked(
      ALICE,
      [...BASE, 'inventory:read', 'flow-records:read', 'findings:write'],
      [],
      {
        enabled: false,
        realmScope: 'specific',
        realmIds: [REALM, OTHER],
      },
    );
    await service().turnOn(ALICE, 'hunt', {}, actorOf(ALICE));
    expect(applied[0]).toMatchObject({
      realmScope: 'specific',
      realmIds: [REALM],
    });

    // None of its realms left: it takes those the manager operates now.
    memberships = [{ realmId: OTHER, access: 'operator' }];
    linked(
      ALICE,
      [...BASE, 'inventory:read', 'flow-records:read', 'findings:write'],
      [],
      {
        enabled: false,
        realmScope: 'specific',
        realmIds: [REALM],
        paused: true,
      },
    );
    await service().turnOn(ALICE, 'hunt', {}, actorOf(ALICE));
    expect(applied[1]).toMatchObject({
      realmScope: 'specific',
      realmIds: [OTHER],
      enabled: true,
    });
  });

  it('takes back an account it made when linking it to the person fails', async () => {
    linked(ROOT, null, []);
    made([...BASE, 'inventory:write']);
    pg.failing = /^insert into "agent_accounts"/;
    accounts.revoke.mockResolvedValueOnce(undefined);
    await expect(
      service().turnOn(ROOT, 'quantum-safety', {}, actorOf(ROOT)),
    ).rejects.toThrow();
    expect(accounts.revoke).toHaveBeenCalledWith(SA, actorOf(ROOT));
  });

  it('gives a second person whose name comes out the same an account of their own', async () => {
    linked(ROOT, null, []);
    accounts.create.mockRejectedValueOnce(
      new ConflictException(
        'An active service account named "agent-root" already exists.',
      ),
    );
    made([...BASE, 'inventory:write']);
    await service().turnOn(ROOT, 'quantum-safety', {}, actorOf(ROOT));
    expect(accounts.create).toHaveBeenCalledTimes(2);
    expect(createdWith(0).name).toBe('agent-root');
    expect(createdWith(1).name).toMatch(/^agent-root-[0-9a-f]{4}$/);
  });

  it('makes one account when two tasks are turned on at once', async () => {
    const row = () =>
      accounts.create.mock.calls.length === 0
        ? []
        : [
            arrayRow(schema.agentAccounts, {
              ownerSubject: ROOT.subject,
              ownerName: ROOT.username,
              serviceAccountId: SA,
              blockNodes: false,
              pausedByTasks: false,
              redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
              withheldScopes: [],
              grantedScopes: [],
              updatedAt: new Date(),
            }),
          ];
    answers.push(
      [/from "agent_accounts"/, row],
      [/from "agent_accounts"/, row],
    );
    answers.push([
      /from "agent_tasks"/,
      () => [
        arrayRow(schema.agentTasks, {
          ownerSubject: ROOT.subject,
          task: 'hunt',
          enabled: true,
          cadenceMinutes: 60,
          updatedAt: new Date(),
        }),
      ],
    ]);
    made([...BASE, 'inventory:read', 'flow-records:read', 'findings:write']);
    stored.set(
      SA,
      account([
        ...BASE,
        'inventory:read',
        'flow-records:read',
        'findings:write',
      ]),
    );
    accounts.findOne.mockResolvedValueOnce(stored.get(SA));
    const svc = service();
    await Promise.all([
      svc.turnOn(ROOT, 'hunt', {}, actorOf(ROOT)),
      svc.turnOn(ROOT, 'quantum-safety', {}, actorOf(ROOT)),
    ]);
    expect(accounts.create).toHaveBeenCalledTimes(1);
    expect(accounts.update).toHaveBeenCalledTimes(1);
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

  it('lets its owner change their own agent’s account as an admin would, within what they hold', async () => {
    linked(ROOT, null, []);
    await expect(
      service().change(ROOT, { enabled: false }, actorOf(ROOT)),
    ).rejects.toThrow(NotFoundException);
    linked(ROOT, [...BASE, 'flow-records:read', 'findings:write'], ['hunt']);
    linked(ROOT, [...BASE, 'flow-records:read', 'findings:write'], ['hunt']);
    await service().change(
      ROOT,
      {
        scopes: [...BASE, 'findings:write'] as ServiceAccountPermission[],
        description: 'mine',
      },
      actorOf(ROOT),
    );
    const [id, body, actor, from, options] = accounts.update.mock.calls.at(
      -1,
    )! as unknown as [
      string,
      unknown,
      unknown,
      string,
      { ownerRoles: (s: string) => Promise<string[]> },
    ];
    expect([id, body, actor, from]).toEqual([
      SA,
      { scopes: [...BASE, 'findings:write'], description: 'mine' },
      actorOf(ROOT),
      'owner',
    ]);
    // Capped by what they hold: their own roles, from their token.
    await expect(options.ownerRoles(ROOT.subject)).resolves.toEqual(ROOT.roles);
  });

  it('lets its owner revoke their own agent’s account', async () => {
    linked(ROOT, null, []);
    await expect(service().revoke(ROOT, actorOf(ROOT))).rejects.toThrow(
      NotFoundException,
    );
    linked(ROOT, [...BASE], ['hunt']);
    linked(ROOT, [...BASE], ['hunt'], { revoked: true });
    await service().revoke(ROOT, actorOf(ROOT));
    expect(accounts.revoke).toHaveBeenCalledWith(SA, actorOf(ROOT));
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
      expiryByAdmin: false,
      pausedByTasks: false,
      redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
      withheld: [],
      mayHold: [...SERVICE_ACCOUNT_PERMISSIONS],
    });
  });

  it('keeps each person’s schedule and return addresses on their own agent', async () => {
    linked(ALICE, [...BASE], ['hunt']);
    await service().setCadence(ALICE, 'hunt', 15, actorOf(ALICE));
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
      service().setRedirects(
        ALICE,
        ['http://localhost:33418/callback', 'http://localhost:33418/callback'],
        actorOf(ALICE),
      ),
    ).resolves.toEqual(['http://localhost:33418/callback']);
    const update = statements.find((s) =>
      /^update "agent_accounts"/.test(s.text),
    )!;
    expect(update.text).toMatch(
      /where "agent_accounts"."owner_subject" = \$\d+/,
    );
    expect(update.values).toContain('alice-sub');

    linked(ROOT, null, []);
    await expect(
      service().setCadence(ROOT, 'hunt', 15, actorOf(ROOT)),
    ).rejects.toThrow(NotFoundException);
  });

  it('records a change of schedule or of return addresses in the account’s events', async () => {
    linked(ALICE, [...BASE], ['hunt']);
    await service().setCadence(ALICE, 'hunt', 15, actorOf(ALICE));
    linked(ALICE, [...BASE], ['hunt']);
    await service().setRedirects(
      ALICE,
      ['http://localhost:33418/callback'],
      actorOf(ALICE),
    );
    expect(accounts.note.mock.calls).toEqual([
      [SA, 'updated', actorOf(ALICE), { task: 'hunt', cadenceMinutes: 15 }],
      [
        SA,
        'updated',
        actorOf(ALICE),
        { redirectUris: ['http://localhost:33418/callback'] },
      ],
    ]);

    // Concurrency: setCadence and setRedirects wait behind an in-flight turnOn
    // that replaces SA with SA_2, so accounts.note records against SA_2.
    for (const op of ['setCadence', 'setRedirects'] as const) {
      accounts.note.mockClear();
      pg.reset();
      let currentSa = SA;
      let releaseCreate!: () => void;
      const createStarted = new Promise<void>((res) => {
        accounts.create.mockImplementationOnce(async () => {
          res();
          await new Promise<void>((r) => {
            releaseCreate = r;
          });
          currentSa = SA_2;
          return {
            serviceAccount: account([...BASE, 'inventory:write'], false, SA_2),
            clientSecret: 'new-secret',
            mcpUrl: 'https://guardian.example.gov/mcp',
            tokenUrl: 'https://guardian.example.gov/token',
          };
        });
      });
      const accountRow = () => [
        arrayRow(schema.agentAccounts, {
          ownerSubject: ALICE.subject,
          ownerName: ALICE.username,
          serviceAccountId: currentSa,
          blockNodes: false,
          pausedByTasks: false,
          redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
          expiresAt: new Date('2027-12-13T00:00:00.000Z'),
          withheldScopes: [],
          grantedScopes: [],
          updatedAt: new Date(),
        }),
      ];
      // Two reads: one for turnOn, one for setCadence/setRedirects.
      answers.push(
        [/from "agent_accounts"/, accountRow],
        [/from "agent_accounts"/, accountRow],
        [/from "agent_tasks"/, []],
        [/from "agent_tasks"/, []],
      );
      let turnOnReads = 0;
      accounts.findOne.mockImplementation((id: string) => {
        // First read (inside turnOn) sees revoked SA; subsequent reads see live account.
        if (id === SA && turnOnReads++ === 0) {
          return Promise.resolve(account([...BASE], true, SA));
        }
        return Promise.resolve(account([...BASE], false, id));
      });

      const svc = service();
      const turningOn = svc.turnOn(ALICE, 'hunt', {}, actorOf(ALICE));
      await Promise.race([
        createStarted,
        turningOn.then(() => {
          throw new Error('turnOn finished before create started');
        }),
      ]);

      const updating =
        op === 'setCadence'
          ? svc.setCadence(ALICE, 'hunt', 15, actorOf(ALICE))
          : svc.setRedirects(
              ALICE,
              ['http://localhost:33418/callback'],
              actorOf(ALICE),
            );

      await Promise.resolve();
      await Promise.resolve();
      releaseCreate();
      await Promise.all([turningOn, updating]);

      expect(accounts.note).toHaveBeenCalledTimes(1);
      expect((accounts.note.mock.calls[0] as unknown[])[0]).toBe(SA_2);
    }
  });

  it('reads every agent in two queries and one read of their accounts', async () => {
    const own = (who: GuardianPrincipal, id: string) =>
      arrayRow(schema.agentAccounts, {
        ownerSubject: who.subject,
        ownerName: who.username,
        serviceAccountId: id,
        blockNodes: false,
        pausedByTasks: false,
        redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
        withheldScopes: [],
        grantedScopes: [],
        updatedAt: new Date(),
      });
    answers.push(
      [/from "agent_accounts"/, [own(ROOT, SA), own(ALICE, SA_2)]],
      [
        /from "agent_tasks"/,
        [
          arrayRow(schema.agentTasks, {
            ownerSubject: ALICE.subject,
            task: 'hunt',
            enabled: true,
            cadenceMinutes: 30,
            updatedAt: new Date(),
          }),
        ],
      ],
    );
    accounts.findMany.mockResolvedValueOnce([
      account([...BASE], false, SA),
      account([...BASE], true, SA_2),
    ]);
    const all = await service().all();
    expect(all.map((a) => [a.ownerSubject, a.account?.id ?? null])).toEqual([
      ['root-sub', SA],
      ['alice-sub', null],
    ]);
    expect(all[1].tasks.hunt).toEqual({ enabled: true, cadenceMinutes: 30 });
    expect(statements).toHaveLength(2);
    expect(accounts.findOne).not.toHaveBeenCalled();
  });
});

/**
 * An agent follows its owner: when what the person holds changes (their role,
 * their realms, their account), their agent comes down to it in the same
 * change, or is disabled when nothing is left.
 */
describe('AgentAccountService.followOwner', () => {
  let current: ServiceAccountView;
  let applied: Record<string, unknown>[];
  const accounts = {
    findOne: jest.fn(() => Promise.resolve(current)),
    update: jest.fn(
      (
        _id: string,
        change: (
          c: ServiceAccountView,
          paused: boolean,
          admin: { withheld: string[]; granted: string[] },
        ) => Record<string, unknown>,
      ) => {
        const body =
          typeof change === 'function'
            ? change(current, false, { withheld, granted: [] })
            : change;
        applied.push(body);
        return Promise.resolve(current);
      },
    ),
  };
  const service = () => serviceOver(accounts);
  const ADMIN_ACTOR = actorOf(ROOT);
  /** What an admin took off Alice's agent on Service accounts. */
  let withheld: string[] = [];
  /** Alice's agent: these tasks on, these scopes, these realms. */
  const agent = (
    on: schema.AgentTask[],
    scopes: string[],
    {
      block = false,
      realmScope = ALL_REALMS,
      realmIds = [] as string[],
      enabled = true,
      revoked = false,
    } = {},
  ) => {
    answers.push(
      [
        /from "agent_accounts"/,
        [
          arrayRow(schema.agentAccounts, {
            ownerSubject: ALICE.subject,
            ownerName: ALICE.username,
            serviceAccountId: SA,
            blockNodes: block,
            pausedByTasks: false,
            redirectUris: [...schema.DEFAULT_AGENT_REDIRECTS],
            withheldScopes: withheld,
            grantedScopes: [],
            updatedAt: new Date(),
          }),
        ],
      ],
      [
        /from "agent_tasks"/,
        on.map((task) =>
          arrayRow(schema.agentTasks, {
            ownerSubject: ALICE.subject,
            task,
            enabled: true,
            cadenceMinutes: 60,
            updatedAt: new Date(),
          }),
        ),
      ],
    );
    current = {
      ...account(scopes, revoked),
      realmScope,
      realmIds,
      enabled,
    };
  };
  const blockWrites = () =>
    statements
      .filter((s) => /^update "agent_accounts"/.test(s.text))
      .map((s) => s.values[0]);
  const HUNT = ['flow-records:read', 'findings:write'];

  beforeEach(() => {
    resetShared();
    applied = [];
    withheld = [];
    accounts.update.mockClear();
  });

  it('never puts back a privilege an admin took off, a base read included', async () => {
    withheld = ['telemetry:read'];
    agent(['hunt'], ['realms:read', 'nodes:read', 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied).toEqual([]);

    // Left nothing to do, it keeps it off on the disabled account too.
    agent(['hunt'], ['realms:read', 'nodes:read', 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    expect(applied[0].scopes).not.toContain('telemetry:read');
  });

  it('takes Discover’s task and blocking from an admin made a manager, and keeps the hunt', async () => {
    agent(
      ['hunt', 'quantum-safety'],
      [...BASE, 'inventory:write', ...HUNT, 'node-control:write'],
      { block: true },
    );
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read', ...HUNT]),
    );
    expect(applied[0].enabled).toBeUndefined();
    expect(taskWrites()).toEqual([['quantum-safety', false]]);
    expect(blockWrites()).toEqual([false]);
    expect(accounts.update).toHaveBeenCalledWith(
      SA,
      expect.any(Function),
      ADMIN_ACTOR,
      'agent',
    );
  });

  it('brings a manager made a user down to their own nodes, still hunting', async () => {
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.User] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({
      realmScope: 'owned-nodes',
      realmIds: [],
    });
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, ...HUNT]),
    );
    expect(applied[0].enabled).toBeUndefined();
    expect(taskWrites()).toEqual([]);

    // Hour after hour, a user's agent so bounded is left alone.
    applied = [];
    agent(['hunt'], [...BASE, ...HUNT], { realmScope: 'owned-nodes' });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.User] },
      ADMIN_ACTOR,
    );
    expect(applied).toEqual([]);

    // Made an all-realms manager again, it is never widened past its owner's nodes.
    agent(['hunt'], [...BASE, ...HUNT], { realmScope: 'owned-nodes' });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied).toEqual([]);

    // Made a specific-scoped manager: an owned-nodes agent would still reach
    // nodes in realms the manager gets 404 on, so followOwner pauses it.
    managerScope = 'specific';
    memberships = [{ realmId: OTHER, access: 'operator' }];
    agent(['hunt'], [...BASE, ...HUNT], { realmScope: 'owned-nodes' });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(applied[0].realmScope).toBeUndefined();
    expect(taskWrites()).toEqual([['hunt', false]]);

    // Narrowed to a specific-scoped manager: an own-created agent is paused,
    // never widened to every realm the manager operates.
    applied = [];
    agent(['hunt'], [...BASE, ...HUNT], { realmScope: 'own-created' });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(applied[0].realmScope).toBeUndefined();
  });

  it('disables the agent of a person left with no role, disabled or deleted, and turns its tasks off', async () => {
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(taskWrites()).toEqual([['hunt', false]]);
    // Guardian's own pause rides on the disable, in the service accounts'
    // turn (`ServiceAccountsService.update`), never in a write after it.
    expect(accounts.update).toHaveBeenCalledWith(
      SA,
      expect.any(Function),
      ADMIN_ACTOR,
      'agent',
    );
    expect(statements.some((s) => /"paused_by_tasks" = \$/.test(s.text))).toBe(
      false,
    );

    statements.length = 0;
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Auditor] },
      ADMIN_ACTOR,
    );
    expect(applied[1]).toMatchObject({ enabled: false });
  });

  it('narrows a scoped manager’s agent to the realms they still operate', async () => {
    managerScope = 'specific';
    memberships = [
      { realmId: REALM, access: 'operator' },
      { realmId: OTHER, access: 'viewer' },
    ];
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT], {
      realmScope: 'specific',
      realmIds: [REALM, OTHER],
    });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({
      realmScope: 'specific',
      realmIds: [REALM],
    });
    expect(applied[0].enabled).toBeUndefined();
    expect(taskWrites()).toEqual([]);
  });

  it('gives an agent of every realm only the realms its owner operates once they are limited to some', async () => {
    managerScope = 'specific';
    memberships = [{ realmId: OTHER, access: 'operator' }];
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({
      realmScope: 'specific',
      realmIds: [OTHER],
    });
  });

  it('disables the agent once its owner operates none of its realms', async () => {
    managerScope = 'specific';
    memberships = [{ realmId: OTHER, access: 'viewer' }];
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT], {
      realmScope: 'specific',
      realmIds: [REALM],
    });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(applied[0].realmIds).toBeUndefined();
    expect(taskWrites()).toEqual([['hunt', false]]);
  });

  it('changes nothing when the owner still holds all of it, has no agent, or its account is gone', async () => {
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    await service().followOwner(
      { subject: 'nobody', roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT], { revoked: true });
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    expect(accounts.update).not.toHaveBeenCalled();
    expect(taskWrites()).toEqual([]);
  });

  it('takes back what no task explains from an agent left enabled with every task off, and leaves it enabled', async () => {
    // A turn-on that failed half way, or its owner's or an admin's enable:
    // either may enable it whatever its tasks (`ServiceAccountsService`).
    agent([], [...BASE, 'inventory:read', ...HUNT], { enabled: true });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0].enabled).toBeUndefined();
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read']),
    );

    // Its owner left nothing: disabled.
    agent([], [...BASE, 'inventory:read'], { enabled: true });
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    expect(applied[1]).toMatchObject({ enabled: false });
  });

  it('keeps the base reads on the disabled agent of a person left nothing, as a service account holds at least one scope', async () => {
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read']),
    );
    // A user keeps only the reads their role holds, and the hunt, which is
    // theirs on their own nodes (Q8 A).
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.User] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[1].scopes as string[])).toEqual(
      sorted([...BASE, ...HUNT]),
    );
    expect(applied[1].enabled).toBeUndefined();
  });

  it('disables, never leaves enabled, an agent left nothing its owner holds (S5)', async () => {
    // An admin took off every base read a user holds: nothing is left that
    // is theirs, so it goes down rather than keep a read they lack.
    withheld = ['realms:read', 'nodes:read', 'telemetry:read'];
    agent([], [...BASE], {
      realmScope: 'owned-nodes' as ServiceAccountView['realmScope'],
    });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.User] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
  });

  it('disables the agent of one who is an auditor and a user both (S11)', async () => {
    agent(['hunt'], [...BASE, ...HUNT], {
      realmScope: 'owned-nodes' as ServiceAccountView['realmScope'],
    });
    await service().followOwner(
      {
        subject: ALICE.subject,
        roles: [GuardianRole.User, GuardianRole.Auditor],
      },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
  });

  it('takes PKI, endpoints and records off a manager’s agent, which a manager may not hand on (S1)', async () => {
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT, 'endpoints:read']);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(applied[0].scopes).not.toContain('endpoints:read');
  });

  it('changes nothing, hour after hour, of an agent already brought down', async () => {
    // A person left nothing, their agent disabled with the base reads.
    agent([], [...BASE, 'inventory:read'], { enabled: false });
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    // An owner who operates none of its realms any more.
    managerScope = 'specific';
    memberships = [{ realmId: OTHER, access: 'viewer' }];
    agent([], [...BASE, 'inventory:read'], {
      enabled: false,
      realmScope: 'specific',
      realmIds: [REALM],
    });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(accounts.update).not.toHaveBeenCalled();
  });

  it('asks for its owner’s roles only when they have a live agent, in its own turn', async () => {
    const roles = jest.fn(() => Promise.resolve([GuardianRole.Manager]));
    await service().followOwner({ subject: 'nobody', roles }, ADMIN_ACTOR);
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT], { revoked: true });
    await service().followOwner({ subject: ALICE.subject, roles }, ADMIN_ACTOR);
    expect(roles).not.toHaveBeenCalled();

    agent(['hunt', 'quantum-safety'], [...BASE, 'inventory:write', ...HUNT]);
    await service().followOwner({ subject: ALICE.subject, roles }, ADMIN_ACTOR);
    expect(roles).toHaveBeenCalledTimes(1);
    // Followed with what it answered: a manager holds no plan.
    expect(taskWrites()).toEqual([['quantum-safety', false]]);

    // In its own turn: while Keycloak is still answering, another follow of
    // the same person waits, and reads their agent only after this one ends.
    statements.length = 0;
    const reads = () =>
      statements.filter((s) => /from "agent_accounts"/.test(s.text)).length;
    let answer!: (r: GuardianRole[]) => void;
    const slow = jest.fn(
      () => new Promise<GuardianRole[]>((done) => (answer = done)),
    );
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    const svc = service();
    const first = svc.followOwner(
      { subject: ALICE.subject, roles: slow },
      ADMIN_ACTOR,
    );
    const second = svc.followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    await new Promise((r) => setImmediate(r));
    expect(slow).toHaveBeenCalledTimes(1);
    expect(reads()).toBe(1);
    answer([GuardianRole.Manager]);
    await Promise.all([first, second]);
    expect(reads()).toBe(2);
  });

  it('never widens: a task’s or blocking’s scope the agent does not hold stays off', async () => {
    // The hunt's scopes went with a turn-off whose task write was lost.
    agent(['hunt'], [...BASE, 'inventory:read']);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    // Blocking went off, and the switch's write was lost.
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT], { block: true });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Admin] },
      ADMIN_ACTOR,
    );
    expect(accounts.update).not.toHaveBeenCalled();
    expect(taskWrites()).toEqual([]);
    expect(blockWrites()).toEqual([]);
  });

  it('never widens on a write made for another reason: a task’s or blocking’s scope the agent does not hold stays off', async () => {
    // The plan's write goes (a manager holds none); the hunt's scopes, which
    // its row says are on and the account lacks, stay off.
    agent(['hunt'], [...BASE, 'inventory:read', 'inventory:write']);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read']),
    );
    // The plan's scope goes (its row is off); blocking, which its row says is
    // on and the account lacks, stays off.
    agent(['hunt'], [...BASE, 'inventory:write', ...HUNT], { block: true });
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Admin] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[1].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read', ...HUNT]),
    );
    expect(blockWrites()).toEqual([]);
  });

  it('takes back blocking’s scope its row says is off', async () => {
    // Blocking was switched on, and the switch's row never written.
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT, 'node-control:write']);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Admin] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read', ...HUNT]),
    );
    expect(applied[0].enabled).toBeUndefined();
    expect(blockWrites()).toEqual([]);
  });

  it('takes back a task’s scope its task row says is off, and keeps one no task explains', async () => {
    // The hunt was turned off and its row written, and the account change
    // after it failed: the hourly follow narrows it.
    agent(
      ['quantum-safety'],
      [...BASE, 'inventory:write', ...HUNT, 'pki-certificates:read'],
    );
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Admin] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:write', 'pki-certificates:read']),
    );
    expect(applied[0].enabled).toBeUndefined();
  });

  it('writes the tasks it turns off before the account change, so an admin’s enable reads them off', async () => {
    const seen: unknown[][] = [];
    const update = accounts.update.getMockImplementation()!;
    accounts.update.mockImplementationOnce((id, change) => {
      seen.push(...taskWrites());
      return update(id, change);
    });
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [] },
      ADMIN_ACTOR,
    );
    expect(applied[0]).toMatchObject({ enabled: false });
    expect(seen).toEqual([['hunt', false]]);
  });

  it('reads an admin’s realms as an admin’s, whatever a manager’s scope row left behind', async () => {
    // Made admin by the agency IdP: their old row and memberships stay.
    managerScope = 'specific';
    memberships = [{ realmId: REALM, access: 'viewer' }];
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT]);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Admin] },
      ADMIN_ACTOR,
    );
    expect(accounts.update).not.toHaveBeenCalled();
  });

  it('never leaves the agent a scope its owner’s role lacks, one its tasks do not explain included', async () => {
    agent(['hunt'], [...BASE, 'inventory:read', ...HUNT, 'inventory:write']);
    await service().followOwner(
      { subject: ALICE.subject, roles: [GuardianRole.Manager] },
      ADMIN_ACTOR,
    );
    expect(sorted(applied[0].scopes as string[])).toEqual(
      sorted([...BASE, 'inventory:read', ...HUNT]),
    );
    expect(applied[0].enabled).toBeUndefined();
  });
});
