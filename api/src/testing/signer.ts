import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ChannelCredentials } from '@grpc/grpc-js';

import { openChannel, stubOptions, unary } from '../anchor/anchor.channel';
import { AnchorClient } from '../anchor/anchor.client';
import { loadAnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import {
  CredentialsClient,
  type DeriveAnchorIdResponse,
} from '../anchor/gen/anchor/v1/credentials';
import { PINNED_ANCHORD } from './credential';

/**
 * The pinned `anchord` as the API runs its signer, in a directory of its own:
 * for a spec that signs beneath the CI tree's realm (`givenCredential`).
 *
 * `stop` closes the client, ends the daemon and removes the directory; call
 * it in `afterAll`.
 * `anchorIdOf` asks it which AnchorID an identity derives: a call the API
 * never makes, since it only ever draws an identity and is told its id, and
 * one a spec needs to hold a stored identity to the chain beside it.
 */
export async function startSigner(name: string): Promise<{
  client: AnchorClient;
  stop: () => Promise<void>;
  anchorIdOf: (identity: Buffer) => Promise<string>;
}> {
  // Under the system's temporary directory: a socket's path is capped near
  // 104 bytes, which a checkout's own depth can pass.
  const runtimeDir = mkdtempSync(join(tmpdir(), `guardian-${name}-`));
  const config = {
    ...loadAnchorConfig({}),
    binary: PINNED_ANCHORD,
    runtimeDir,
    credentialsDir: join(runtimeDir, 'creds'),
    socketPath: join(runtimeDir, 'd.sock'),
    tokenFile: join(runtimeDir, 'token'),
    pidFile: join(runtimeDir, 'anchord.pid'),
  };
  const daemon = new AnchorDaemon(config);
  const client = new AnchorClient(daemon, config);
  const stop = async () => {
    client.onApplicationShutdown();
    await daemon.onApplicationShutdown();
    rmSync(runtimeDir, { recursive: true, force: true });
  };

  try {
    await client.ready();
  } catch (error) {
    await stop();
    throw error;
  }

  const anchorIdOf = async (identity: Buffer) => {
    const channel = openChannel(config.socketPath);
    const stub = new CredentialsClient(
      '',
      ChannelCredentials.createInsecure(),
      stubOptions(channel, daemon.token()),
    );
    try {
      const { id } = await unary<DeriveAnchorIdResponse>(
        config.callTimeoutMs,
        (md, opts, cb) =>
          stub.deriveAnchorId(
            { identity: { source: { $case: 'inline', inline: identity } } },
            md,
            opts,
            cb,
          ),
      );
      return id;
    } finally {
      channel.close();
    }
  };

  return { client, stop, anchorIdOf };
}
