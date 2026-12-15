import { Module } from '@nestjs/common';

import { AccountsModule } from '../accounts/accounts.module';
import { KeycloakServiceAccountsClient } from './keycloak-service-accounts.client';
import { ServiceAccountsController } from './service-accounts.controller';
import { ServiceAccountsService } from './service-accounts.service';

@Module({
  // AccountsService: what a person's agent's owner holds, read when an admin
  // gives the agent a privilege.
  imports: [AccountsModule],
  controllers: [ServiceAccountsController],
  providers: [ServiceAccountsService, KeycloakServiceAccountsClient],
  exports: [ServiceAccountsService],
})
export class ServiceAccountsModule {}
