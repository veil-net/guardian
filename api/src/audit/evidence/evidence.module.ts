import { Module } from '@nestjs/common';

import { AccountsModule } from '../../accounts/accounts.module';
import { ConfluxModule } from '../../conflux/conflux.module';
import { InventoryModule } from '../../inventory/inventory.module';
import { PkiModule } from '../../pki/pki.module';
import { RealmControlModule } from '../../realm-control/realm-control.module';
import { AuditModule } from '../audit.module';
import { ReviewsController } from '../reviews/reviews.controller';
import { AuditTestsService } from '../tests/audit-tests.service';
import { TestsController } from '../tests/tests.controller';
import { WorkspaceController } from '../workspace/workspace.controller';
import { WorkspaceService } from '../workspace/workspace.service';
import { ReviewsService } from '../reviews/reviews.service';
import { EvidenceController } from './evidence.controller';
import { EvidenceService } from './evidence.service';
import { PackService } from './pack.service';
import { SigningService } from './signing.service';

/**
 * Evidence and packs: reads every area, and nothing depends on it, so it sits
 * apart from the audit module the accounts module already imports.
 */
@Module({
  imports: [
    AccountsModule,
    AuditModule,
    InventoryModule,
    PkiModule,
    RealmControlModule,
    ConfluxModule,
  ],
  controllers: [
    EvidenceController,
    ReviewsController,
    TestsController,
    WorkspaceController,
  ],
  providers: [
    EvidenceService,
    PackService,
    SigningService,
    ReviewsService,
    AuditTestsService,
    WorkspaceService,
  ],
})
export class EvidenceModule {}
