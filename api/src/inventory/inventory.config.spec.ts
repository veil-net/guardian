import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadInventoryConfig } from './inventory.config';

describe('loadInventoryConfig', () => {
  const file = (content: string) => {
    const path = join(mkdtempSync(join(tmpdir(), 'inventory-')), 'token');
    writeFileSync(path, content);
    return path;
  };

  it('refuses to boot without the token, which setup.sh always draws', () => {
    expect(() => loadInventoryConfig({})).toThrow(/secrets\/inventory_token/);
    expect(() =>
      loadInventoryConfig({ GUARDIAN_INVENTORY_TOKEN_FILE: file('\n') }),
    ).toThrow(/secrets\/inventory_token/);
  });

  it('reads the token from its file, without the newline', () => {
    const token = 'a'.repeat(43);
    expect(
      loadInventoryConfig({
        GUARDIAN_INVENTORY_TOKEN_FILE: file(`${token}\n`),
      }),
    ).toEqual({ token });
  });

  it('refuses a path it cannot read, and a token too short to be one', () => {
    expect(() =>
      loadInventoryConfig({ GUARDIAN_INVENTORY_TOKEN_FILE: '/nonexistent/x' }),
    ).toThrow(/unreadable/);
    expect(() =>
      loadInventoryConfig({ GUARDIAN_INVENTORY_TOKEN_FILE: file('short') }),
    ).toThrow(/at least 32/);
  });
});
