import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { loadConfiguration } from './config/configuration';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { VeilnetModule } from './veilnet/veilnet.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Configuration is resolved once at startup and throws on anything
      // required-but-missing, so the process fails immediately rather than
      // serving traffic in a half-configured state.
      load: [loadConfiguration],
      cache: true,
    }),
    DatabaseModule,
    AuthModule,
    HealthModule,
    VeilnetModule,
  ],
  providers: [
    // Order is significant. JwtAuthGuard populates request.user; RolesGuard
    // reads it. Registered the other way round, every role check would run
    // against an unauthenticated request.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
