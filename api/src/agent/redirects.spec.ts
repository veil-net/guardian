import { registered } from './redirects';

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

describe('a client’s return address', () => {
  const allowed = [CLAUDE, 'http://localhost/callback'];

  it('is one registered, exactly, or a loopback one on any port', () => {
    expect(registered(allowed, CLAUDE)).toBe(CLAUDE);
    expect(registered(allowed, 'http://localhost:33418/callback')).toBe(
      'http://localhost:33418/callback',
    );
    for (const no of [
      `${CLAUDE}/`,
      'https://claude.ai/api/mcp/auth_callback?x=1',
      'https://claude.ai:8443/api/mcp/auth_callback',
      'http://localhost:33418/other',
      'http://127.0.0.1:33418/callback',
      'https://evil.example/cb',
      'not a url',
    ]) {
      expect(registered(allowed, no)).toBeNull();
    }
  });

  it('never takes a loopback one with a fragment, a user name or a password', () => {
    for (const no of [
      'http://localhost:33418/callback#x',
      'http://localhost:33418/callback#',
      'http://user@localhost:33418/callback',
      'http://user:pw@localhost:33418/callback',
      'http://:pw@localhost:33418/callback',
    ]) {
      expect(registered(allowed, no)).toBeNull();
    }
  });
});
