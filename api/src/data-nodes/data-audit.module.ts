import { Module } from '@nestjs/common';

import { DataAuditService } from './data-audit.service';

/**
 * Lightweight module exporting `DataAuditService` so `InventoryModule`
 * (OTLP ingestion) and `DataNodesModule` share it with no circular dependency.
 */
@Module({
  providers: [DataAuditService],
  exports: [DataAuditService],
})
export class DataAuditModule {}
