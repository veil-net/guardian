import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ConfluxNodeService } from './conflux-node.service';

/**
 * Keeps the collector's credential file in step with the fleet.
 *
 * One line per active node that exports — `base64(nodeId:secret)`, the
 * credential half of the `Basic` header in its manifest — in a volume the
 * collector reads and nothing else does. A node is added when it is
 * commissioned and removed when it is revoked — **which is what makes revoking
 * one machine possible at all.** A single shared token would cost rotating
 * every machine in the fleet to revoke one; since an anchor's export block is
 * start-time configuration with no reload, rotating means restarting each of
 * them.
 *
 * **The collector takes each rewrite as it lands.** Its `bearertokenauth`
 * watches this file, so a node commissioned a minute ago reports and a node
 * revoked a minute ago is refused, with no restart. The `basicauth` it replaced
 * read its htpasswd once at start and did neither.
 *
 * ## The secrets are not hashed, and that is the decision
 *
 * Hashing would buy nothing a FIPS-bar deployment could use: the htpasswd hashes
 * collectors understand are bcrypt, md5crypt and SHA-1, none an approved
 * password-storage function, so each would be an exception to register in the
 * compliance package in exchange for defending a threshold nothing else in this
 * design assumes.
 *
 * And what is stored is not a password. It is 256 bits of CSPRNG output, so
 * there is no dictionary to run and nothing to guess — the same argument this
 * codebase already made for storing a node token as a plain SHA-256 with no
 * KDF. The file is 0600 in a volume exactly two containers see, and the same
 * value exists in plaintext in the node's own manifest and in the `conflux.json`
 * on its disk. An attacker who can read this volume has the collector, and the
 * collector is the thing these credentials authenticate to.
 *
 * It is written up in docs/compliance.md as a stated design position rather than
 * a gap, because it is one.
 *
 * ## Rewritten whole, never appended to
 *
 * A revoked node has to *disappear* from the file, and an appender cannot do
 * that. Writing the whole thing from the database on every change means the file
 * is a projection of the table rather than a log of edits that drifts from it —
 * and a drift here is a revoked machine that goes on reporting.
 */
@Injectable()
export class CollectorCredentials implements OnApplicationBootstrap {
  private readonly logger = new Logger(CollectorCredentials.name);

  constructor(
    private readonly nodes: ConfluxNodeService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Written once at boot as well as on every change.
   *
   * The volume survives a container but the database is the truth, and the two
   * can disagree after a restore, a rollback, or a run of the stack with the
   * volume removed. Rewriting it here costs one query and removes the state
   * where a machine revoked while the API was down goes on reporting.
   */
  async onApplicationBootstrap(): Promise<void> {
    const path = this.config.get<string>('guardian.collectorTokens');
    // The htpasswd the `basicauth` collector read, from before the switch: a
    // second copy of every node's secret that nothing reads any more.
    if (path) rmSync(join(dirname(path), 'nodes.htpasswd'), { force: true });

    await this.rewrite();
  }

  /** The last write asked for, which the next one waits behind. */
  private queue: Promise<void> = Promise.resolve();

  /**
   * Rewrites the file, after every write already asked for.
   *
   * One at a time, because each reads the table and then writes: two that
   * overlapped could finish in the other order, and a commissioning's snapshot
   * taken before a revoke committed would put the revoked node's line back
   * after the revoke's own write had taken it out. Every caller asks after its
   * own change has committed, so the last write reads after the last change.
   */
  rewrite(): Promise<void> {
    const next = this.queue.then(() => this.write());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async write(): Promise<void> {
    const path = this.config.get<string>('guardian.collectorTokens');
    if (!path) return;

    let tokens: string[];
    try {
      tokens = await this.nodes.collectorTokens();
    } catch (error) {
      // None ingested yet, say. Not a reason to fail a boot: there are no
      // nodes to authenticate either.
      this.logger.warn(
        `Could not read the collector credentials: ${(error as Error).message}`,
      );

      return;
    }

    // Written beside and renamed over, so the collector never reads a file
    // that is half a fleet. A rename is atomic on the same filesystem; a
    // truncate-and-write is a window in which every node is refused.
    const staging = join(dirname(path), `.${Date.now()}.tokens`);
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(
        staging,
        (tokens.length ? tokens : [unissued()]).map((t) => `${t}\n`).join(''),
        { mode: 0o600 },
      );
      renameSync(staging, path);
    } catch (error) {
      // Not left behind: it holds every node's secret.
      rmSync(staging, { force: true });
      // Logged rather than thrown, and the caller is a commissioning request
      // that has already succeeded. A node that cannot yet report is a smaller
      // failure than a node that was never created but whose manifest was
      // handed over.
      this.logger.error(
        `Could not write ${path}: ${(error as Error).message}. Nodes ` +
          'commissioned since the last successful write will be refused by the ' +
          'collector until this succeeds.',
      );

      return;
    }

    this.logger.log(
      `Wrote ${tokens.length} collector credential(s) to ${path}`,
    );
  }
}

/**
 * The one line written when no node exports: a token nobody was ever given.
 *
 * **Never an empty file**, because the collector reads one as a fault — it
 * refuses to start on it, which is a fresh deployment with no nodes yet, and
 * revoking the last node would hand it the same. And not a fixed placeholder:
 * every line in that file is a working credential, so the stand-in has to be
 * one nobody can send. Random per write, held nowhere.
 */
function unissued(): string {
  return `unissued-${randomBytes(32).toString('base64url')}`;
}
