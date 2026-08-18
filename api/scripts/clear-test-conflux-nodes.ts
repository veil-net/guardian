/**
 * Removes what mint-test-conflux-nodes.ts left behind: the test realm, the
 * confluxes in it, and every node enrolled against those.
 *
 * **Scoped to a fixed realm name.** The mint script files everything under
 * `test-realm`, so cleanup targets that realm directly — no query across the
 * database, no heuristic, and no way to match a real realm by accident.
 *
 * **Revoked through the services, in the order that matters.** Revoking a
 * conflux is what stops its nodes' tokens resolving, and it revokes them with
 * it; archiving a realm is refused while an active conflux is still in it. So
 * the sequence is conflux, then realm — the same sequence an admin performs
 * through the routes, and the same one that leaves a live client cut off
 * rather than stranded on a row that quietly disappeared. A `DELETE` that ran
 * first would strand it: the callout would stop finding the token, but only
 * after the connection it already holds expires.
 *
 * The rows are then deleted, because test leftovers are not records. That part
 * is not a domain operation — the services archive and revoke, deliberately,
 * since a real deployment's realms are audit history. `--keep-records` stops
 * after the revocation and leaves the archived rows in place.
 *
 * Deletion runs child-first: every foreign key here is `onDelete: 'restrict'`,
 * so a realm cannot be removed out from under its confluxes.
 */
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { inArray } from 'drizzle-orm';
import { loadConfiguration } from '../src/config/configuration';
import guardianConfig from '../src/config/guardian.config';
import { ConfluxModule } from '../src/conflux/conflux.module';
import { ConfluxService } from '../src/conflux/conflux.service';
import { ConfluxNodeModule } from '../src/conflux-node/conflux-node.module';
import { ConfluxNodeService } from '../src/conflux-node/conflux-node.service';
import {
  DatabaseModule,
  DRIZZLE,
  type Database,
} from '../src/database/database.module';
import {
  confluxNodes,
  confluxes as confluxTable,
  realms as realmTable,
} from '../src/database/schema';
import { RealmModule } from '../src/realm/realm.module';
import { RealmService } from '../src/realm/realm.service';

/**
 * The context this runs in: the real services, not a hand-assembled artifact.
 *
 * `RealmService`, `ConfluxService` and `ConfluxNodeService` are the same
 * classes the HTTP routes call, so what happens here is what enrolment does —
 * same sealing, same nkey minting, same subject scheme, same `formatVersion`.
 * A script that built a credential itself would be free to disagree with the
 * API, and would do so silently the first time either changed.
 *
 * It is not `AppModule`, and the two omissions are deliberate:
 *
 * - **`AuthModule` and the guards.** There is no request here to authorise.
 *   The subject below is what lands in the audit columns instead.
 * - **`TransmatModule`.** Booting it would open a *second* `transmat`
 *   responder on the deployment's own node for as long as this ran, answering
 *   auth callouts beside the API's. Nothing here needs the callout, so the
 *   callout is not started.
 *
 * `DatabaseModule` is imported as it is, migrations and all: it is the only way
 * to get the handle the services expect, and re-running the migrator against an
 * already-migrated database is a no-op.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [loadConfiguration, guardianConfig],
      cache: true,
    }),
    DatabaseModule,
    RealmModule,
    ConfluxModule,
    ConfluxNodeModule,
  ],
})
class ScriptModule {}

/**
 * What lands in `createdBy`, `issuedBy` and `revokedBy`. A real subject is a
 * Keycloak `sub`; naming the script instead is honest about what made these
 * rows, and makes test leftovers recognisable in a listing.
 */
const SCRIPT_SUBJECT = 'script:test-conflux-nodes';

/** console, not Nest's `Logger`: the context below is booted at `error` only. */
const log = (label: string, value: string): void =>
  console.log(`    ${label.padEnd(9)} ${value}`);

type Args = {
  realm: string;
  dryRun: boolean;
  keepRecords: boolean;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { realm: 'test-realm', dryRun: false, keepRecords: false };

  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--realm': {
        const value = argv[i + 1];
        if (!value) throw new Error('--realm needs a value');
        args.realm = value;
        i += 1;
        break;
      }
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--keep-records':
        args.keepRecords = true;
        break;
      default:
        throw new Error(`unknown argument: ${argv[i]}`);
    }
  }

  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  // `error` only: this boots the application's database layer, and its startup
  // chatter would bury the one thing the caller ran it for.
  const app = await NestFactory.createApplicationContext(ScriptModule, {
    logger: ['error'],
  });

  try {
    const realms = app.get(RealmService);
    const confluxes = app.get(ConfluxService);
    const nodes = app.get(ConfluxNodeService);
    const db = app.get<Database>(DRIZZLE);

    // Every status, not just active: a run interrupted half way leaves an
    // archived realm behind, and skipping it would mean the next run never
    // finishes the job.
    const matches = (await realms.findAll()).filter(
      (realm) => realm.name === args.realm,
    );

    if (matches.length === 0) {
      console.log(`    no realm named "${args.realm}" — nothing to clear`);
      return;
    }

    for (const realm of matches) {
      log(
        'realm',
        `${realm.name}  ${realm.cidr}  ${realm.id}  (${realm.status})`,
      );

      const all = await confluxes.findAll(realm.id);
      for (const conflux of all) {
        const enrolled = await nodes.findAll(conflux.id);
        const active = enrolled.filter((node) => node.status === 'active');

        log(
          'conflux',
          `${conflux.name}  ${conflux.address}  (${conflux.status}, ` +
            `${enrolled.length} node${enrolled.length === 1 ? '' : 's'}, ` +
            `${active.length} active)`,
        );
        for (const node of enrolled) log('', `  ${node.name}  ${node.status}`);

        if (args.dryRun) continue;

        // Revoking the conflux revokes its nodes in the same transaction, so
        // there is no window where the address is dead and a token on it is
        // still resolvable.
        if (conflux.status === 'active') {
          const { nodesRevoked } = await confluxes.revoke(
            realm.id,
            conflux.id,
            SCRIPT_SUBJECT,
          );
          log('', `  revoked, with ${nodesRevoked} node(s)`);
        }
      }

      if (args.dryRun) continue;

      if (realm.status === 'active') {
        await realms.archive(realm.id);
        log('', '  realm archived');
      }

      if (args.keepRecords) continue;

      const confluxIds = all.map((conflux) => conflux.id);
      if (confluxIds.length > 0) {
        await db
          .delete(confluxNodes)
          .where(inArray(confluxNodes.confluxId, confluxIds));
        await db
          .delete(confluxTable)
          .where(inArray(confluxTable.id, confluxIds));
      }
      await db.delete(realmTable).where(inArray(realmTable.id, [realm.id]));
      log('', '  rows deleted');
    }

    if (args.dryRun) console.log('\n    --dry-run: nothing was changed');
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  // The whole chain, not just the top. Drizzle wraps a driver error in one
  // naming the statement, and the statement is never the interesting half --
  // "Failed query: CREATE SCHEMA" says nothing that `permission denied` or
  // `self-signed certificate` does not say better.
  const chain: string[] = [];
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    const message = (e as Error).message;
    if (message && !chain.includes(message)) chain.push(message);
  }
  console.error(`\nfatal ${chain.join('\n      caused by: ')}`);
  process.exit(1);
});
