import { GuardianRole } from '../../auth/roles';
import { closing, refusalToDecide } from './reviews.service';

const starter = { subject: 'admin-a', username: 'r.okafor' };
const other = { subject: 'admin-b', username: 'm.hale' };
const row = (
  accountSubject: string,
  role: string | null,
  username = accountSubject,
) => ({ accountSubject, role, username });

describe('access review separation of duties', () => {
  it('lets nobody decide their own row', () => {
    expect(
      refusalToDecide(row('admin-a', GuardianRole.Admin), starter, 'admin-a'),
    ).toMatch(/your own account/);
    expect(
      refusalToDecide(row('admin-b', GuardianRole.Admin), other, 'admin-a'),
    ).toMatch(/your own account/);
  });

  it("keeps an admin's row from the admin who started the review, always", () => {
    expect(
      refusalToDecide(
        row('admin-b', GuardianRole.Admin, 'm.hale'),
        starter,
        'admin-a',
      ),
    ).toBe(
      'm.hale is an admin: an admin other than the one who started the review decides it.',
    );
    expect(
      refusalToDecide(row('user-1', GuardianRole.User), starter, 'admin-a'),
    ).toBeNull();
    expect(
      refusalToDecide(row('admin-c', GuardianRole.Admin), other, 'admin-a'),
    ).toBeNull();
  });

  it('closes by an admin other than the starter once every row someone may decide is decided', () => {
    const admins = ['admin-a', 'admin-b', 'admin-c'];
    expect(closing(other, 'admin-a', admins, [])).toEqual({
      refused: null,
      noIndependentReviewer: false,
    });
    expect(closing(starter, 'admin-a', admins, []).refused).toMatch(
      /other than the one who started/,
    );
    // admin-c's row is admin-b's to decide, and still open.
    expect(
      closing(other, 'admin-a', admins, [row('admin-c', GuardianRole.Admin)])
        .refused,
    ).toBe('1 account is still to be decided.');
  });

  it("closes with two admins: the other one's row has nobody left to decide it, and the review says so", () => {
    // admin-a started it; admin-b decides every row but its own, which only
    // admin-a could and may not.
    expect(
      closing(
        other,
        'admin-a',
        ['admin-a', 'admin-b'],
        [row('admin-b', GuardianRole.Admin)],
      ),
    ).toEqual({ refused: null, noIndependentReviewer: true });
    // admin-a's own row, though, admin-b may decide: it has to.
    expect(
      closing(
        other,
        'admin-a',
        ['admin-a', 'admin-b'],
        [row('admin-a', GuardianRole.Admin)],
      ).refused,
    ).toBe('1 account is still to be decided.');
  });

  it('closes by the one who started it when there is no other admin, and says so', () => {
    expect(
      closing(
        starter,
        'admin-a',
        ['admin-a'],
        [row('admin-a', GuardianRole.Admin)],
      ),
    ).toEqual({ refused: null, noIndependentReviewer: true });
    // Another admin disabled since the start can decide nothing: their row stays.
    expect(
      closing(
        starter,
        'admin-a',
        ['admin-a'],
        [row('admin-b', GuardianRole.Admin)],
      ),
    ).toEqual({ refused: null, noIndependentReviewer: true });
    // A user's row the starter may decide: it has to be.
    expect(
      closing(
        starter,
        'admin-a',
        ['admin-a'],
        [row('user-1', GuardianRole.User)],
      ).refused,
    ).toBe('1 account is still to be decided.');
  });
});
