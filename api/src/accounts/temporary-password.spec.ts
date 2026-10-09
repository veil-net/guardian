import { temporaryPassword } from './temporary-password';

describe('temporaryPassword', () => {
  it('meets every profile’s policy every time, not nearly every time', () => {
    for (let i = 0; i < 2000; i++) {
      const password = temporaryPassword();
      expect(password).toHaveLength(20);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/\d/);
      expect(password).toMatch(/[!@#$%^&*\-_=+]/);
      // Read off a screen and typed: nothing that reads as something else.
      expect(password).not.toMatch(/[0O1lI]/);
    }
  });

  it('is drawn afresh each time', () => {
    const drawn = new Set(Array.from({ length: 200 }, temporaryPassword));
    expect(drawn.size).toBe(200);
  });
});
