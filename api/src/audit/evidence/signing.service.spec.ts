import { PgDialect } from 'drizzle-orm/pg-core';
import { createPublicKey } from 'node:crypto';

import type { SealService } from '../../crypto/seal.service';
import type { Database } from '../../database/database.module';
import type { SigningKeyRow } from '../../database/schema';
import {
  fingerprint,
  hasMlDsa,
  SigningService,
  verifies,
} from './signing.service';

const dialect = new PgDialect();

/** `signing_keys`, enough for the service: insert, update, and its two reads. */
function keyStore() {
  const rows: SigningKeyRow[] = [];
  const db = {
    insert: () => ({
      values: (
        v: Omit<SigningKeyRow, 'createdAt' | 'retiredAt' | 'retiredBy'>,
      ) => ({
        onConflictDoNothing: () => {
          if (!rows.some((r) => r.algorithm === v.algorithm && !r.retiredAt)) {
            rows.push({
              ...v,
              createdAt: new Date(Date.now() + rows.length),
              retiredAt: null,
              retiredBy: null,
            });
          }
          return Promise.resolve();
        },
      }),
    }),
    update: () => ({
      set: (patch: Partial<SigningKeyRow>) => ({
        where: () => {
          for (const r of rows) if (!r.retiredAt) Object.assign(r, patch);
          return Promise.resolve();
        },
      }),
    }),
    select: () => ({
      from: () => ({
        // The keys in use: every one (no parameter), or the algorithm's.
        where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => {
          const params = dialect.sqlToQuery(cond).params;
          return Promise.resolve(
            rows.filter(
              (r) =>
                !r.retiredAt &&
                (params.length === 0 || params.includes(r.algorithm)),
            ),
          );
        },
        orderBy: () =>
          Promise.resolve(
            [...rows].sort(
              (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
            ),
          ),
      }),
    }),
  };
  return { db: db as unknown as Database, rows };
}

const seal = {
  seal: (b: Buffer) => ({ v: 1, iv: '', tag: '', ct: b.toString('base64') }),
  open: (s: { ct: string }) => Buffer.from(s.ct, 'base64'),
} as unknown as SealService;

describe('SigningService', () => {
  it('makes one key per algorithm once, its id the SPKI fingerprint, its private half sealed', async () => {
    const { db, rows } = keyStore();
    const service = new SigningService(db, seal);
    await service.ensureKeys();
    await service.ensureKeys();

    expect(rows.map((r) => r.algorithm)).toEqual(
      hasMlDsa() ? ['ES384', 'ML-DSA-87'] : ['ES384'],
    );
    for (const r of rows) {
      expect(r.id).toBe(fingerprint(createPublicKey(r.publicPem)));
      expect(JSON.stringify(r.privateKey)).not.toContain('PRIVATE KEY');
    }
  });

  it('signs the exact bytes so the public key checks them, and nothing else', async () => {
    const { db, rows } = keyStore();
    const service = new SigningService(db, seal);
    const bytes = Buffer.from('{"pack":"p1"}\n');
    const signed = service.sign(bytes, await service.current());

    expect(signed.map((s) => s.algorithm)).toEqual(service.algorithms);
    for (const s of signed) {
      const key = rows.find((r) => r.id === s.keyId)!;
      const sig = Buffer.from(s.signature, 'base64');
      expect(verifies(s.algorithm, key.publicPem, bytes, sig)).toBe(true);
      expect(
        verifies(
          s.algorithm,
          key.publicPem,
          Buffer.from('{"pack":"p2"}\n'),
          sig,
        ),
      ).toBe(false);
    }
    // ES384 is DER, what `openssl dgst -sha384 -verify` reads.
    expect(Buffer.from(signed[0].signature, 'base64')[0]).toBe(0x30);
  });

  it('retires the keys in use on rotation, keeps them listed, and signs with the new ones', async () => {
    const { db } = keyStore();
    const service = new SigningService(db, seal);
    const [before] = service.sign(Buffer.from('a'), await service.current());

    const active = await service.rotate({
      subject: 'sub-r',
      username: 'r.okafor',
    });
    const all = await service.keys();
    const [after] = service.sign(Buffer.from('a'), await service.current());

    expect(active.every((k) => k.retiredAt === null)).toBe(true);
    expect(all.find((k) => k.id === before.keyId)?.retiredAt).not.toBeNull();
    expect(after.keyId).not.toBe(before.keyId);
  });

  it('runs ML-DSA-87 where the runtime has it', () => {
    // CI's unit image is Node 26 on OpenSSL 3.5: it must.
    if (Number(process.versions.node.split('.')[0]) >= 26)
      expect(hasMlDsa()).toBe(true);
  });
});
