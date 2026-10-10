import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { KeycloakAdmin } from './keycloak-admin.client';

/**
 * People, as opposed to machines: the console's Accounts page, over Keycloak's
 * admin API. Depends on nothing in the overlay and nothing there depends on it.
 */
@Module({
  imports: [AuthModule],
  controllers: [AccountsController],
  providers: [AccountsService, KeycloakAdmin],
})
export class AccountsModule {}
