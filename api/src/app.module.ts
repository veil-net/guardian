import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { AnchorModule } from './anchor/anchor.module';
import { loadConfiguration } from './config/configuration';
import guardianConfig from './config/guardian.config';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { ConfluxModule } from './conflux/conflux.module';
import { ConfluxNodeModule } from './conflux-node/conflux-node.module';
import { GuardianModule } from './guardian/guardian.module';
import { RealmModule } from './realm/realm.module';
import { TransmatModule } from './transmat/transmat.module';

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
    AuthModule,
    HealthModule,

    // The signer. Global, and imported here rather than by each module that
    // mints something, because three of them do -- realms, sub-realms and
    // nodes -- and threading one provider through that chain of imports says
    // nothing about the dependency. DatabaseModule already makes the same
    // argument for the same reason.
    AnchorModule,

    // VeilNet. Each is its own module with its own table or its own job, and
    // the dependencies between them run one way: conflux needs realm, a node
    // needs both, transmat needs nodes, and nothing needs transmat. The
    // guardian credential they all read is configuration rather than a module --
    // see config/guardian.config.
    GuardianModule,
    RealmModule,
    ConfluxModule,
    ConfluxNodeModule,
    TransmatModule,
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
