import { createHmac } from 'node:crypto';
import { TurnService } from './turn.service';
import type { GuardianConfig } from '../config/guardian.config';

/**
 * The TURN credential is computed on both sides -- here and inside coturn --
 * from a shared secret and nothing else. If the two ever disagree, every
 * relayed session fails with an authentication error and there is no state
 * anywhere to inspect. So the format is pinned by a test.
 */

const config = (turn: Partial<GuardianConfig['turn']>): GuardianConfig => ({
  credential: null,
  localUrl: 'nats://nats:4222',
  nodePublicUrl: '',
  travellerUrl: '',
  sealKey: null,
  stun: { guardian: [], traveller: [] },
  confluxAuthTtlSeconds: 300,
  turn: {
    authSecret: 'shared-secret',
    realm: 'veilnet.local',
    publicHost: 'veil.example.gov',
    port: 3478,
    tlsPort: 5349,
    credentialTtlSeconds: 600,
    ...turn,
  },
});

describe('TurnService', () => {
  it('mints the credential coturn will compute for itself', () => {
    const service = new TurnService(config({}));

    const { iceServers } = service.configuration('cred-1');
    const turn = iceServers.find((s) => s.username);

    // coturn's REST scheme: username is `<expiry>:<name>`, credential is its
    // base64 HMAC-SHA1 under the shared secret. Both halves are load-bearing.
    const [expiry, name] = turn!.username!.split(':');
    expect(name).toBe('cred-1');
    expect(Number(expiry)).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(turn!.credential).toBe(
      createHmac('sha1', 'shared-secret')
        .update(turn!.username!)
        .digest('base64'),
    );
  });

  it('honours the configured lifetime', () => {
    const service = new TurnService(config({ credentialTtlSeconds: 120 }));

    const { iceServers, expiresAt } = service.configuration('cred-1');
    const [expiry] = iceServers.find((s) => s.username)!.username!.split(':');

    const seconds = Number(expiry) - Math.floor(Date.now() / 1000);
    expect(seconds).toBeGreaterThan(110);
    expect(seconds).toBeLessThanOrEqual(120);
    expect(new Date(expiresAt!).getTime()).toBe(Number(expiry) * 1000);
  });

  it('offers STUN unauthenticated when no TURN secret is mounted', () => {
    // A TURN URL with no working credential is worse than none: the client
    // spends its whole ICE gathering timeout on it before failing over.
    const service = new TurnService(config({ authSecret: null }));

    const { iceServers, expiresAt } = service.configuration('cred-1');

    expect(iceServers).toHaveLength(1);
    expect(iceServers[0].urls).toEqual(['stun:veil.example.gov:3478']);
    expect(iceServers[0].username).toBeUndefined();
    expect(expiresAt).toBeNull();
  });

  it('offers nothing at all when no public host is configured', () => {
    const service = new TurnService(config({ publicHost: '' }));

    expect(service.available).toBe(false);
    expect(service.configuration('cred-1').iceServers).toEqual([]);
  });
});
