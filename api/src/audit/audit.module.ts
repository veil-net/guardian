import { forwardRef, Module } from '@nestjs/common';

import { AccountsModule } from '../accounts/accounts.module';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { KeycloakAudit } from './keycloak-audit.client';
import { KeycloakEventsService } from './keycloak-events.service';

/**
 * The audit area: Keycloak's own records, read in by `guardian-audit`, and
 * what accounts read from them (last sign-in, lockout). Depends on nothing in
 * the overlay.
 */
@Module({
  // The sign-ins a manager reads are their users' (AccountsService.usersAmong).
  imports: [forwardRef(() => AccountsModule)],
  controllers: [AuditController],
  providers: [AuditService, KeycloakAudit, KeycloakEventsService],
  exports: [KeycloakEventsService, AuditService],
})
export class AuditModule {}
