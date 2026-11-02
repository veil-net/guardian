import { readFileSync } from 'node:fs';

import { registerAs } from '@nestjs/config';

/**
 * The bearer the collector presents when it hands over observed flows:
 * `secrets/inventory_token`, which setup.sh generates and compose mounts into
 * the API and the collector and nothing else.
 *
 * **Absent is a supported state**, as it is for the accounts client: an API
 * started without it (the unit specs, a stack from before the secret) boots,
 * and the ingestion route answers 503 naming the fix. Shorter than 32
 * characters is refused at boot rather than accepted as a credential.
 */
export interface InventoryConfig {
  token: string | null;
}

export const INVENTORY_CONFIG = 'inventory';

export function loadInventoryConfig(
  env: NodeJS.ProcessEnv = process.env,
): InventoryConfig {
  const path = env.GUARDIAN_INVENTORY_TOKEN_FILE;
  if (!path) return { token: null };

  let token: string;
  try {
    token = readFileSync(path, 'utf8').trim();
  } catch (cause) {
    throw new Error(
      `GUARDIAN_INVENTORY_TOKEN_FILE points at ${path}, which is unreadable`,
      { cause },
    );
  }
  if (token.length < 32) {
    throw new Error(
      `GUARDIAN_INVENTORY_TOKEN_FILE holds ${token.length} characters, and a ` +
        'token wants at least 32: re-run setup.sh, which generates one.',
    );
  }

  return { token };
}

export default registerAs(INVENTORY_CONFIG, () => loadInventoryConfig());
