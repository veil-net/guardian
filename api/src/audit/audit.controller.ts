import {
  Controller,
  forwardRef,
  Get,
  Inject,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { AccountsService } from '../accounts/accounts.service';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { rangeFilename, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import {
  SignInQueryDto,
  type KeycloakChangeView,
  type KeycloakRecordsView,
  type SignInView,
} from './audit.dto';
import { AuditService, type SignInFilter } from './audit.service';

/** The page and its CSV are filtered alike. */
function signInFilter({ type, user }: SignInQueryDto): SignInFilter {
  return { type, user };
}

/**
 * Keycloak's own records of who signed in and what was changed in it, kept by
 * guardian for as long as its database is. Reading is the Audit product's:
 * an auditor's, and every manager's (Q5), the sign-ins of the people in their
 * realms and their own alone (3.5).
 */
@Controller('audit')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly realmAccess: RealmAccessService,
    // Accounts reads these records too (last sign-in, lockout): the modules
    // need each other.
    @Inject(forwardRef(() => AccountsService))
    private readonly accounts: AccountsService,
  ) {}

  /**
   * Whose sign-ins a reader sees: everyone's to an admin, an auditor or a
   * service account of every realm; a manager's, those of the users who own
   * a node in a realm they operate (no other role's, as their People list),
   * and their own.
   */
  private async signInScope(
    user: GuardianPrincipal,
    query: SignInQueryDto,
  ): Promise<SignInFilter> {
    const filter = signInFilter(query);
    if (
      this.realmAccess.isServiceAccount(user) ||
      this.realmAccess.readsEveryone(user)
    ) {
      return filter;
    }
    const owners = (await this.realmAccess.managedPeople(user)) ?? [];
    const users = await this.accounts.usersAmong(
      owners.filter((p) => p !== user.subject),
    );
    return { ...filter, users: [...users, user.subject] };
  }

  private assertReader(user: GuardianPrincipal): Promise<void> {
    return this.realmAccess.assertStackReader(
      user,
      'Deployment-wide audit logs require access to all realms.',
    );
  }

  /** How far each record reaches here, and how the last read of Keycloak went. */
  @Get('keycloak')
  @RequirePermission('audit-logs:read')
  async records(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<KeycloakRecordsView> {
    await this.assertReader(user);
    return this.audit.records();
  }

  /** Sign-ins and their failures over a period, a page at a time: everyone's, or one person's. */
  @Get('sign-ins')
  @RequirePermission('audit-logs:read')
  async signIns(
    @Query() query: SignInQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<SignInView>> {
    await this.assertReader(user);
    return this.audit.signIns(
      toRange(query),
      await this.signInScope(user, query),
    );
  }

  @Get('sign-ins.csv')
  @RequirePermission('audit-logs:read')
  async signInsCsv(
    @Query() query: SignInQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.assertReader(user);
    const range = toRange(query);
    return streamedAttachment(
      await this.audit.signInsCsv(range, await this.signInScope(user, query)),
      'text/csv; charset=utf-8',
      rangeFilename('sign-ins', range.from, range.to, 'csv'),
    );
  }

  /** Changes made through Keycloak's admin API over a period, a page at a time. */
  @Get('keycloak-changes')
  @RequirePermission('audit-logs:read')
  async keycloakChanges(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<KeycloakChangeView>> {
    await this.assertReader(user);
    return this.audit.keycloakChanges(toRange(query));
  }

  @Get('keycloak-changes.csv')
  @RequirePermission('audit-logs:read')
  async keycloakChangesCsv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.assertReader(user);
    const range = toRange(query);
    return streamedAttachment(
      await this.audit.keycloakChangesCsv(range),
      'text/csv; charset=utf-8',
      rangeFilename('keycloak-changes', range.from, range.to, 'csv'),
    );
  }
}
