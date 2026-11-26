import { registerAs } from '@nestjs/config';

import { readOptionalFile } from '../config/guardian.config';

/**
 * The bearer the collector presents when it hands over observed flows:
 * `secrets/inventory_token`, which setup.sh generates and compose mounts into
 * the API and the collector and nothing else.
 *
 * Required: setup.sh always draws it and compose will not start without it, so
 * an API without one is refused at boot, as one with a token shorter than 32
 * characters is, rather than accepting either as a credential.
 */
export interface InventoryConfig {
  token: string;
}

export const INVENTORY_CONFIG = 'inventory';

export function loadInventoryConfig(
  env: NodeJS.ProcessEnv = process.env,
): InventoryConfig {
  const token = readOptionalFile(env, 'GUARDIAN_INVENTORY_TOKEN_FILE');
  if (!token) {
    throw new Error(
      'GUARDIAN_INVENTORY_TOKEN_FILE names no token. setup.sh generates one ' +
        'at secrets/inventory_token and compose mounts it; re-run setup.sh.',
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
