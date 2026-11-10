import { Controller, Get, Query, StreamableFile } from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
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
  constructor(private readonly audit: AuditService) {}

  /** How far each record reaches here, and how the last read of Keycloak went. */
  @Get('keycloak')
  @Roles(GuardianRole.Auditor)
  records(): Promise<KeycloakRecordsView> {
    return this.audit.records();
  }

  /** Sign-ins and their failures over a period, a page at a time: everyone's, or one person's. */
  @Get('sign-ins')
  @Roles(GuardianRole.Auditor)
  signIns(@Query() query: SignInQueryDto): Promise<Page<SignInView>> {
    return this.audit.signIns(toRange(query), signInFilter(query));
  }

  @Get('sign-ins.csv')
  @Roles(GuardianRole.Auditor)
  async signInsCsv(@Query() query: SignInQueryDto): Promise<StreamableFile> {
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
  keycloakChanges(
    @Query() query: RangeQueryDto,
  ): Promise<Page<KeycloakChangeView>> {
    return this.audit.keycloakChanges(toRange(query));
  }

  @Get('keycloak-changes.csv')
  @Roles(GuardianRole.Auditor)
  async keycloakChangesCsv(
    @Query() query: RangeQueryDto,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    return streamedAttachment(
      await this.audit.keycloakChangesCsv(range),
      'text/csv; charset=utf-8',
      rangeFilename('keycloak-changes', range.from, range.to, 'csv'),
    );
  }
}
