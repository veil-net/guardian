import { forwardRef, Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { KeycloakAdmin } from './keycloak-admin.client';

/**
 * People, as opposed to machines: the console's Accounts page, over Keycloak's
 * admin API. Depends on nothing in the overlay and nothing there depends on it.
 */
@Module({
  imports: [AuthModule, forwardRef(() => AuditModule)],
  controllers: [AccountsController],
  providers: [AccountsService, KeycloakAdmin],
  exports: [AccountsService],
})
export class AccountsModule {}
