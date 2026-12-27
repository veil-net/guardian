import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { throttlers } from './common/throttle';
import accountsConfig from './accounts/accounts.config';
import auditConfig from './audit/audit.config';
import { AuditModule } from './audit/audit.module';
import { EvidenceModule } from './audit/evidence/evidence.module';
import { AgentModule } from './agent/agent.module';
import { AnchorModule } from './anchor/anchor.module';
import { loadConfiguration } from './config/configuration';
import guardianConfig from './config/guardian.config';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { CryptoModule } from './crypto/seal.service';
import { DatabaseModule } from './database/database.module';
import { FindingsModule } from './findings/findings.module';
import { HealthModule } from './health/health.module';
import inventoryConfig from './inventory/inventory.config';
import { InventoryModule } from './inventory/inventory.module';
import { ConfluxModule } from './conflux/conflux.module';
import { ConfluxNodeModule } from './conflux-node/conflux-node.module';
import { DataNodesModule } from './data-nodes/data-nodes.module';
import { DefenceModule } from './defence/defence.module';
import { GuardianModule } from './guardian/guardian.module';
import { IdpModule } from './idp/idp.module';
import { ObservabilityModule } from './observability/observability.module';
import { PkiModule } from './pki/pki.module';
import { PoliciesModule } from './policies/policies.module';
import { RealmModule } from './realm/realm.module';
import { RealmMembersModule } from './realm/realm-members.module';
import { RealmControlModule } from './realm-control/realm-control.module';
import serviceAccountsConfig from './service-accounts/service-accounts.config';
import { ServiceAccountsModule } from './service-accounts/service-accounts.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Configuration is resolved once at startup and throws on anything
      // required-but-missing, so the process fails immediately rather than
      // serving traffic in a half-configured state.
      load: [
        loadConfiguration,
        guardianConfig,
        accountsConfig,
        auditConfig,
        inventoryConfig,
        serviceAccountsConfig,
      ],
      cache: true,
    }),
    /**
     * A ceiling on every route, and tighter ones on the routes a node reaches:
     * a flood ceiling per address on them all, counted first, then per operator
     * on the routes they reach with a token, per node on the node's own, and per
     * address on the rest (`common/throttle.ts`). Each is counted per route.
     *
     * Global because the alternative is remembering to decorate each new route
     * that ever becomes reachable without a session. Those reachable today
     * each have a controller of their own, precisely so nobody would confuse
     * them with the session-authenticated ones: the node renewal route and
     * the authorities' distribution point, which this throttles, and the
     * collector's OTLP ingestion, which it skips -- one caller on the stack's
     * own network, held to its bearer before a byte of the body is read. A
     * default this high is not a security control on the operator routes --
     * those need a Keycloak token with an audience and a role -- it is a
     * backstop.
     *
     * In-process, which is what a single-instance deployment needs. Running two
     * of these behind a load balancer would want a shared store, and would want
     * several other things first.
     */
    ThrottlerModule.forRoot(throttlers()),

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

    // conflux: what the machines are handed and what the signer runs, the live
    // release of this deployment's channel. Above the realm, because a release
    // goes live only once the signer has signed on it beneath this guardian's.
    ConfluxModule,

    // A view over the tree rather than part of it, so it depends on both and
    // nothing depends on it. A node that could not be commissioned because a
    // metrics store was down would be a fleet held hostage by a dashboard.
    ObservabilityModule,

    // Acting on the tree rather than reading it: what operators do to a realm's
    // nodes through its admin node, which ObservabilityModule runs, and the
    // record of it. Exported for PoliciesModule.
    RealmControlModule,

    // Replicated policy CRUD, active defense, rule simulation, and offline JIT
    // grants. Uses ObservabilityModule's admin node power window and
    // RealmControlModule's control_events log.
    PoliciesModule,

    // PQC RAID data nodes, bucket registry, PolicyDataACL/PolicyDataFreeze,
    // simulator, and Data Audit query API.
    DataNodesModule,

    // Aggregated Defence overview across active-defense policies and 24h catches.
    DefenceModule,

    // Optional external IdP, SCIM, posture, PIM, CAE, workload identity JWT,
    // and enriched SIEM forwarders (gated off by GUARDIAN_IDP_CONNECTORS=off).
    IdpModule,

    // What the machines' observers saw of the cryptography around them,
    // handed over by the collector and read by auditors. A view, like
    // ObservabilityModule, with a table of its own; nothing depends on it.
    InventoryModule,

    // What each person's AI agent found and reported, and the people who
    // decide on it: a record over the flow store. Nothing depends on it.
    FindingsModule,
    // Each person's AI agent: its account, its runs and its OAuth links.
    // Global, because people's accounts and realm members depend on it: an
    // agent follows its owner down when their role or realms change.
    AgentModule,

    // The certificates this guardian issues and the TLS endpoints it probes,
    // made and checked by conflux cert. Its own tables; nothing depends on it.
    PkiModule,

    // People rather than machines: Keycloak's accounts, changed by admins.
    // Apart from the overlay entirely -- a Keycloak that is down costs the
    // Accounts page and nothing else.
    AccountsModule,
    ServiceAccountsModule,
    RealmMembersModule,
    AuditModule,
    EvidenceModule,
  ],
  providers: [
    // Order is significant.
    //
    // The throttle first: a request over the limit should cost a counter
    // increment rather than a signature check (and, for a kid not cached, a
    // JWKS lookup), and a throttle that runs after authentication is one an
    // unauthenticated flood never reaches.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Then JwtAuthGuard, which populates request.user, and RolesGuard, which
    // reads it. Registered the other way round, every role check would run
    // against an unauthenticated request.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
