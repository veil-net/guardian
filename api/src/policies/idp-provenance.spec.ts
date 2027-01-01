import { PgDialect } from 'drizzle-orm/pg-core';

import type { Database } from '../database/database.module';
import {
  idpConnectors,
  idpPolicyMappings,
  type IdpMappingTargetKind,
  type RealmPolicyRow,
} from '../database/schema';
import {
  extractIdpMappingPrefixes,
  resolveIdpProvenance,
} from './idp-provenance';

const REALM_A = '11111111-1111-4111-8111-111111111111';
const REALM_B = '22222222-2222-4222-8222-222222222222';
const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const MAP_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const MAP_C = 'cccccccc-3333-4333-8333-333333333333';
const MAP_OTHER_REALM = 'aaaaaaaa-9999-4999-8999-999999999999';
const MAP_OTHER_KIND = 'aaaaaaaa-8888-4888-8888-888888888888';
const MAP_OTHER_KEY = 'aaaaaaaa-7777-4777-8777-777777777777';

interface JoinedMappingRow {
  id: string;
  realmId: string;
  targetKind: IdpMappingTargetKind;
  targetKey: string;
  groupName: string;
  connectorName: string;
}

function makePolicyRow(
  overrides: Partial<RealmPolicyRow> &
    Pick<RealmPolicyRow, 'id' | 'kind' | 'targetKey' | 'spec'>,
): RealmPolicyRow {
  const now = new Date('2027-01-01T00:00:00.000Z');
  return {
    realmId: REALM_A,
    name: 'Policy',
    targetSecondary: '',
    targetNodeId: null,
    status: 'active',
    notAfter: null,
    publishedAt: now,
    reached: 1,
    sourceIdpRuleId: null,
    createdBySubject: 'sub-1',
    createdByUsername: 'alice',
    createdAt: now,
    updatedBySubject: 'sub-1',
    updatedByUsername: 'alice',
    updatedAt: now,
    deletedBySubject: null,
    deletedByUsername: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeMockDb(rows: JoinedMappingRow[]) {
  const dialect = new PgDialect();
  const captured: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    select: () => ({
      from: (table: unknown) => {
        expect(table).toBe(idpPolicyMappings);
        return {
          innerJoin: (joined: unknown) => {
            expect(joined).toBe(idpConnectors);
            return {
              where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => {
                captured.push(dialect.sqlToQuery(cond));
                return Promise.resolve(rows);
              },
            };
          },
        };
      },
    }),
  } as unknown as Database;
  return { db, captured };
}

describe('extractIdpMappingPrefixes', () => {
  it('extracts unique lowercase 8-hex prefixes from spec.rules', () => {
    expect(extractIdpMappingPrefixes(null)).toEqual([]);
    expect(extractIdpMappingPrefixes({})).toEqual([]);
    expect(extractIdpMappingPrefixes({ rules: 'nope' })).toEqual([]);
    expect(
      extractIdpMappingPrefixes({
        rules: [
          null,
          42,
          { id: 'manual-1' },
          { id: 'idp-nothex12-1' },
          { id: 'idp-deadbeef' },
          { id: 'idp-AABBCCDD-1' },
          { id: 'idp-aabbccdd-2' },
          { id: 'IDP-01234567-1' },
        ],
      }),
    ).toEqual(['aabbccdd']);
  });
});

describe('resolveIdpProvenance', () => {
  it('makes 0 DB queries for manual policies and non-rules/non-data-acl kinds', async () => {
    const { db, captured } = makeMockDb([]);
    const rows = [
      makePolicyRow({
        id: 'p-manual',
        kind: 'rules',
        targetKey: '',
        spec: { defaultDeny: true, rules: [{ id: 'manual-1' }] },
      }),
      makePolicyRow({
        id: 'p-tarpit',
        kind: 'tarpit',
        targetKey: 'anchor-a',
        sourceIdpRuleId: MAP_A,
        spec: { rules: [{ id: 'idp-aaaaaaaa-1' }] },
      }),
    ];
    const result = await resolveIdpProvenance(db, rows);
    expect(result.size).toBe(0);
    expect(captured).toHaveLength(0);
  });

  it('guards malformed non-UUID sourceIdpRuleId without executing a UUID cast query', async () => {
    const { db, captured } = makeMockDb([]);
    const rows = [
      makePolicyRow({
        id: 'p-legacy',
        kind: 'rules',
        targetKey: '',
        sourceIdpRuleId: 'not-a-uuid-legacy-id',
        spec: { defaultDeny: true, rules: [{ id: 'manual-1' }] },
      }),
    ];
    const result = await resolveIdpProvenance(db, rows);
    expect(result.size).toBe(0);
    expect(captured).toHaveLength(0);
  });

  it('still resolves prefix provenance when sourceIdpRuleId is malformed', async () => {
    const { db, captured } = makeMockDb([
      {
        id: MAP_A,
        realmId: REALM_A,
        targetKind: 'network-rules',
        targetKey: '',
        groupName: 'secops',
        connectorName: 'Entra',
      },
    ]);
    const rows = [
      makePolicyRow({
        id: 'p-legacy-prefix',
        kind: 'rules',
        targetKey: '',
        sourceIdpRuleId: 'bad-id',
        spec: { rules: [{ id: 'idp-aaaaaaaa-1' }] },
      }),
    ];
    const result = await resolveIdpProvenance(db, rows);
    expect(captured).toHaveLength(1);
    expect(captured[0].params).not.toContain('bad-id');
    expect(result.get('p-legacy-prefix')).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);
  });

  it('resolves exact sourceIdpRuleId and prefix matches in ONE batched query, deduplicated and sorted', async () => {
    const { db, captured } = makeMockDb([
      {
        id: MAP_A,
        realmId: REALM_A,
        targetKind: 'network-rules',
        targetKey: '',
        groupName: 'secops',
        connectorName: 'Okta',
      },
      {
        id: MAP_B,
        realmId: REALM_A,
        targetKind: 'network-rules',
        targetKey: '',
        groupName: 'admins',
        connectorName: 'Entra',
      },
      {
        id: MAP_C,
        realmId: REALM_A,
        targetKind: 'data-acl',
        targetKey: 'backups',
        groupName: 'admins',
        connectorName: 'Alpha',
      },
    ]);
    const rows = [
      makePolicyRow({
        id: 'p-net',
        kind: 'rules',
        targetKey: '',
        sourceIdpRuleId: MAP_A,
        spec: {
          rules: [
            { id: 'manual-1' },
            { id: 'idp-aaaaaaaa-1' },
            { id: 'idp-bbbbbbbb-1' },
          ],
        },
      }),
      makePolicyRow({
        id: 'p-acl',
        kind: 'data-acl',
        targetKey: 'backups',
        sourceIdpRuleId: null,
        spec: {
          bucket: 'backups',
          rules: [{ id: 'idp-cccccccc-1' }],
        },
      }),
      makePolicyRow({
        id: 'p-manual',
        kind: 'rules',
        targetKey: 'node-1',
        sourceIdpRuleId: null,
        spec: { rules: [{ id: 'manual-only' }] },
      }),
    ];

    const result = await resolveIdpProvenance(db, rows);
    expect(captured).toHaveLength(1);
    expect(captured[0].sql).toContain('"idp_policy_mappings"."realm_id"');
    expect(captured[0].sql).toContain('"idp_policy_mappings"."id" in');
    expect(captured[0].sql).toContain(
      'left("idp_policy_mappings"."id"::text, 8)',
    );
    expect(captured[0].params).toContain(REALM_A);
    expect(captured[0].params).toContain(MAP_A);
    expect(captured[0].params).toContain('aaaaaaaa');
    expect(captured[0].params).toContain('bbbbbbbb');
    expect(captured[0].params).toContain('cccccccc');
    expect(result.get('p-net')).toEqual([
      { mappingId: MAP_B, groupName: 'admins', connectorName: 'Entra' },
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
    ]);
    expect(result.get('p-acl')).toEqual([
      { mappingId: MAP_C, groupName: 'admins', connectorName: 'Alpha' },
    ]);
    expect(result.has('p-manual')).toBe(false);
  });

  it('resolves provenance for a node-targeted rules policy with matching targetKey', async () => {
    const NODE_TARGET = 'anchor-node-1';
    const { db, captured } = makeMockDb([
      {
        id: MAP_A,
        realmId: REALM_A,
        targetKind: 'network-rules',
        targetKey: NODE_TARGET,
        groupName: 'edge-ops',
        connectorName: 'Entra',
      },
    ]);
    const rows = [
      makePolicyRow({
        id: 'p-node',
        kind: 'rules',
        targetKey: NODE_TARGET,
        spec: { rules: [{ id: 'idp-aaaaaaaa-1' }] },
      }),
    ];
    const result = await resolveIdpProvenance(db, rows);
    expect(captured).toHaveLength(1);
    expect(result.get('p-node')).toEqual([
      { mappingId: MAP_A, groupName: 'edge-ops', connectorName: 'Entra' },
    ]);
  });

  it('excludes cross-realm, mismatched targetKind, and mismatched targetKey entries', async () => {
    const { db } = makeMockDb([
      {
        id: MAP_OTHER_REALM,
        realmId: REALM_B,
        targetKind: 'data-acl',
        targetKey: 'backups',
        groupName: 'other-realm',
        connectorName: 'Entra',
      },
      {
        id: MAP_OTHER_KIND,
        realmId: REALM_A,
        targetKind: 'network-rules',
        targetKey: 'backups',
        groupName: 'wrong-kind',
        connectorName: 'Entra',
      },
      {
        id: MAP_OTHER_KEY,
        realmId: REALM_A,
        targetKind: 'data-acl',
        targetKey: 'other-bucket',
        groupName: 'wrong-key',
        connectorName: 'Entra',
      },
    ]);
    const rows = [
      makePolicyRow({
        id: 'p-acl',
        realmId: REALM_A,
        kind: 'data-acl',
        targetKey: 'backups',
        spec: { rules: [{ id: 'idp-aaaaaaaa-1' }] },
      }),
    ];
    const result = await resolveIdpProvenance(db, rows);
    expect(result.has('p-acl')).toBe(false);
  });

  it('returns empty map when referenced mappings were deleted', async () => {
    const { db, captured } = makeMockDb([]);
    const rows = [
      makePolicyRow({
        id: 'p-deleted',
        kind: 'rules',
        targetKey: '',
        sourceIdpRuleId: MAP_A,
        spec: { rules: [{ id: 'idp-aaaaaaaa-1' }] },
      }),
    ];
    const result = await resolveIdpProvenance(db, rows);
    expect(captured).toHaveLength(1);
    expect(result.size).toBe(0);
  });
});
