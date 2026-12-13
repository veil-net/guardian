import { Readable } from 'node:stream';

import type { Database } from '../../database/database.module';
import { evidenceDownloads } from '../../database/schema';
import type { EvidenceService } from './evidence.service';
import { recordDownload } from './download';
import { PackService } from './pack.service';
import type { SigningService } from './signing.service';

/** `evidence_downloads` alone: what was inserted, and the row it answers. */
function downloads(fail?: Error) {
  const rows: Record<string, unknown>[] = [];
  const at = new Date('2026-09-23T05:48:00.000Z');
  const db = {
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => ({
        returning: () => {
          if (table !== evidenceDownloads)
            return Promise.reject(new Error('another table'));
          if (fail) return Promise.reject(fail);
          rows.push(v);
          return Promise.resolve([{ id: `d-${rows.length}`, at }]);
        },
      }),
    }),
  };
  return { db: db as unknown as Database, rows, at };
}

const actor = {
  subject: 'sub-1',
  username: 'r.okafor',
  sourceAddr: '10.4.0.12',
};

describe('recordDownload', () => {
  it('writes who, from where, the item, its period and realm, and answers the row', async () => {
    const { db, rows, at } = downloads();
    const from = new Date('2026-07-01T00:00:00Z');
    await expect(
      recordDownload(db, actor, {
        item: 'cbom',
        from,
        to: null,
        realmId: 'realm-1',
      }),
    ).resolves.toEqual({ id: 'd-1', at });
    expect(rows).toEqual([
      {
        actorSubject: 'sub-1',
        actorUsername: 'r.okafor',
        sourceAddr: '10.4.0.12',
        item: 'cbom',
        periodFrom: from,
        periodTo: null,
        realmId: 'realm-1',
        narrativeId: null,
      },
    ]);
  });
});

describe('PackService.download', () => {
  const produced = (body: Buffer | Readable) =>
    ({
      produce: () =>
        Promise.resolve({
          files: [{ path: 'x.csv', type: 'text/csv', body }],
          asOf: 'period',
          source: 'guardian',
          notes: [],
        }),
    }) as unknown as EvidenceService;

  it('records the item, its period and its one realm before it answers', async () => {
    const { db, rows } = downloads();
    const packs = new PackService(
      db,
      produced(Buffer.from('a\r\n')),
      {} as SigningService,
    );
    const to = new Date('2026-09-23T00:00:00Z');
    await packs.download(
      'access-changes',
      { to, realmIds: ['realm-1'] },
      actor,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        item: 'access-changes',
        periodFrom: null,
        periodTo: to,
        realmId: 'realm-1',
      }),
    ]);

    // Every realm, or several, is no one realm.
    await packs.download(
      'access-changes',
      { realmIds: ['realm-1', 'realm-2'] },
      actor,
    );
    expect(rows[1]).toEqual(expect.objectContaining({ realmId: null }));
  });

  it('ends a streamed file and sends nothing when the record fails', async () => {
    const { db } = downloads(new Error('database went away'));
    const body = Readable.from(['at,actor\r\n']);
    const packs = new PackService(db, produced(body), {} as SigningService);
    await expect(
      packs.download('access-changes', { realmIds: [] }, actor),
    ).rejects.toThrow('database went away');
    expect(body.destroyed).toBe(true);
  });
});
