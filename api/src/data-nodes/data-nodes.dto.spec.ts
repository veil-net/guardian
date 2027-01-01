import { requestPipe } from '../common/dto';
import {
  CreateDataAclDto,
  CreateDataFreezeDto,
  DATA_AUDIT_OPS,
  DataAuditQueryDto,
  parseDataOps,
  SaveDataS3CredentialsDto,
  SimulateDataAclDto,
  toDataAclView,
  UpdateDataAclDto,
  validateBucketName,
  validateDataAclSpec,
  validateKeyPrefix,
  validateS3Credentials,
} from './data-nodes.dto';
import type { RealmPolicyRow } from '../database/schema';

const PEER = `anchor${'a'.repeat(51)}q`;
const REALM = `realm${'a'.repeat(51)}q`;

describe('data-nodes DTO validation', () => {
  it('validates bucket names identically to anchor dataspec.ValidateBucket', () => {
    expect(validateBucketName('backups')).toBeNull();
    expect(validateBucketName('eu.vault-01')).toBeNull();
    expect(validateBucketName('a')).toBeNull();
    for (const bad of [
      '',
      '-lead',
      'trail-',
      'a..b',
      'Upper',
      'bad_name',
      'x'.repeat(64),
    ]) {
      expect(validateBucketName(bad)).not.toBeNull();
    }
  });

  it('validates object key prefixes', () => {
    expect(validateKeyPrefix('')).toBeNull();
    expect(validateKeyPrefix('daily/2026/')).toBeNull();
    expect(validateKeyPrefix('/leading')).not.toBeNull();
    expect(validateKeyPrefix('a/../b')).not.toBeNull();
    expect(validateKeyPrefix('bad\x00key')).not.toBeNull();
    expect(validateKeyPrefix('x'.repeat(1025))).not.toBeNull();
  });

  it('parses data ops from array or comma string', () => {
    expect(parseDataOps(['put', 'get'])).toEqual(['get', 'put']);
    expect(parseDataOps('read,list,key_wrap')).toEqual([
      'get',
      'list',
      'admin',
    ]);
    expect(parseDataOps('all')).toEqual([
      'get',
      'put',
      'delete',
      'list',
      'admin',
    ]);
    expect(parseDataOps('bogus')).toBeNull();
    expect(parseDataOps([])).toBeNull();
  });

  it('validates DataAclSpec rules, residency, canary prefixes, and limits', () => {
    const valid = validateDataAclSpec({
      id: 'acl-1',
      bucket: 'backups',
      defaultDeny: true,
      rules: [
        {
          id: 'r1',
          action: 'allow',
          peerKind: 'id',
          peerId: PEER,
          ops: ['get', 'list'],
          priority: 10,
        },
        {
          id: 'r2',
          action: 'deny',
          peerKind: 'realm',
          realmId: REALM,
          keyPrefix: 'secret/',
          ops: 'all',
          priority: 20,
        },
        {
          id: 'r3',
          action: 'allow',
          peerKind: 'taint',
          taint: 'finance',
          ops: ['put'],
          priority: 5,
        },
      ],
      residencyTaints: ['eu-west'],
      residencyRealms: [REALM],
      canaryBucket: false,
      canaryPrefixes: ['canary/'],
      requireJitDekWrap: true,
      opsPerSec: 100,
      maxConcurrentStreams: 16,
    });
    expect(valid.error).toBeUndefined();
    expect(valid.spec?.rules).toHaveLength(3);

    expect(
      validateDataAclSpec({
        id: 'acl-bad',
        bucket: 'backups',
        canaryPrefixes: [''],
      }).error,
    ).toBeDefined();

    expect(
      validateDataAclSpec({
        id: 'acl-bad',
        bucket: 'backups',
        rules: [
          {
            id: 'r1',
            action: 'allow',
            peerKind: 'any',
            peerId: PEER,
            ops: ['get'],
            priority: 1,
          },
        ],
      }).error,
    ).toBeDefined();

    expect(
      validateDataAclSpec({
        id: 'acl-bad',
        bucket: 'backups',
        opsPerSec: 2_000_000,
      }).error,
    ).toBeDefined();
  });

  it('redacts taint labels when includeTaints is false', () => {
    const now = new Date();
    const row = {
      id: '11111111-1111-4111-8111-111111111111',
      realmId: '22222222-2222-4222-8222-222222222222',
      kind: 'data-acl',
      targetKey: 'backups',
      targetSecondary: '',
      name: 'Backups ACL',
      spec: {
        id: 'acl-1',
        bucket: 'backups',
        defaultDeny: true,
        rules: [
          {
            id: 'r1',
            action: 'allow',
            peerKind: 'taint',
            taint: 'secret-compartment',
            ops: ['get'],
            priority: 1,
          },
        ],
        residencyTaints: ['eu-west'],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
      status: 'active',
      notAfter: null,
      reached: 2,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    } as unknown as RealmPolicyRow;

    const redacted = toDataAclView(
      { ...row, sourceIdpRuleId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      false,
      [
        {
          mappingId: 'aaaaaaaa-1111-4111-8111-111111111111',
          groupName: 'secops',
          connectorName: 'Entra',
        },
      ],
    );
    expect(redacted.taintsRedacted).toBe(true);
    expect(redacted.sourceIdpRuleId).toBeNull();
    expect(redacted.idpProvenance).toEqual([]);
    expect(redacted.spec.residencyTaints).toEqual([]);
    expect(redacted.spec.rules[0].taint).toBeUndefined();

    const full = toDataAclView(
      row,
      true,
      [
        {
          mappingId: 'aaaaaaaa-1111-4111-8111-111111111111',
          groupName: 'secops',
          connectorName: 'Entra',
        },
      ],
      true,
    );
    expect(full.taintsRedacted).toBe(false);
    expect(full.sourceIdpRuleId).toBeNull();
    expect(full.idpProvenance).toEqual([
      {
        mappingId: 'aaaaaaaa-1111-4111-8111-111111111111',
        groupName: 'secops',
        connectorName: 'Entra',
      },
    ]);
    expect(full.spec.residencyTaints).toEqual(['eu-west']);
    expect(full.spec.rules[0].taint).toBe('secret-compartment');

    const strayRow = {
      ...row,
      spec: {
        ...row.spec,
        residencyTaints: [],
        rules: [
          {
            id: 'r2',
            action: 'allow',
            peerKind: 'any',
            taint: 'stray-secret',
            ops: ['get'],
            priority: 1,
          },
        ],
      },
    } as unknown as RealmPolicyRow;
    const strayRedacted = toDataAclView(strayRow, false);
    expect(strayRedacted.taintsRedacted).toBe(true);
    expect('taint' in strayRedacted.spec.rules[0]).toBe(false);

    // An empty or undefined `taint` property on a non-taint rule must not spuriously set taintsRedacted.
    const emptyTaintRow = {
      ...row,
      spec: {
        ...row.spec,
        residencyTaints: [],
        rules: [
          {
            id: 'r-empty',
            action: 'allow',
            peerKind: 'any',
            taint: '',
            ops: ['get'],
            priority: 1,
          },
          {
            id: 'r-undef',
            action: 'allow',
            peerKind: 'any',
            taint: undefined,
            ops: ['get'],
            priority: 1,
          },
        ],
      },
    } as unknown as RealmPolicyRow;
    expect(toDataAclView(emptyTaintRow, false).taintsRedacted).toBe(false);

    const primitiveRow = {
      ...row,
      spec: {
        ...row.spec,
        residencyTaints: [],
        rules: ['bad', 42, true],
      },
    } as unknown as RealmPolicyRow;
    expect(toDataAclView(primitiveRow, false).taintsRedacted).toBe(false);
    expect(toDataAclView(primitiveRow, true).spec.rules).toEqual([
      'bad',
      42,
      true,
    ]);
  });

  it('rejects silent type coercions in validateDataAclSpec and parseDataOps', () => {
    expect(parseDataOps(['get', 123])).toBeNull();
    expect(parseDataOps([true])).toBeNull();
    for (const bad of [
      { id: 123 },
      { bucket: null },
      { bucket: 42 },
      { defaultDeny: 'false' },
      { canaryBucket: 'true' },
      { requireJitDekWrap: 1 },
      { opsPerSec: null },
      { opsPerSec: '' },
      { maxConcurrentStreams: false },
      {
        rules: [
          {
            id: 'r1',
            action: 'allow',
            peerKind: 'any',
            keyPrefix: 123,
            ops: ['get'],
            priority: 1,
          },
        ],
      },
      {
        rules: [
          {
            id: 'r1',
            action: 'allow',
            peerKind: 'any',
            ops: ['get'],
            priority: '',
          },
        ],
      },
      {
        rules: [
          {
            id: 'r1',
            action: 'allow',
            peerKind: 'any',
            ops: ['get'],
            priority: null,
          },
        ],
      },
    ]) {
      expect(validateDataAclSpec(bad).error).toBeDefined();
    }
  });

  it('passes all data-nodes DTOs through real requestPipe() whitelist validation', async () => {
    const pipe = requestPipe();
    const spec = {
      id: 'acl-1',
      bucket: 'backups',
      defaultDeny: true,
      rules: [],
    };
    await expect(
      pipe.transform(
        { name: 'Backups ACL', spec, notAfter: null },
        { type: 'body', metatype: CreateDataAclDto },
      ),
    ).resolves.toMatchObject({ name: 'Backups ACL', spec, notAfter: null });

    await expect(
      pipe.transform(
        { spec, notAfter: '2027-01-01T00:00:00Z' },
        { type: 'body', metatype: UpdateDataAclDto },
      ),
    ).resolves.toMatchObject({ spec });

    await expect(
      pipe.transform(
        { bucket: 'backups', reason: 'hold', notAfter: null },
        { type: 'body', metatype: CreateDataFreezeDto },
      ),
    ).resolves.toMatchObject({ bucket: 'backups', notAfter: null });

    await expect(
      pipe.transform(
        { callerAnchorId: PEER, bucket: 'backups', op: 'get', draftSpec: spec },
        { type: 'body', metatype: SimulateDataAclDto },
      ),
    ).resolves.toMatchObject({ bucket: 'backups', draftSpec: spec });

    await expect(
      pipe.transform(
        { bucket: 'backups', suspect: 12345, reason: 'hold' },
        { type: 'body', metatype: CreateDataFreezeDto },
      ),
    ).rejects.toThrow();

    expect(DATA_AUDIT_OPS).toEqual(
      expect.arrayContaining(['DELETE_BUCKET', 'HEAD_BUCKET']),
    );

    for (const op of ['DELETE_BUCKET', 'HEAD_BUCKET']) {
      await expect(
        pipe.transform({ op }, { type: 'query', metatype: DataAuditQueryDto }),
      ).resolves.toMatchObject({ op });
    }
    await expect(
      pipe.transform(
        { op: 'NOT_A_REAL_OP' },
        { type: 'query', metatype: DataAuditQueryDto },
      ),
    ).rejects.toThrow();
  });

  it('validates S3 credentials identically to anchor dataspec.ValidateS3Credentials', async () => {
    expect(validateS3Credentials('AKIA_1234-ab.cd', 's'.repeat(16))).toBeNull();
    expect(validateS3Credentials('user1', 'A!b@c#d$e%f^g&h*i(j)k')).toBeNull();
    expect(validateS3Credentials('abc', 's'.repeat(16))).not.toBeNull();
    expect(
      validateS3Credentials('a'.repeat(129), 's'.repeat(16)),
    ).not.toBeNull();
    expect(validateS3Credentials('bad key', 's'.repeat(16))).not.toBeNull();
    expect(validateS3Credentials('AKIA1234', 's'.repeat(15))).not.toBeNull();
    expect(validateS3Credentials('AKIA1234', 's'.repeat(257))).not.toBeNull();
    expect(
      validateS3Credentials('AKIA1234', 'has space inside123'),
    ).not.toBeNull();
    expect(
      validateS3Credentials('AKIA1234', 'non-ascii-é-123456'),
    ).not.toBeNull();

    const pipe = requestPipe();
    await expect(
      pipe.transform(
        { accessKeyId: 'AKIA1234', secretAccessKey: 's'.repeat(16) },
        { type: 'body', metatype: SaveDataS3CredentialsDto },
      ),
    ).resolves.toMatchObject({
      accessKeyId: 'AKIA1234',
      secretAccessKey: 's'.repeat(16),
    });
    await expect(
      pipe.transform(
        { accessKeyId: 'AK', secretAccessKey: 'short' },
        { type: 'body', metatype: SaveDataS3CredentialsDto },
      ),
    ).rejects.toThrow();
  });
});
