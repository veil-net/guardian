import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import {
  ALL_PERMISSIONS,
  hasPermission,
  resolvePrincipalPermissions,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import { type GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import {
  AttestChecklistDto,
  ReplaceBootstrapAdminDto,
  type ReplaceBootstrapAdminResult,
  type StackChecklistRecordView,
} from './guardian-checklist.dto';
import { GuardianChecklistService } from './guardian-checklist.service';
import { GuardianService, type GuardianStatus } from './guardian.service';

/**
 * What this deployment was given, and how its one relationship upward is doing.
 *
 * `admin` and `auditor`: carries public identifiers, two dates and the reason
 * the last renewal failed, and none of that is a secret. Node-scoped users and
 * managers receive only the non-sensitive operational
 * parameters the console needs (credential windows, control mode, adoption
 * state), with root-realm identifiers and upstream renewal errors omitted.
 * Nothing sealed is reachable from here — the response is built field by field
 * rather than spread out of a row, so a column added later is absent by default.
 */
@Controller('guardian')
export class GuardianController {
  constructor(
    private readonly guardian: GuardianService,
    private readonly checklist: GuardianChecklistService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /**
   * `adopted: false` rather than a 503 when nothing has been ingested.
   *
   * It is a state the UI has to render — "this deployment has a credential to be
   * given" is the first screen an operator sees — and an error status would make
   * the normal first boot indistinguishable from a fault.
   */
  @Get()
  @RequirePermission(...ALL_PERMISSIONS)
  async status(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<GuardianStatus> {
    if (this.realmAccess.isServiceAccount(user)) {
      await this.realmAccess.assertAllRealms(user);
    }
    const full = await this.guardian.status();
    // The delegation above is Stack & compliance's, an admin's to run and an
    // auditor's to read. Managers, whatever their realms, and node-scoped users
    // get operational console settings only, never root-realm identifiers,
    // parent/genesis details, or upstream renewal error text. A service account
    // of every realm receives the full status only when it carries an
    // admin-delegated global audit scope (`audit-logs:read`), preventing an
    // all-realms manager from bypassing redaction through an agent or service
    // account.
    if (
      this.realmAccess.readsEveryone(user) ||
      (this.realmAccess.isServiceAccount(user) &&
        hasPermission(resolvePrincipalPermissions(user), 'audit-logs:read'))
    ) {
      return full;
    }
    if (!full.adopted) {
      return {
        adopted: false,
        nodeCredentialDays: full.nodeCredentialDays,
        delegationDays: full.delegationDays,
        renewalLeadDays: full.renewalLeadDays,
        recordRetentionDays: full.recordRetentionDays,
        credentialRefused: null,
        credentialUnchecked: null,
      };
    }
    return {
      adopted: true,
      nodeCredentialDays: full.nodeCredentialDays,
      delegationDays: full.delegationDays,
      renewalLeadDays: full.renewalLeadDays,
      recordRetentionDays: full.recordRetentionDays,
      credentialRefused: null,
      credentialUnchecked: null,
      guardianId: '',
      guardianName: full.guardianName,
      realmId: '',
      genesis: '',
      parent: '',
      pathLen: 0,
      notAfter: '',
      severedAt: null,
      renewal: 'offline',
      cut: full.cut,
      lastRenewalAt: null,
      lastRenewalError: null,
      issuedAt: '',
      control: full.control,
      powers: full.powers,
      quotas: this.realmAccess.isUserOnly(user) ? null : full.quotas,
    };
  }

  /**
   * Acquires a fresh delegation credential immediately from the configured
   * upstream renewal URL and returns the updated guardian status.
   */
  @Post('renew')
  @RequirePermission('stack:write')
  @HttpCode(HttpStatus.OK)
  renew(): Promise<GuardianStatus> {
    return this.guardian.renewNow();
  }

  /**
   * Operator-completed post-install and compliance records managed directly
   * inside Guardian's admin UI. Admin-only, human-only.
   */
  @Get('checklist')
  @RequirePermission('stack:read')
  async listChecklist(): Promise<{ items: StackChecklistRecordView[] }> {
    const items = await this.checklist.list();
    return { items };
  }

  /**
   * Replaces Keycloak's temporary `bootstrap-admin` with a permanent master
   * realm break-glass administrator (with `CONFIGURE_TOTP` required) and
   * disables `bootstrap-admin`, all from Guardian's admin UI without storing
   * master-realm credentials on the API.
   */
  @Post('checklist/bootstrap-admin/replace')
  @RequirePermission('stack:write')
  @HttpCode(HttpStatus.OK)
  replaceBootstrapAdmin(
    @Body() body: ReplaceBootstrapAdminDto,
    @CurrentActor() actor: Actor,
  ): Promise<ReplaceBootstrapAdminResult> {
    return this.checklist.replaceBootstrapAdmin(body, actor);
  }

  /** Records an admin's verification/attestation for a post-install check. */
  @Post('checklist/:key/attest')
  @RequirePermission('stack:write')
  @HttpCode(HttpStatus.OK)
  attestChecklist(
    @Param('key') key: string,
    @Body() body: AttestChecklistDto,
    @CurrentActor() actor: Actor,
  ): Promise<StackChecklistRecordView> {
    return this.checklist.attest(key, body, actor);
  }

  /** Clears a recorded post-install attestation so a check can be re-run. */
  @Delete('checklist/:key')
  @RequirePermission('stack:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  clearChecklist(
    @Param('key') key: string,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.checklist.clear(key, actor);
  }
}
