/**
 * Mints conflux node credentials against the locally deployed guardian, for
 * testing a conflux implementation without a browser, a token, or the BFF.
 *
 * It goes through the real services rather than around them — see the module
 * below for what that means, and what it deliberately does not boot.
 *
 * Everything is filed under **one realm with a fixed name**, `test-realm`, so
 * cleanup can target it directly: no query, no heuristic, and no way to match a
 * real realm by accident. The realm and its conflux are reused across runs;
 * only the nodes are new, because a node *is* the enrolment and there is no
 * re-issue.
 *
 * Two files per node, and the second is often absent by design:
 *
 * - `<node>-guardian.cred` connects to this deployment's own leaf node. Needs
 *   `VEILNET_NODE_PUBLIC_URL` — without it the deployment has published no
 *   address for that node and there is nothing to put in the artifact.
 * - `<node>-traveller.cred` connects straight to the traveller. Only on a
 *   `relay` tier; a `free` guardian has no such path to describe.
 *
 * Run it through ./script-mint-test-conflux-nodes.sh, which is what puts this
 * on the deployment's own network with its secrets mounted.
 */
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadConfiguration } from '../src/config/configuration';
import guardianConfig from '../src/config/guardian.config';
import { ConfluxModule } from '../src/conflux/conflux.module';
import { ConfluxService } from '../src/conflux/conflux.service';
import { ConfluxNodeModule } from '../src/conflux-node/conflux-node.module';
import {
  ConfluxNodeService,
  type IssuedConfluxNode,
} from '../src/conflux-node/conflux-node.service';
import { DatabaseModule } from '../src/database/database.module';
import { RealmModule } from '../src/realm/realm.module';
import { RealmService, type Realm } from '../src/realm/realm.service';

type Kind = 'guardian' | 'traveller' | 'both';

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
  cidr: string;
  conflux: string;
  node: string;
  count: number;
  out: string;
  kind: Kind;
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    realm: 'test-realm',
    // Carrier-grade NAT space: routable nowhere on the public internet, and
    // far enough from the 10/8 and 192.168/16 a deployment's own network is
    // likely to use that a test realm cannot collide with a real one.
    cidr: '100.64.0.0/16',
    conflux: 'test-conflux',
    node: 'test-node',
    count: 1,
    out: '.',
    kind: 'both',
  };

  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!value) throw new Error(`${flag} needs a value`);

    switch (flag) {
      case '--realm':
        args.realm = value;
        break;
      case '--cidr':
        args.cidr = value;
        break;
      case '--conflux':
        args.conflux = value;
        break;
      case '--node':
        args.node = value;
        break;
      case '--count': {
        const count = Number.parseInt(value, 10);
        if (!Number.isInteger(count) || count < 1 || count > 64) {
          throw new Error(`--count must be between 1 and 64, got ${value}`);
        }
        args.count = count;
        break;
      }
      case '--out':
        args.out = value;
        break;
      case '--kind':
        if (value !== 'guardian' && value !== 'traveller' && value !== 'both') {
          throw new Error(`--kind must be guardian, traveller or both`);
        }
        args.kind = value;
        break;
      default:
        throw new Error(`unknown argument: ${flag}`);
    }
  }

  return args;
}

/**
 * The realm every test node is filed under, created on the first run.
 *
 * Matched by name among *active* realms only, which is what makes the clear
 * script's archive-and-delete leave a clean slate: the unique index covers
 * active rows, so an archived `test-realm` neither blocks this nor is found by
 * it.
 */
async function ensureRealm(
  realms: RealmService,
  name: string,
  cidr: string,
): Promise<{ realm: Realm; created: boolean }> {
  const existing = (await realms.findAll('active')).find(
    (candidate) => candidate.name === name,
  );
  if (existing) return { realm: existing, created: false };

  return {
    realm: await realms.create(
      name,
      'Test fixture. Created by script-mint-test-conflux-nodes.sh.',
      cidr,
      SCRIPT_SUBJECT,
    ),
    created: true,
  };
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

    const { realm, created } = await ensureRealm(realms, args.realm, args.cidr);
    log('realm', `${realm.name}  ${realm.cidr}  ${realm.id}`);
    if (created) log('', '(created — first run against this deployment)');

    // Reused, not re-created. Many nodes may hold the same address, and that is
    // the interesting case to test: siblings on one conflux, each with its own
    // token and its own subject.
    const active = await confluxes.findAll(realm.id, 'active');
    const conflux =
      active.find((candidate) => candidate.name === args.conflux) ??
      (await confluxes.create(
        realm.id,
        args.conflux,
        'Test fixture. Created by script-mint-test-conflux-nodes.sh.',
        SCRIPT_SUBJECT,
      ));
    log('conflux', `${conflux.name}  ${conflux.address}  ${conflux.id}`);

    // Names are unique among a conflux's *active* nodes, so a second run with
    // the same base name would collide. The suffix continues past whatever is
    // already enrolled rather than restarting at 1.
    const taken = new Set(
      (await nodes.findAll(conflux.id, 'active')).map((node) => node.name),
    );
    const issued: IssuedConfluxNode[] = [];
    for (let i = 0, suffix = 1; i < args.count; i += 1) {
      let name = `${args.node}-${suffix}`;
      while (taken.has(name)) {
        suffix += 1;
        name = `${args.node}-${suffix}`;
      }
      taken.add(name);
      suffix += 1;

      issued.push(
        await nodes.issue(
          realm,
          conflux,
          name,
          'Test fixture. Enrolled by script-mint-test-conflux-nodes.sh.',
          SCRIPT_SUBJECT,
        ),
      );
    }

    console.log('');
    const written: string[] = [];
    const missing = new Set<string>();

    for (const node of issued) {
      log('node', `${node.name}  ${node.id}`);

      for (const kind of ['guardian', 'traveller'] as const) {
        if (args.kind !== 'both' && args.kind !== kind) continue;

        const credential = node.credentials[kind];
        if (!credential) {
          missing.add(kind);
          continue;
        }

        const path = join(args.out, `${node.name}-${kind}.cred`);
        // 0600: decoded, this is a plaintext credential carrying the node's
        // token and its realm's shared secret. The base64 is packaging.
        writeFileSync(path, credential, { encoding: 'utf8', mode: 0o600 });
        written.push(path);
        // The name only: the directory this lands in is a mount, so the path
        // here is the container's and naming it would send the caller looking
        // for a directory that exists nowhere they can see.
        log('', basename(path));
      }
    }

    console.log('');
    for (const kind of missing) {
      if (kind === 'guardian') {
        console.log(
          '    no guardian credential: this deployment publishes no address for its\n' +
            '    own leaf node. Set VEILNET_NODE_PUBLIC_URL in .env, or pass\n' +
            '    --node-public-url to the shell script.',
        );
      } else {
        console.log(
          '    no traveller credential: this guardian is not on a relay tier, so\n' +
            '    there is no path through the traveller to describe.',
        );
      }
    }

    if (written.length === 0) {
      throw new Error(
        'nothing was written — neither path is available on this deployment',
      );
    }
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
