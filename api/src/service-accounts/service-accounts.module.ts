import { Module } from '@nestjs/common';

import { KeycloakServiceAccountsClient } from './keycloak-service-accounts.client';
import { ServiceAccountsController } from './service-accounts.controller';
import { ServiceAccountsService } from './service-accounts.service';

@Module({
  controllers: [ServiceAccountsController],
  providers: [ServiceAccountsService, KeycloakServiceAccountsClient],
  exports: [ServiceAccountsService],
})
export class ServiceAccountsModule {}
