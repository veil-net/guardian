import { Capability } from '../anchor/gen/anchor/v1/credentials';
import { credentialWindow, nodeCapabilities } from './conflux-node.credential';

const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);

/**
 * The clamp, which is the decision the whole product turns on.
 *
 * These are small tests about one `Math.min`, and they are here because the
 * argument they encode is the one somebody will eventually try to "fix" for
 * consistency — every link in a chain respected, including the one above this
 * guardian.
 */
describe('credentialWindow', () => {
  const subRealm = (notAfter: Date) => ({ parentRealmId: 'parent', notAfter });
  const guardianRealm = (notAfter: Date) => ({ parentRealmId: null, notAfter });
  const daysOf = (window: { notAfterIso: string }) =>
    (new Date(window.notAfterIso).getTime() - Date.now()) / DAY;

  it('uses the configured window when the sub-realm outlasts it', () => {
    const window = credentialWindow({
      realm: subRealm(inDays(180)),
      days: 90,
      resignable: true,
    });

    expect(daysOf(window)).toBeCloseTo(90, 1);
  });

  it('clamps a member node to its sub-realm delegation when that is shorter', () => {
    // Past the delegation the credential verifies only as cut, so issuing
    // past it would record a notAfter that promises more than the holder has.
    // And the subject here is a leaf credential: the holder's only response to
    // either date is to renew, so one date tells it exactly when to come back
    // and hides nothing it could act on.
    const window = credentialWindow({
      realm: subRealm(inDays(5)),
      days: 90,
      resignable: true,
    });

    expect(daysOf(window)).toBeCloseTo(5, 1);
  });

  it('is in whole seconds, as anchor signs it, so the manifest says what the chain does', () => {
    const window = credentialWindow({
      realm: subRealm(new Date(Date.now() + 5 * DAY + 123)),
      days: 90,
      resignable: true,
    });

    expect(window.notAfterIso).toMatch(/\.000Z$/);
    expect(window.notBefore % 1_000_000_000n).toBe(0n);
    expect(window.notAfter % 1_000_000_000n).toBe(0n);
  });

  /**
   * **The absent clamp.**
   *
   * The guardian realm's `notAfter` is this guardian's own delegation from
   * whoever issued it, and a genesis node sits in that realm. Clamping to it
   * would hand the issuer a switch that stops an operator's self-hosted fleet:
   * a month after a lapse, machines would start dropping off a network in a
   * building nobody involved has seen.
   *
   * anchor agrees: a lapsed delegation cuts the tree and revokes nothing, so a
   * credential issued here may legitimately outlive the link above this realm,
   * and the only consequence is a `cutDepth` that says the branch is running on
   * its own.
   */
  it('never clamps a genesis node to the delegation from above, even lapsed', () => {
    const shortly = credentialWindow({
      realm: guardianRealm(inDays(5)),
      days: 90,
      resignable: true,
    });
    const lapsed = credentialWindow({
      realm: guardianRealm(inDays(-30)),
      days: 90,
      resignable: true,
    });

    expect(daysOf(shortly)).toBeCloseTo(90, 1);
    expect(daysOf(lapsed)).toBeCloseTo(90, 1);
  });

  it('refuses a window that has already closed rather than issuing one', () => {
    // The case that matters is commissioning into a sub-realm whose delegation
    // lapsed while nobody looked. Minting a credential that is dead on arrival
    // would look like success and fail at the first handshake.
    expect(() =>
      credentialWindow({
        realm: subRealm(inDays(-1)),
        days: 90,
        resignable: true,
      }),
    ).toThrow(/delegation expired at .*, so no credential can be issued/);
  });

  it('names the sub-realm date in the refusal, so the fix is in the message', () => {
    const lapsed = inDays(-2);

    expect(() =>
      credentialWindow({ realm: subRealm(lapsed), days: 90, resignable: true }),
    ).toThrow(new RegExp(lapsed.toISOString()));
  });

  /**
   * **The run cut.** After a downgrade to `pathLen` 0 this guardian cannot
   * re-sign its sub-realms, so a clamp to their delegation would end every
   * node with it and leave renewal only a closed window to sign: an outage
   * where anchor would have a cut. Their nodes get the ordinary window, as a
   * genesis node does, and run cut from the guardian realm at that edge.
   */
  it('does not clamp to a sub-realm delegation that nothing can renew', () => {
    const shortly = credentialWindow({
      realm: subRealm(inDays(5)),
      days: 90,
      resignable: false,
    });

    expect(daysOf(shortly)).toBeCloseTo(90, 1);
  });

  it('issues into a lapsed sub-realm that nothing can renew, rather than stopping it', () => {
    const lapsed = credentialWindow({
      realm: subRealm(inDays(-30)),
      days: 90,
      resignable: false,
    });

    expect(daysOf(lapsed)).toBeCloseTo(90, 1);
  });
});

describe('nodeCapabilities', () => {
  it('grants only the commissioned runtime mode bits, including DEFENSE when defense is true, never cross-node control powers', () => {
    expect(
      nodeCapabilities({
        observer: false,
        flows: true,
        dataNode: false,
      }),
    ).toEqual([Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY]);

    expect(
      nodeCapabilities({
        observer: false,
        flows: false,
        dataNode: false,
      }),
    ).toEqual([Capability.CAPABILITY_PROTECT]);

    expect(
      nodeCapabilities({
        observer: true,
        flows: true,
        dataNode: false,
      }),
    ).toEqual([Capability.CAPABILITY_DISCOVERY]);

    expect(
      nodeCapabilities({
        observer: true,
        flows: false,
        dataNode: false,
      }),
    ).toEqual([]);

    expect(
      nodeCapabilities({
        observer: false,
        flows: false,
        dataNode: true,
      }),
    ).toEqual([Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DATA_NODE]);

    expect(
      nodeCapabilities({
        observer: false,
        flows: true,
        dataNode: false,
        defense: true,
      }),
    ).toEqual([
      Capability.CAPABILITY_PROTECT,
      Capability.CAPABILITY_DISCOVERY,
      Capability.CAPABILITY_DEFENSE,
    ]);

    expect(
      nodeCapabilities({
        observer: false,
        flows: false,
        dataNode: true,
        defense: true,
      }),
    ).toEqual([
      Capability.CAPABILITY_PROTECT,
      Capability.CAPABILITY_DATA_NODE,
      Capability.CAPABILITY_DEFENSE,
    ]);

    expect(
      nodeCapabilities({
        observer: false,
        flows: true,
        dataNode: false,
        defense: false,
      }),
    ).toEqual([Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY]);

    const all = nodeCapabilities({
      observer: false,
      flows: true,
      dataNode: true,
      defense: true,
    });
    expect(all).toContain(Capability.CAPABILITY_DEFENSE);
    for (const forbidden of [
      Capability.CAPABILITY_TELEMETRY,
      Capability.CAPABILITY_BLOCK,
      Capability.CAPABILITY_TAINT,
      Capability.CAPABILITY_SUBNETS,
      Capability.CAPABILITY_POLICY,
      Capability.CAPABILITY_DATA,
      Capability.CAPABILITY_ALL,
    ]) {
      expect(all).not.toContain(forbidden);
    }
  });
});
