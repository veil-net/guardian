import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

import type { Database } from '../../database/database.module';
import { evidencePacks } from '../../database/schema';
import { unzip } from '../../testing/zip';
import { CATALOGUE } from '../catalogue';
import { EvidenceUnavailable, type EvidenceService } from './evidence.service';
import { PackService, type Manifest } from './pack.service';
import { fingerprint, SigningService, verifies } from './signing.service';

/** The pack record: one row, as the service writes and settles it. */
function packStore() {
  const row: Record<string, unknown> = {};
  const db = {
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => {
        if (table === evidencePacks)
          Object.assign(row, v, { id: 'p-1', status: 'building' });
        return {
          returning: () =>
            Promise.resolve([
              { id: 'p-1', startedAt: new Date('2026-11-07T10:00:00Z') },
            ]),
        };
      },
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: () => {
          Object.assign(row, patch);
          return Promise.resolve();
        },
      }),
    }),
  };
  return { db: db as unknown as Database, row };
}

/** A signer with real keys, kept in memory. */
async function signer() {
  const { generateKeyPairSync } = await import('node:crypto');
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const pem = ec.publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const id = fingerprint(ec.publicKey);
  const { sign } = await import('node:crypto');
  return {
    current: () =>
      Promise.resolve([{ id, algorithm: 'ES384' as const, publicPem: pem }]),
    sign: (bytes: Buffer, keys: { id: string }[]) =>
      keys.map((k) => ({
        algorithm: 'ES384' as const,
        keyId: k.id,
        signature: sign('sha384', bytes, {
          key: ec.privateKey,
          dsaEncoding: 'der',
        }).toString('base64'),
      })),
  } as unknown as SigningService;
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

const actor = {
  subject: 'sub-1',
  username: 'r.okafor',
  sourceAddr: '10.4.0.12',
};
const q = {
  from: new Date('2026-07-01T00:00:00Z'),
  to: new Date('2027-07-01T00:00:00Z'),
  realmIds: ['realm-1'],
};

describe('PackService', () => {
  it('calls on every item a framework maps, and the known gaps always', () => {
    const items = PackService.itemsFor(['cps230']);
    const cps230 = CATALOGUE.frameworks.find((f) => f.id === 'cps230')!;
    const wanted = new Set(cps230.controls.flatMap((c) => c.evidence));
    expect(items).toContain('known-gaps');
    expect(
      items.filter((i) => i !== 'known-gaps').every((i) => wanted.has(i)),
    ).toBe(true);
  });

  it('builds a zip whose every file the signed manifest names by hash, and says what it could not make', async () => {
    const { db, row } = packStore();
    const shared = new Set<object>();
    const evidence = {
      produce: (id: string, _q: unknown, reads: object) => {
        shared.add(reads);
        if (id === 'access-review')
          return Promise.reject(
            new EvidenceUnavailable('Not in this version.'),
          );
        return Promise.resolve({
          files: [
            {
              path: `${id}.csv`,
              type: 'text/csv',
              body:
                id === 'access-changes'
                  ? Readable.from(['at,actor\r\n', '2026-11-07,rhea\r\n'])
                  : Buffer.from(`${id}\r\n`),
            },
          ],
          asOf: 'build' as const,
          source: 'guardian' as const,
          notes: [],
        });
      },
    } as unknown as EvidenceService;
    const packs = new PackService(db, evidence, await signer());

    const { stream } = await packs.build(q, ['soc2'], actor);
    const files = unzip(await collect(stream));
    await new Promise((r) => setImmediate(r));

    const manifestBytes = files.get('manifest.json')!;
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as Manifest;
    expect(manifest).toMatchObject({
      format: 'guardian-evidence-pack/1',
      pack: 'p-1',
      builtBy: 'r.okafor',
      frameworks: ['soc2'],
      realms: ['realm-1'],
    });
    expect(manifest.unavailable).toEqual([
      { id: 'access-review', reason: 'Not in this version.' },
    ]);
    expect(manifest.items.map((i) => i.id)).toEqual(
      PackService.itemsFor(['soc2']).filter((i) => i !== 'access-review'),
    );

    // Every file the manifest names is in the zip with that hash and size.
    for (const f of manifest.files) {
      const body = files.get(f.path)!;
      expect(body).toBeDefined();
      expect(createHash('sha256').update(body).digest('hex')).toBe(f.sha256);
      expect(body.length).toBe(f.bytes);
    }
    expect(files.get('evidence/access-changes.csv')!.toString()).toBe(
      'at,actor\r\n2026-11-07,rhea\r\n',
    );

    // The signature checks with the key the pack carries, over the exact bytes.
    const [key] = manifest.keys;
    const pem = files.get(key.file)!.toString();
    expect(fingerprint(createPublicKey(pem))).toBe(key.id);
    expect(
      verifies(
        'ES384',
        pem,
        manifestBytes,
        files.get('manifest.json.es384.sig')!,
      ),
    ).toBe(true);
    expect(files.get('SHA256SUMS')!.toString()).toContain(
      `  evidence/access-changes.csv\n`,
    );
    expect(files.get('VERIFY.txt')!.toString()).toContain(
      'openssl dgst -sha384 -verify',
    );

    // The record holds those very bytes, settled complete.
    expect(row).toMatchObject({
      status: 'complete',
      manifest: manifestBytes.toString('utf8'),
    });
    // Every item was made with the pack's one set of shared reads.
    expect([...shared]).toEqual([expect.any(Object)]);
  });

  it('fails the download and records the pack aborted when an item fails part way', async () => {
    const { db, row } = packStore();
    const evidence = {
      produce: () =>
        Promise.resolve({
          files: [
            {
              path: 'x.csv',
              type: 'text/csv',
              body: new Readable({
                read() {
                  this.destroy(new Error('database went away'));
                },
              }),
            },
          ],
          asOf: 'period' as const,
          source: 'guardian' as const,
          notes: [],
        }),
    } as unknown as EvidenceService;
    const packs = new PackService(db, evidence, await signer());

    const { stream } = await packs.build(q, ['soc2'], actor);
    await expect(collect(stream)).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(row).toMatchObject({
      status: 'aborted',
      error: 'database went away',
    });
  });

  it('ends the build where it stands when the reader goes, and the read it was streaming with it', async () => {
    const { db, row } = packStore();
    // A log that never ends, as a long period's would not for a while: the
    // reader leaves part way through it.
    const log = new Readable({
      read() {
        this.push(randomBytes(64 * 1024)); // what deflate cannot shrink
      },
    });
    const evidence = {
      produce: () =>
        Promise.resolve({
          files: [{ path: 'x.csv', type: 'text/csv', body: log }],
          asOf: 'period' as const,
          source: 'guardian' as const,
          notes: [],
        }),
    } as unknown as EvidenceService;
    const packs = new PackService(db, evidence, await signer());

    const { stream } = await packs.build(q, ['soc2'], actor);
    let read = 0;
    for await (const chunk of stream) {
      read += (chunk as Buffer).length;
      if (read > 512 * 1024) break; // well into the log: the download is cancelled
    }
    for (let i = 0; i < 100 && row.status === 'building'; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(row).toMatchObject({
      status: 'aborted',
      error: 'The download ended before the pack was complete.',
    });
    expect(log.destroyed).toBe(true);
  });

  it('records a pack still building at start aborted: the last API stopped part way', async () => {
    const swept: Record<string, unknown>[] = [];
    const db = {
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              swept.push(patch);
              return Promise.resolve([{ id: 'p-0' }]);
            },
          }),
        }),
      }),
    } as unknown as Database;
    await new PackService(
      db,
      {} as EvidenceService,
      {} as SigningService,
    ).onApplicationBootstrap();
    expect(swept).toEqual([
      expect.objectContaining({
        status: 'aborted',
        error: 'The API stopped before the pack was complete.',
      }),
    ]);
  });
});
