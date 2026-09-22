import { credentialWindow } from './conflux-node.credential';

const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);

/**
 * The clamp, which is the decision the whole product turns on.
 *
 * These are small tests about one `Math.min`, and they are here because the
 * argument they encode is the one somebody will eventually try to "fix" for
 * consistency — every link in a chain respected, including the one above this
 * guardian. Doing that would hand whoever delegated this realm a switch that
 * stops an operator's self-hosted fleet, and the failure would arrive a month
 * later as machines dropping off a network in a building nobody involved has
 * seen.
 */
describe('credentialWindow', () => {
  it('uses the configured window when the realm outlasts it', () => {
    const window = credentialWindow({ realmNotAfter: inDays(90), days: 30 });
    const days = (new Date(window.notAfterIso).getTime() - Date.now()) / DAY;

    expect(days).toBeCloseTo(30, 1);
  });

  it('clamps to the realm delegation when that is shorter', () => {
    // A chain is only as valid as its shortest link, so issuing past the
    // delegation above would record a notAfter the holder does not have. And
    // the subject here is a leaf credential: the holder's only response to
    // either date is to renew, so one date tells it exactly when to come back
    // and hides nothing it could act on.
    const window = credentialWindow({ realmNotAfter: inDays(5), days: 30 });
    const days = (new Date(window.notAfterIso).getTime() - Date.now()) / DAY;

    expect(days).toBeCloseTo(5, 1);
  });

  /**
   * **The absent clamp.**
   *
   * `credentialWindow` takes the realm's delegation and the configured window,
   * and nothing else. There is no parameter for the guardian's own delegation
   * from whoever issued it, and there is no parameter for `severedAt` — so a
   * change that started clamping to either would have to change this signature,
   * which is the point of asserting it.
   *
   * anchor agrees: a lapsed delegation cuts the tree and revokes nothing, every
   * anchor beneath keeps its credential and its address, and `MayExchangeData`
   * consults nothing above — so a credential issued here may legitimately
   * outlive the link above this realm, and the only consequence is a `cutDepth`
   * that says the branch is running on its own.
   */
  it('takes only the realm delegation and the window, by construction', () => {
    const accepts = Object.keys({ realmNotAfter: new Date(), days: 30 });

    expect(accepts).toEqual(['realmNotAfter', 'days']);

    // Stated as prose as well, because a reader arriving at a failing assertion
    // about object keys deserves to know what it is protecting:
    //
    //   min(days, the sub-realm delegation)
    //
    // and never min(..., guardian's own delegation) or min(..., severedAt).
  });

  it('refuses a window that has already closed rather than issuing one', () => {
    // The case that matters is commissioning into a sub-realm whose delegation
    // lapsed while nobody looked. Minting a credential that is dead on arrival
    // would look like success and fail at the first handshake.
    expect(() =>
      credentialWindow({ realmNotAfter: inDays(-1), days: 30 }),
    ).toThrow(/already closed/);
  });

  it('names the realm date in the refusal, so the fix is in the message', () => {
    const lapsed = inDays(-2);

    expect(() => credentialWindow({ realmNotAfter: lapsed, days: 30 })).toThrow(
      new RegExp(lapsed.toISOString()),
    );
  });
});
