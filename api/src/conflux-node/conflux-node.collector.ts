import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ConfluxNodeService } from './conflux-node.service';

/**
 * Keeps the collector's credential file in step with the fleet.
 *
 * One line per active node that exports, in htpasswd format, in a volume the
 * collector reads and nothing else does. A node is added when it is
 * commissioned and removed when it is revoked — **which is what makes revoking
 * one machine possible at all.** The alternative every collector offers out of
 * the box is a single shared bearer token, and revoking one machine under that
 * costs rotating every machine in the fleet; since an anchor's export block is
 * start-time configuration with no reload, rotating means restarting each of
 * them.
 *
 * ## The secrets are not hashed, and that is the decision
 *
 * `basicauthextension` understands bcrypt, md5crypt and SHA-1. In a deployment
 * built to the FIPS bar all three are **worse than no hash at all**: none is an
 * approved password-storage function, so each would be an exception to register
 * in the compliance package, in exchange for defending a threshold nothing else
 * in this design assumes.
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
    await this.rewrite();
  }

  async rewrite(): Promise<void> {
    const path = this.config.get<string>('guardian.collectorHtpasswd');
    if (!path) return;

    let credentials: { nodeId: string; secret: string }[];
    try {
      credentials = await this.nodes.collectorCredentials();
    } catch (error) {
      // A guardian with no sealing key, or none ingested yet. Neither is a
      // reason to fail a boot: there are no nodes to authenticate either.
      this.logger.warn(
        `Could not read the collector credentials: ${(error as Error).message}`,
      );

      return;
    }

    const body = credentials
      .map(({ nodeId, secret }) => `${nodeId}:${secret}`)
      .join('\n');

    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

      // Written beside and renamed over, so the collector never reads a file
      // that is half a fleet. A rename is atomic on the same filesystem; a
      // truncate-and-write is a window in which every node is refused.
      const staging = join(dirname(path), `.${Date.now()}.htpasswd`);
      writeFileSync(staging, `${body}\n`, { mode: 0o600 });
      renameSync(staging, path);
    } catch (error) {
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
      `Wrote ${credentials.length} collector credential(s) to ${path}`,
    );
  }
}
