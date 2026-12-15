import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { Database } from '../database/database.module';
import { JwtStrategy } from './jwt.strategy';
import { SERVICE_ACCOUNT_ROLE } from './roles';
import type { TokenRevocations } from './token-revocations';

/** The service account row a token's subject reads, and whose agent it is. */
function strategy(row: Record<string, unknown> | null) {
  const config = {
    getOrThrow: (key: string) =>
      key === 'oidc.algorithms' ? ['RS256'] : `https://keycloak.test/${key}`,
  } as unknown as ConfigService;
  const revocations = {
    refuses: () => false,
  } as unknown as TokenRevocations;
  const read = {
    from: () => read,
    leftJoin: () => read,
    where: () => read,
    limit: () => Promise.resolve(row ? [row] : []),
  };
  const touch = {
    set: () => touch,
    where: () => Promise.resolve(),
  };
  const db = {
    select: () => read,
    update: () => touch,
  } as unknown as Database;
  return new JwtStrategy(config, revocations, db);
}

const ACCOUNT = {
  id: '9c1b2a5e-0000-4000-8000-0000000000aa',
  name: 'agent-alice',
  clientId: 'guardian-sa-agent-alice',
  scopes: ['realms:read', 'nodes:read', 'findings:write'],
  enabled: true,
  expiresAt: new Date(Date.now() + 86_400_000),
  revokedAt: null,
};

const claims = {
  sub: 'service-account-guardian-sa-agent-alice',
  guardian_principal_type: 'service_account',
  guardian_roles: [SERVICE_ACCOUNT_ROLE],
};

describe('JwtStrategy', () => {
  it('names the owner whose nodes alone a person’s agent bounded to them reads', async () => {
    const principal = await strategy({
      ...ACCOUNT,
      realmScope: 'owned-nodes',
      nodeOwner: 'u-alice',
    }).validate(claims);
    expect(principal).toEqual(
      expect.objectContaining({
        kind: 'service',
        realmScope: 'owned-nodes',
        nodeOwner: 'u-alice',
      }),
    );
  });

  it('refuses an account bounded to an owner’s nodes that is no person’s agent', async () => {
    await expect(
      strategy({
        ...ACCOUNT,
        realmScope: 'owned-nodes',
        nodeOwner: null,
      }).validate(claims),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('names no owner for any other service account', async () => {
    const principal = await strategy({
      ...ACCOUNT,
      realmScope: 'all',
      nodeOwner: 'u-alice',
    }).validate(claims);
    expect(principal.nodeOwner).toBeUndefined();
  });

  it('lets an agent bounded to its owner’s nodes use only what a user may, whatever its account holds (S3)', async () => {
    const principal = await strategy({
      ...ACCOUNT,
      scopes: [
        'realms:read',
        'nodes:read',
        'inventory:read',
        'inventory:write',
        'flow-records:read',
        'findings:write',
      ],
      realmScope: 'owned-nodes',
      nodeOwner: 'u-alice',
    }).validate(claims);
    expect(principal.scopes).toEqual([
      'realms:read',
      'nodes:read',
      'flow-records:read',
      'findings:write',
    ]);
  });
});
