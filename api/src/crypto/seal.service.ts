import { Global, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { GuardianConfig } from '../config/guardian.config';
import { seal, unseal, type Sealed, type SealKey } from './seal';

/**
 * The one sealing key this deployment holds, loaded and checked at boot
 * (`loadGuardianConfig` refuses to start without it). Everything the database
 * keeps that is secret goes through here, each value sealed for its own row and
 * column (`sealedAt`): each realm's root seed, each admin node's and each node's
 * identity seed, each node's renewal secret, collector secret, saved S3 secret
 * (`nodes.data_s3_secret_sealed`), compartments and
 * the move it holds, the telemetry secret and this guardian's renewal token,
 * each certificate authority's key passphrase, the evidence signing keys,
 * IdP connector secrets (`idp_connectors.sealed_client_secret`,
 * `idp_connectors.sealed_webhook_secret`, `idp_connectors.sealed_scim_token`),
 * and SIEM forwarder bearer tokens (`siem_forwarders.sealed_auth_token`).
 */
@Injectable()
export class SealService {
  private readonly key: SealKey;

  constructor(config: ConfigService) {
    this.key = config.getOrThrow<GuardianConfig['sealKey']>('guardian.sealKey');
  }

  /** Seals `plaintext` for the one place `at` names (`sealedAt`). */
  seal(plaintext: Buffer, at: string): Sealed {
    return seal(plaintext, this.key, at);
  }

  /** Opens a value sealed for `at`; one sealed for anywhere else throws. */
  open(sealed: Sealed, at: string): Buffer {
    return unseal(sealed, this.key, at);
  }
}

/**
 * Global, because the modules that seal something are exactly the modules that
 * mint something, and that is most of them.
 */
@Global()
@Module({ providers: [SealService], exports: [SealService] })
export class CryptoModule {}
