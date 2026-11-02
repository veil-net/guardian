import { NotFoundException } from '@nestjs/common';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Subject } from 'rxjs';

import type { AnchorBinary, LiveRelease } from '../anchor/anchor.binary';
import { sha256Of, withSums } from '../testing/conflux.fake';
import type { ConfluxStatus } from './conflux.dto';
import type { ConfluxPin } from './conflux.pin';
import { ConfluxService } from './conflux.service';

const PIN = `realm${'a'.repeat(52)}`;

/** traveller's release.service.spec.ts covers the same shelf. */
describe('ConfluxService', () => {
  let dir: string;

  const live = (tag: string, names: string[]): LiveRelease => {
    const set = mkdtempSync(join(dir, `${tag}-`));
    const files: Record<string, string> = {};
    for (const name of names) {
      files[name] = join(set, name);
      writeFileSync(files[name], `${tag} ${name}`);
    }
    withSums(set, files);

    return {
      dir: set,
      source: 'update',
      release: {
        channel: 'dev-latest',
        tag,
        id: 7,
        commit: 'c'.repeat(40),
        publishedAt: '2026-11-01T16:33:17Z',
        anchordSha256: 'd'.repeat(64),
        anchorctlSha256: 'e'.repeat(64),
        assets: names.map((name) => ({
          name,
          os: name.split('-')[1],
          arch: name.split('-')[2].replace('.exe', ''),
          bytes: `${tag} ${name}`.length,
          sha256: sha256Of(files[name]),
        })),
      },
    };
  };

  const service = (current: LiveRelease | null, proven = true) => {
    const changed$ = new Subject<LiveRelease>();
    const status = {
      channel: current?.release.channel ?? null,
      checkedAt: null,
      refused: null,
    } as unknown as ConfluxStatus;
    const shelf = new ConfluxService(
      { live: current, changed$, status } as unknown as AnchorBinary,
      {
        pinOf: (anchord: string) =>
          proven && anchord === 'd'.repeat(64) ? PIN : null,
      } as unknown as ConfluxPin,
    );

    return { shelf, changed$, status };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'conflux-shelf-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists every build of the live release, with the digests it lists and the proven pin', () => {
    const current = live('dev-latest', [
      'conflux-linux-amd64',
      'conflux-windows-amd64.exe',
    ]);
    const { shelf } = service(current);

    expect(shelf.view()).toEqual({
      channel: 'dev-latest',
      tag: 'dev-latest',
      commit: 'c'.repeat(40),
      publishedAt: '2026-11-01T16:33:17Z',
      pin: PIN,
      binaries: current.release.assets,
      status: { channel: 'dev-latest', checkedAt: null, refused: null },
    });
    expect(shelf.view().binaries.map((b) => [b.os, b.arch])).toEqual([
      ['linux', 'amd64'],
      ['windows', 'amd64'],
    ]);
  });

  it('names no pin until one has been proven on the anchord it carries', () => {
    const { shelf } = service(
      live('dev-latest', ['conflux-linux-amd64']),
      false,
    );

    expect(shelf.view().pin).toBeNull();
  });

  it('finds a build and SHA256SUMS by name, and nothing else', () => {
    const current = live('dev-latest', ['conflux-linux-amd64']);
    const { shelf } = service(current);

    expect(shelf.find('conflux-linux-amd64').path).toBe(
      join(current.dir, 'conflux-linux-amd64'),
    );
    expect(shelf.find('SHA256SUMS').sha256).toBe(
      sha256Of(join(current.dir, 'SHA256SUMS')),
    );
    // Never a path: a name not served names nothing, and `..` is one.
    expect(() => shelf.find('../release.json')).toThrow(NotFoundException);
    expect(() => shelf.find('anchord')).toThrow(NotFoundException);
    expect(() => shelf.find('anchorctl')).toThrow(NotFoundException);
  });

  it('moves with the live release', () => {
    const { shelf, changed$ } = service(
      live('dev-latest', ['conflux-linux-amd64']),
    );
    const next = live('dev-latest', [
      'conflux-linux-amd64',
      'conflux-darwin-arm64',
    ]);

    changed$.next(next);

    expect(shelf.view().binaries.map((b) => b.name)).toEqual([
      'conflux-linux-amd64',
      'conflux-darwin-arm64',
    ]);
    expect(shelf.find('conflux-darwin-arm64').path).toBe(
      join(next.dir, 'conflux-darwin-arm64'),
    );
  });

  it('says where the updater stands as it is now, not as it was when stocked', () => {
    const { shelf, status } = service(
      live('dev-latest', ['conflux-linux-amd64']),
    );

    status.checkedAt = '2026-11-02T06:00:00.000Z';

    expect(shelf.view().status.checkedAt).toBe('2026-11-02T06:00:00.000Z');
  });

  it('is empty, and says so with a 200, where no conflux runs', () => {
    const { shelf } = service(null);

    expect(shelf.view()).toEqual({
      channel: null,
      tag: null,
      commit: null,
      publishedAt: null,
      pin: null,
      binaries: [],
      status: { channel: null, checkedAt: null, refused: null },
    });
    expect(() => shelf.find('conflux-linux-amd64')).toThrow(NotFoundException);
  });
});
