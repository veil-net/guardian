import { mcpConfig } from './mcp.config';

/** guardian's public address as the MCP server names it: the OAuth issuer, and with `/mcp` the resource. */
describe('mcpConfig', () => {
  const saved = process.env.GUARDIAN_API_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.GUARDIAN_API_URL;
    else process.env.GUARDIAN_API_URL = saved;
  });
  const load = (value: string | undefined) => {
    if (value === undefined) delete process.env.GUARDIAN_API_URL;
    else process.env.GUARDIAN_API_URL = value;
    return mcpConfig();
  };

  it('names the address in the form a client normalises it to, as the API does', () => {
    // setup.sh accepts a host with capitals; a client builds `resource`
    // through `new URL`, which lowers it and drops a default port.
    expect(load('https://Guardian.Example.gov:443').publicUrl).toBe(
      'https://guardian.example.gov',
    );
    expect(load(' https://guardian.example.gov/ ').publicUrl).toBe(
      'https://guardian.example.gov',
    );
    expect(load('https://guardian.example.gov:8443').publicUrl).toBe(
      'https://guardian.example.gov:8443',
    );
  });

  it('refuses to start without it, or with more than an origin, rather than name another issuer than the API', () => {
    for (const value of [
      undefined,
      '',
      'not a url',
      'https://guardian.example.gov/console',
      'ftp://guardian.example.gov',
    ]) {
      expect(() => load(value)).toThrow(/GUARDIAN_API_URL/);
    }
  });
});
