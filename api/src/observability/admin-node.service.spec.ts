import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AnchorConfig } from '../anchor/anchor.config';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { GuardianService } from '../guardian/guardian.service';
import type { Grants } from '../realm/realm.chain';
import type { RealmService } from '../realm/realm.service';
import { AdminNodeService } from './admin-node.service';

/**
 * `withPower`: the one way a power that acts on members reaches an admin node.
 * The mechanism underneath — that anchor honours the credential installed at
 * the moment it signs — is proved against real daemons in
 * admin-node.client.spec.ts; this is the bracket around it.
 */
describe('AdminNodeService.withPower', () => {
  const STANDING = Buffer.from('standing').toString('base64');
  const EVERY: Grants = {
    telemetry: true,
    block: true,
    taint: true,
    subnets: true,
  };

  const setup = (
    options: {
      grants?: Grants;
      consoleControl?: boolean;
      state?: 'running' | 'starting' | 'failed';
    } = {},
  ) => {
    const installed: string[] = [];
    const realms = {
      grants: jest.fn(() => Promise.resolve(options.grants ?? EVERY)),
      issueAdminCred: jest.fn(
        (_realm: unknown, credential: { powers: string[] }) =>
          Promise.resolve({
            chain: Buffer.from(`cred:${credential.powers.join(',')}`).toString(
              'base64',
            ),
            notAfter: new Date(Date.now() + 600_000),
          }),
      ),
    };
    const client = {
      setRealmCred: jest.fn((chain: Buffer) => {
        installed.push(chain.toString());
        return Promise.resolve({});
      }),
    };

    const service = new AdminNodeService(
      {} as Database,
      {} as AnchorConfig,
      realms as unknown as RealmService,
      {} as ConfluxNodeService,
      {} as GuardianService,
      {} as SealService,
      new ConfigService({
        guardian: {
          inBandIntervalSeconds: 30,
          consoleControl: options.consoleControl ?? true,
        },
      }),
    );
    (service as unknown as { running: Map<string, unknown> }).running.set(
      'realm-1',
      {
        realm: { id: 'realm-1', name: 'office' },
        row: {
          anchorId: 'anchoradmin',
          taint: 'guardian-admin-x',
          chain: STANDING,
        },
        client,
        state: options.state ?? 'running',
        reason: options.state === 'failed' ? 'its anchor did not start' : null,
        bootstrap: [],
      },
    );

    return { service, realms, client, installed };
  };

  it('holds the power for the action and no longer', async () => {
    const { service, realms, client, installed } = setup();

    const answer = await service.withPower('realm-1', 'block', (admin) => {
      expect(admin).toBe(client);
      // Inside the action, the power is what is installed.
      expect(installed).toEqual(['cred:telemetry,block']);
      return Promise.resolve(14);
    });

    expect(answer).toBe(14);
    expect(installed).toEqual(['cred:telemetry,block', 'standing']);
    // In the node's own compartment, ten minutes long.
    expect(realms.issueAdminCred).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'realm-1' }),
      {
        anchorId: 'anchoradmin',
        taint: 'guardian-admin-x',
        powers: ['telemetry', 'block'],
        days: 10 / (24 * 60),
      },
    );
  });

  it('puts the standing credential back when the action fails', async () => {
    const { service, installed } = setup();

    await expect(
      service.withPower('realm-1', 'taint', () =>
        Promise.reject(new Error('the member was started without a directory')),
      ),
    ).rejects.toThrow('started without a directory');

    expect(installed).toEqual(['cred:telemetry,taint', 'standing']);
  });

  it('carries the action power alone when telemetry is withheld', async () => {
    const { service, installed } = setup({
      grants: { ...EVERY, telemetry: false },
    });

    await service.withPower('realm-1', 'subnets', () => Promise.resolve());

    expect(installed).toEqual(['cred:subnets', 'standing']);
  });

  it('queues one action behind another on the same realm', async () => {
    const { service, installed } = setup();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));

    const first = service.withPower('realm-1', 'block', () => held);
    const second = service.withPower('realm-1', 'taint', () =>
      Promise.resolve(),
    );
    await new Promise((resolve) => setImmediate(resolve));
    // The second has not installed anything while the first holds its power.
    expect(installed).toEqual(['cred:telemetry,block']);

    release();
    await Promise.all([first, second]);

    expect(installed).toEqual([
      'cred:telemetry,block',
      'standing',
      'cred:telemetry,taint',
      'standing',
    ]);
  });

  it('refuses when console control is off, before anything is signed', async () => {
    const { service, realms, installed } = setup({ consoleControl: false });

    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(ConflictException);
    expect(realms.issueAdminCred).not.toHaveBeenCalled();
    expect(installed).toEqual([]);
  });

  it('refuses a power the delegation withholds', async () => {
    const { service, realms } = setup({ grants: { ...EVERY, block: false } });

    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(/does not grant block/);
    expect(realms.issueAdminCred).not.toHaveBeenCalled();
  });

  it('refuses when the realm has no admin node running, and says why', async () => {
    const { service } = setup({ state: 'failed' });

    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(ServiceUnavailableException);
    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(/its anchor did not start/);
    await expect(
      service.withPower('nowhere', 'block', () => Promise.resolve()),
    ).rejects.toThrow(/not running/);
  });
});
