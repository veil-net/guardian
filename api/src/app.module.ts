import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { AnchorModule } from './anchor/anchor.module';
import { loadConfiguration } from './config/configuration';
import guardianConfig from './config/guardian.config';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { CryptoModule } from './crypto/seal.service';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { ConfluxNodeModule } from './conflux-node/conflux-node.module';
import { GuardianModule } from './guardian/guardian.module';
import { RealmModule } from './realm/realm.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Configuration is resolved once at startup and throws on anything
      // required-but-missing, so the process fails immediately rather than
      // serving traffic in a half-configured state.
      load: [loadConfiguration, guardianConfig],
      cache: true,
    }),
    DatabaseModule,
    CryptoModule,
    AuthModule,
    HealthModule,

    // The signer. Global, and imported here rather than by each module that
    // mints something, because three of them do -- realms, sub-realms and
    // nodes -- and threading one provider through that chain of imports says
    // nothing about the dependency. DatabaseModule already makes the same
    // argument for the same reason.
    AnchorModule,

    // The overlay. Two modules with two tables, and the dependency runs one
    // way: a node needs a realm, and a realm needs nothing. GuardianModule sits
    // above both because ingestion creates the root realm and the scheduler
    // renews every delegation beneath it.
    //
    // There is no third module for the machine-facing renewal route. It is a
    // second controller inside ConfluxNodeModule, because it is the same table
    // and the same service reached by a different kind of caller -- and a
    // separate module would have made it look like a separate authority.
    RealmModule,
    ConfluxNodeModule,
    GuardianModule,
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
