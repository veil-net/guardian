import {
  Server,
  ServerCredentials,
  type Metadata,
  type UntypedServiceImplementation,
} from '@grpc/grpc-js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Subject } from 'rxjs';

import { AdminNodeClient } from '../observability/admin-node.client';
import { AnchorClient } from './anchor.client';
import { loadAnchorConfig, type AnchorConfig } from './anchor.config';
import type { AnchorDaemon } from './anchor.daemon';
import {
  CredentialsService,
  GenerateIdentityResponse,
} from './gen/anchor/v1/credentials';
import { LifecycleService, StopResponse } from './gen/anchor/v1/lifecycle';

/**
 * The bearer token a call presents is the one of the daemon its channel was
 * opened for, never one a successor has drawn since: a successor's channel is
 * opened at its `started$`, and before then a call on the old channel must not
 * reach it. An admin node's successor hosts no anchor until that start runs.
 *
 * A gRPC stand-in on the socket records what each call presents, and a daemon
 * stand-in draws a new token as a spawn does, before it listens.
 */
describe('the channel to an anchord', () => {
  let dir: string;
  let server: Server;
  let presented: string[];
  let token: string;
  let started$: Subject<number>;
  let config: AnchorConfig;

  const daemon = () =>
    ({
      ensureStarted: () => Promise.resolve(),
      started$,
      token: () => token,
    }) as unknown as AnchorDaemon;

  /** Answers `method` with `response`, recording the bearer it was sent. */
  const recording = (
    method: string,
    response: object,
  ): UntypedServiceImplementation => ({
    [method]: (
      call: { metadata: Metadata },
      callback: (error: null, response: object) => void,
    ) => {
      presented.push(String(call.metadata.get('authorization')[0]));
      callback(null, response);
    },
  });

  beforeEach(async () => {
    // Under /tmp, because a Unix socket path is capped near 104 bytes.
    dir = mkdtempSync('/tmp/grd-channel-');
    presented = [];
    token = 'first';
    started$ = new Subject<number>();
    config = {
      ...loadAnchorConfig({}),
      socketPath: join(dir, 'd.sock'),
      startTimeoutMs: 5_000,
      callTimeoutMs: 5_000,
    };
    server = new Server();
    server.addService(
      CredentialsService,
      recording('generateIdentity', GenerateIdentityResponse.fromPartial({})),
    );
    server.addService(
      LifecycleService,
      recording('stop', StopResponse.fromPartial({})),
    );
    await new Promise<void>((resolve, reject) =>
      server.bindAsync(
        `unix://${config.socketPath}`,
        ServerCredentials.createInsecure(),
        (error) => (error ? reject(error) : resolve()),
      ),
    );
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.tryShutdown(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("presents the signer's token it was opened with until the next daemon has listened", async () => {
    const client = new AnchorClient(daemon(), config);
    await client.ready();

    await client.generateIdentity();
    // A successor has drawn its token, and has not listened yet.
    token = 'second';
    await client.generateIdentity();
    started$.next(2);
    await client.generateIdentity();
    client.onApplicationShutdown();

    expect(presented).toEqual([
      'Bearer first',
      'Bearer first',
      'Bearer second',
    ]);
  });

  it("presents an admin node's token it was opened with until the next daemon has listened", async () => {
    const client = new AdminNodeClient(daemon(), config);
    await client.connect(() => undefined);

    await client.stop();
    token = 'second';
    await client.stop();
    started$.next(2);
    await client.stop();
    client.close();

    expect(presented).toEqual([
      'Bearer first',
      'Bearer first',
      'Bearer second',
    ]);
  });
});
