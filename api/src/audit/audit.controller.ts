import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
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
 * guardian for as long as its database is. Reading is `auditor`, like every
 * other record.
 */
@Controller('audit')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  private assertAllRealms(user: GuardianPrincipal): void {
    if (this.realmAccess.isServiceAccount(user) && user.realmScope !== 'all') {
      throw new ForbiddenException(
        'Deployment-wide audit logs require realmScope "all".',
      );
    }
  }

  /** How far each record reaches here, and how the last read of Keycloak went. */
  @Get('keycloak')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  records(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<KeycloakRecordsView> {
    this.assertAllRealms(user);
    return this.audit.records();
  }

  /** Sign-ins and their failures over a period, a page at a time: everyone's, or one person's. */
  @Get('sign-ins')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  signIns(
    @Query() query: SignInQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<SignInView>> {
    this.assertAllRealms(user);
    return this.audit.signIns(toRange(query), signInFilter(query));
  }

  @Get('sign-ins.csv')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  async signInsCsv(
    @Query() query: SignInQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    this.assertAllRealms(user);
    const range = toRange(query);
    return streamedAttachment(
      await this.audit.signInsCsv(range, signInFilter(query)),
      'text/csv; charset=utf-8',
      rangeFilename('sign-ins', range.from, range.to, 'csv'),
    );
  }

  /** Changes made through Keycloak's admin API over a period, a page at a time. */
  @Get('keycloak-changes')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  keycloakChanges(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<KeycloakChangeView>> {
    this.assertAllRealms(user);
    return this.audit.keycloakChanges(toRange(query));
  }

  @Get('keycloak-changes.csv')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  async keycloakChangesCsv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    this.assertAllRealms(user);
    const range = toRange(query);
    return streamedAttachment(
      await this.audit.keycloakChangesCsv(range),
      'text/csv; charset=utf-8',
      rangeFilename('keycloak-changes', range.from, range.to, 'csv'),
    );
  }
}
