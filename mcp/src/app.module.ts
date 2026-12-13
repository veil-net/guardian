import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { McpAuthService } from './auth/mcp-auth.service';
import { mcpThrottlers } from './common/throttle';
import { mcpConfig } from './config/mcp.config';
import { GuardianApiClient } from './guardian/guardian-api.client';
import { HealthController } from './health/health.controller';
import { McpController } from './mcp/mcp.controller';
import { McpServerFactory } from './mcp/mcp.factory';
import { OAuthController } from './oauth/oauth.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [mcpConfig],
    }),
    ThrottlerModule.forRoot(mcpThrottlers()),
  ],
  controllers: [HealthController, McpController, OAuthController],
  providers: [
    GuardianApiClient,
    McpAuthService,
    McpServerFactory,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
