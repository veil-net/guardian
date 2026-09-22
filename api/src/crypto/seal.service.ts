import {
  Global,
  Injectable,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { GuardianConfig } from '../config/guardian.config';
import { seal, unseal, type Sealed, type SealKey } from './seal';

/**
 * The one sealing key this deployment holds, and the refusal when it has none.
 *
 * Four things are sealed now where one used to be — a realm root seed, a node's
 * identity seed, its renewal secret and its collector secret — so the
 * "unavailable, and here is why" branch was about to be written out four times.
 * A copy of it in each service is three chances to word the refusal differently
 * or, worse, to forget it and throw a `TypeError` about a null key at whichever
 * caller got there first.
 */
@Injectable()
export class SealService {
  constructor(private readonly config: ConfigService) {}

  /**
   * 503 rather than 500, and with the fix in it.
   *
   * A missing key is a deployment that was brought up without `setup.sh`
   * finishing, not a bug — and the operator reading this is the person who can
   * fix it. Nothing this service protects can be created without it, which is
   * deliberate: a secret stored in clear would work, and be quietly worthless.
   */
  private key(): SealKey {
    const key = this.config.get<GuardianConfig['sealKey']>('guardian.sealKey');

    if (!key) {
      throw new ServiceUnavailableException(
        'No sealing key is mounted (SEAL_KEY_FILE). Nothing can be minted ' +
          'without one. Re-run setup.sh.',
      );
    }

    return key;
  }

  seal(plaintext: Buffer): Sealed {
    return seal(plaintext, this.key());
  }

  open(sealed: Sealed): Buffer {
    return unseal(sealed, this.key());
  }

  /** Whether a key is mounted, for the health route and for nothing else. */
  available(): boolean {
    return Boolean(
      this.config.get<GuardianConfig['sealKey']>('guardian.sealKey'),
    );
  }
}

/**
 * Global, because the modules that seal something are exactly the modules that
 * mint something, and that is most of them.
 */
@Global()
@Module({ providers: [SealService], exports: [SealService] })
export class CryptoModule {}
