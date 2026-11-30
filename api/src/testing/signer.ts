import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AnchorClient } from '../anchor/anchor.client';
import { loadAnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { PINNED_ANCHORD } from './credential';

/**
 * The pinned `anchord` as the API runs its signer, in a directory of its own:
 * for a spec that signs beneath the CI tree's realm (`givenCredential`).
 *
 * `stop` ends the daemon and removes the directory; call it in `afterAll`.
 */
export async function startSigner(
  name: string,
): Promise<{ client: AnchorClient; stop: () => Promise<void> }> {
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
    await daemon.onApplicationShutdown();
    rmSync(runtimeDir, { recursive: true, force: true });
  };

  try {
    await client.ready();
  } catch (error) {
    await stop();
    throw error;
  }

  return { client, stop };
}
