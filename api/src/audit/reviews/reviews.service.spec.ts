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
      refusalToDecide(
        row('admin-a', GuardianRole.Admin),
        starter,
        'admin-a',
        true,
      ),
    ).toMatch(/your own account/);
    expect(
      refusalToDecide(
        row('admin-b', GuardianRole.Admin),
        other,
        'admin-a',
        true,
      ),
    ).toMatch(/your own account/);
  });

  it("keeps an admin's row from the admin who started the review, while there is another", () => {
    expect(
      refusalToDecide(
        row('admin-b', GuardianRole.Admin, 'm.hale'),
        starter,
        'admin-a',
        true,
      ),
    ).toBe(
      'm.hale is an admin: an admin other than the one who started the review decides it.',
    );
    // With no other admin, the one who started it decides an admin's row.
    expect(
      refusalToDecide(
        row('admin-b', GuardianRole.Admin),
        starter,
        'admin-a',
        false,
      ),
    ).toBeNull();
    expect(
      refusalToDecide(
        row('user-1', GuardianRole.User),
        starter,
        'admin-a',
        true,
      ),
    ).toBeNull();
    expect(
      refusalToDecide(
        row('admin-c', GuardianRole.Admin),
        other,
        'admin-a',
        true,
      ),
    ).toBeNull();
  });

  it('closes by another admin, or by the one who started it when there is no other, and says so', () => {
    expect(closing(other, 'admin-a', true)).toEqual({
      refused: null,
      alone: false,
    });
    expect(closing(starter, 'admin-a', true).refused).toMatch(
      /other than the one who started/,
    );
    expect(closing(starter, 'admin-a', false)).toEqual({
      refused: null,
      alone: true,
    });
  });
});
