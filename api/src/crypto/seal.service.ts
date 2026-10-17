import { Global, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { GuardianConfig } from '../config/guardian.config';
import { seal, unseal, type Sealed, type SealKey } from './seal';

/**
 * The one sealing key this deployment holds, loaded and checked at boot
 * (`loadGuardianConfig` refuses to start without it). Everything the database
 * keeps that is secret goes through here: a realm's root seed, the telemetry
 * secret, this guardian's renewal token, and each node's identity seed,
 * renewal secret, collector secret and compartments.
 */
@Injectable()
export class SealService {
  private readonly key: SealKey;

  constructor(config: ConfigService) {
    this.key = config.getOrThrow<GuardianConfig['sealKey']>('guardian.sealKey');
  }

  seal(plaintext: Buffer): Sealed {
    return seal(plaintext, this.key);
  }

  open(sealed: Sealed): Buffer {
    return unseal(sealed, this.key);
  }
}

/**
 * Global, because the modules that seal something are exactly the modules that
 * mint something, and that is most of them.
 */
@Global()
@Module({ providers: [SealService], exports: [SealService] })
export class CryptoModule {}
