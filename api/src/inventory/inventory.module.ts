import { Module } from '@nestjs/common';

import { ConfluxNodeModule } from '../conflux-node/conflux-node.module';
import { RealmModule } from '../realm/realm.module';
import {
  AllRealmsInventoryController,
  InventoryController,
} from './inventory.controller';
import { InventoryService } from './inventory.service';
import { OtlpController } from './otlp.controller';
import { OtlpTokenGuard } from './otlp.guard';

/**
 * The post-quantum inventory: the collector's observed flows in, through
 * `OtlpController`, and a realm's inventory out to auditors, through
 * `InventoryController`. Its own table, and nothing depends on it.
 */
@Module({
  imports: [ConfluxNodeModule, RealmModule],
  controllers: [
    OtlpController,
    InventoryController,
    AllRealmsInventoryController,
  ],
  providers: [InventoryService, OtlpTokenGuard],
  exports: [InventoryService],
})
export class InventoryModule {}
