import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

import { toSealKey } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';

/**
 * The seal itself, under a key of its own, for a spec whose path seals or
 * opens a column: each seal and each open there names its place as a
 * deployment's does (`sealedAt`), so one that named another place would not
 * open, and the spec fails where a stand-in that ignored the place would pass.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
export const testSealer = (): SealService =>
  new SealService(
    new ConfigService({
      guardian: { sealKey: toSealKey(randomBytes(32).toString('base64'), 1) },
    }),
  );
