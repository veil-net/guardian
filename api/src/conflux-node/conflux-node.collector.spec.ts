import { ConfigService } from '@nestjs/config';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CollectorCredentials } from './conflux-node.collector';
import {
  collectorToken,
  type ConfluxNodeService,
} from './conflux-node.service';

/**
 * The collector's token file, which is the whole of per-node revocation at the
 * collector.
 *
 * The collector's `bearertokenauth` takes the first field of each line and
 * compares `Basic <field>` with the header a node sends, so a line that differs
 * from the manifest's header by one character is a node refused in silence.
 */
describe('CollectorCredentials', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'guardian-collector-'));
    path = join(dir, 'nodes.tokens');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writer = (tokens: string[]) =>
    new CollectorCredentials(
      {
        collectorTokens: () => Promise.resolve(tokens),
      } as unknown as ConfluxNodeService,
      new ConfigService({ guardian: { collectorTokens: path } }),
    );

  it('writes one token per line, owner-only, as the manifest header carries it', async () => {
    const node = '6a2812b3-576d-4a81-bf56-5e00089317f4';
    const token = collectorToken(node, 'secret');

    await writer([token, collectorToken('other', 'x')]).rewrite();

    const lines = readFileSync(path, 'utf8').split('\n');
    expect(lines).toEqual([token, collectorToken('other', 'x'), '']);
    // What the node sends is `Basic <token>`, and the token decodes to the
    // node id and its secret: the line is that node's and no other's.
    expect(Buffer.from(lines[0], 'base64').toString('utf8')).toBe(
      `${node}:secret`,
    );
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('writes a token nobody holds when the last node is revoked', async () => {
    await writer(['a', 'b']).rewrite();
    await writer([]).rewrite();
    const first = readFileSync(path, 'utf8');
    await writer([]).rewrite();
    const second = readFileSync(path, 'utf8');

    // Never empty: the collector refuses to start on an empty file, which is a
    // fresh deployment, and the last revocation would hand it the same. And
    // never a fixed stand-in, since any line there is a working credential.
    expect(first).toMatch(/^unissued-[A-Za-z0-9_-]{43}\n$/);
    expect(second).toMatch(/^unissued-[A-Za-z0-9_-]{43}\n$/);
    expect(second).not.toBe(first);
  });

  it('removes the htpasswd the basicauth collector read, at boot', async () => {
    writeFileSync(join(dir, 'nodes.htpasswd'), 'node:secret\n');

    await writer(['a']).onApplicationBootstrap();

    expect(existsSync(join(dir, 'nodes.htpasswd'))).toBe(false);
  });

  it('writes in the order asked, so a revoked node does not come back', async () => {
    // A commissioning read the table before a revoke committed, and answers
    // after the revoke's own write: run side by side, its snapshot -- the
    // revoked node in it -- would land last.
    let release!: () => void;
    const late = new Promise<void>((resolve) => (release = resolve));
    const answers = [
      () => late.then(() => ['a', 'revoked']),
      () => Promise.resolve(['a']),
    ];
    const credentials = new CollectorCredentials(
      {
        collectorTokens: () => answers.shift()!(),
      } as unknown as ConfluxNodeService,
      new ConfigService({ guardian: { collectorTokens: path } }),
    );

    const commissioning = credentials.rewrite();
    const revoke = credentials.rewrite();
    release();
    await Promise.all([commissioning, revoke]);

    expect(readFileSync(path, 'utf8')).toBe('a\n');
  });

  it('writes nothing when no collector is configured', async () => {
    await new CollectorCredentials(
      {
        collectorTokens: () => Promise.reject(new Error('not reached')),
      } as unknown as ConfluxNodeService,
      new ConfigService({ guardian: { collectorTokens: '' } }),
    ).rewrite();

    expect(existsSync(path)).toBe(false);
  });
});
