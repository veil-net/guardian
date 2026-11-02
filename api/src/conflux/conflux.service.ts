import {
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Subscription } from 'rxjs';

import { AnchorBinary, type LiveRelease } from '../anchor/anchor.binary';
import type { ConfluxView } from './conflux.dto';
import { ConfluxPin } from './conflux.pin';
import { SUMS } from './conflux.release';

/** One file served, and where it is. */
export interface ConfluxFile {
  name: string;
  bytes: number;
  sha256: string;
  path: string;
}

/**
 * Every build of the live conflux release, which the machines this guardian
 * commissions install, and its `SHA256SUMS`.
 *
 * **Rebuilt when the live release changes, never per request.** The digests are
 * the ones the release lists, which every file was held to when it was staged
 * (`stageRelease`, `stageLocal`), and the files are never written after that, so a
 * digest computed per download would be the same answer bought again each time.
 *
 * **Nothing here is checked again on the way out, because nothing can be served
 * that was not checked on the way in**: a release is staged whole, its linux build
 * run and asked whether its `anchorctl` is the lockdown build, before it can go
 * live, and a release with an `anchoradmin` build in it is refused there. And no
 * release goes live that this API's own signer has not signed on beneath this
 * guardian's realm (`ConfluxUpdater`), which is what proves the `pin`.
 */
@Injectable()
export class ConfluxService implements OnModuleDestroy {
  private files = new Map<string, ConfluxFile>();
  private shelf: Omit<ConfluxView, 'pin' | 'status'>;
  private readonly switches: Subscription;

  constructor(
    private readonly binary: AnchorBinary,
    private readonly pin: ConfluxPin,
  ) {
    this.shelf = this.stock(binary.live);
    this.switches = binary.changed$.subscribe((live) => {
      this.shelf = this.stock(live);
    });
  }

  onModuleDestroy(): void {
    this.switches.unsubscribe();
  }

  /**
   * What is served, and where the updater stands, read as it is now.
   *
   * Nothing served, on a deployment that runs no conflux, is an empty
   * `binaries`, not a 404 or a 503: an empty array is a fact a client can act
   * on, and a 503 is indistinguishable from an API that is down.
   */
  view(): ConfluxView {
    const live = this.binary.live;

    return {
      ...this.shelf,
      pin: live ? this.pin.pinOf(live.release.anchordSha256) : null,
      status: { ...this.binary.status },
    };
  }

  /**
   * One file, by name.
   *
   * A `Map` lookup against the live release's set, and **the parameter never
   * reaches `join()`**, which is the whole of the traversal defence and stronger
   * than sanitising: a name that is not served cannot name a path at all.
   */
  find(name: string): ConfluxFile {
    const file = this.files.get(name);
    if (!file) throw new NotFoundException(`No conflux file ${name}`);

    return file;
  }

  private stock(live: LiveRelease | null): Omit<ConfluxView, 'pin' | 'status'> {
    const files = new Map<string, ConfluxFile>();

    if (live) {
      for (const asset of live.release.assets) {
        files.set(asset.name, {
          name: asset.name,
          bytes: asset.bytes,
          sha256: asset.sha256,
          path: join(live.dir, asset.name),
        });
      }
      // A few hundred bytes, so read here rather than streamed.
      const sums = readFileSync(join(live.dir, SUMS));
      files.set(SUMS, {
        name: SUMS,
        bytes: sums.length,
        sha256: createHash('sha256').update(sums).digest('hex'),
        path: join(live.dir, SUMS),
      });
    }
    this.files = files;

    const release = live?.release;

    return {
      channel: release?.channel ?? null,
      tag: release?.tag ?? null,
      commit: release?.commit ?? null,
      publishedAt: release?.publishedAt ?? null,
      binaries: (release?.assets ?? []).map((asset) => ({ ...asset })),
    };
  }
}
