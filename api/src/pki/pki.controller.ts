import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import {
  attachment,
  csvLine,
  rangeFilename,
  streamedAttachment,
} from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import {
  AUTHORITY_FILES,
  CreateAuthorityDto,
  DOWNLOADS,
  InspectRequestDto,
  IssueDto,
  RenewDto,
  RevokeDto,
  UpdateAuthorityDto,
  WatchEndpointDto,
  type AuthorityFile,
  type AuthorityView,
  type CertificateDetail,
  type CertificateView,
  type Download,
  type EndpointView,
  type IssuedView,
  type PkiEventView,
  type RequestView,
  type ToolkitView,
} from './pki.dto';
import { EndpointsService } from './pki.endpoints';
import { PkiService } from './pki.service';
import { parseSerial } from './pki.workspace';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Certificate management: the authorities this guardian keeps, what they
 * issued, and the TLS endpoints it watches. Every key, signature and check is
 * `conflux cert`'s (`pki.tool.ts`).
 *
 * Who may do what follows what an action can undo. Reading is an auditor's, as
 * every record is. Issuing and renewing is a manager's, beside commissioning a
 * node: a certificate expires on its own. Revoking one is final, and an
 * authority signs for everything beneath it, so both are an admin's. Watching
 * and probing an endpoint is a manager's: a handshake, from this guardian, and
 * nothing sent.
 */
@Controller('pki')
export class PkiController {
  constructor(
    private readonly pki: PkiService,
    private readonly endpoints: EndpointsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** Whether this guardian's conflux can make certificates. */
  @Get('toolkit')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage')
  toolkit(@CurrentUser() user: GuardianPrincipal): Promise<ToolkitView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.toolkit();
  }

  // --- authorities ---------------------------------------------------------

  @Get('authorities')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage')
  authorities(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuthorityView[]> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.authorities();
  }

  @Post('authorities')
  @Roles(GuardianRole.Admin)
  createAuthority(
    @Body() body: CreateAuthorityDto,
    @CurrentActor() actor: Actor,
  ): Promise<AuthorityView> {
    return this.pki.createAuthority(body, actor);
  }

  @Get('authorities/:id')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage')
  authority(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuthorityView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.authority(id);
  }

  @Patch('authorities/:id')
  @Roles(GuardianRole.Admin)
  updateAuthority(
    @Param('id', uuid) id: string,
    @Body() body: UpdateAuthorityDto,
    @CurrentActor() actor: Actor,
  ): Promise<AuthorityView> {
    return this.pki.updateAuthority(id, body, actor);
  }

  /** Publishes its lists again now, numbered on, as the daily run does. */
  @Post('authorities/:id/crl')
  @Roles(GuardianRole.Admin)
  publishCrl(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<AuthorityView> {
    return this.pki.publishCrl(id, actor);
  }

  /** `chain`, `root`, `crl` or `root-crl`, to download. */
  @Get('authorities/:id/files/:file')
  @Roles(GuardianRole.Auditor)
  async authorityFile(
    @Param('id', uuid) id: string,
    @Param('file') file: string,
  ): Promise<StreamableFile> {
    if (!(AUTHORITY_FILES as readonly string[]).includes(file)) {
      throw new BadRequestException(
        `file must be one of ${AUTHORITY_FILES.join(', ')}`,
      );
    }
    return attachment(await this.pki.authorityFile(id, file as AuthorityFile));
  }

  // --- certificates --------------------------------------------------------

  @Get('certificates')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage')
  certificates(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CertificateView[]> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.certificates();
  }

  @Get('certificates/export.csv')
  @Roles(GuardianRole.Auditor)
  async csv(): Promise<StreamableFile> {
    const rows = await this.pki.certificates();
    return attachment({
      body: certificatesCsv(rows),
      type: 'text/csv; charset=utf-8',
      name: `certificates-${new Date().toISOString().slice(0, 10)}.csv`,
    });
  }

  /** Issues a certificate: for a request, or for a key made here and handed over once. */
  @Post('certificates')
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  issue(
    @Body() body: IssueDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<IssuedView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.issue(body, actor);
  }

  /** What a signing request asks for, before anything is issued for it. */
  @Post('requests')
  @HttpCode(HttpStatus.OK)
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  inspect(
    @Body() body: InspectRequestDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RequestView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.inspectRequest(body.request);
  }

  @Get('certificates/:serial')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage')
  certificate(
    @Param('serial') serial: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CertificateDetail> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.certificate(serialOf(serial));
  }

  /** `pem`, `chain` (as a server presents it), `der`, or `ca` (the authority's chain). */
  @Get('certificates/:serial/files/:form')
  @Roles(GuardianRole.Auditor)
  async download(
    @Param('serial') serial: string,
    @Param('form') form: string,
  ): Promise<StreamableFile> {
    if (!(DOWNLOADS as readonly string[]).includes(form)) {
      throw new BadRequestException(
        `form must be one of ${DOWNLOADS.join(', ')}`,
      );
    }
    return attachment(
      await this.pki.download(serialOf(serial), form as Download),
    );
  }

  @Post('certificates/:serial/renew')
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  renew(
    @Param('serial') serial: string,
    @Body() body: RenewDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<IssuedView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.pki.renew(serialOf(serial), body, actor);
  }

  @Post('certificates/:serial/revoke')
  @HttpCode(HttpStatus.OK)
  @Roles(GuardianRole.Admin)
  revoke(
    @Param('serial') serial: string,
    @Body() body: RevokeDto,
    @CurrentActor() actor: Actor,
  ): Promise<CertificateView> {
    return this.pki.revoke(serialOf(serial), body.reason, actor);
  }

  /** The record over a period, a page at a time: `?from&to&limit&cursor`. */
  @Get('events')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage', 'audit:read')
  events(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<PkiEventView>> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI events require realmScope "all".',
    );
    return this.pki.events(toRange(query));
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('events.csv')
  @Roles(GuardianRole.Auditor)
  eventsCsv(@Query() query: RangeQueryDto): StreamableFile {
    const range = toRange(query);
    return streamedAttachment(
      this.pki.eventsCsv(range),
      'text/csv; charset=utf-8',
      rangeFilename('certificate-events', range.from, range.to, 'csv'),
    );
  }

  // --- endpoints -----------------------------------------------------------

  @Get('endpoints')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('pki:read', 'pki:manage')
  endpointList(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<EndpointView[]> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.endpoints.list();
  }

  /** Watches an endpoint, and probes it now. */
  @Post('endpoints')
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  watch(
    @Body() body: WatchEndpointDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<EndpointView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.endpoints.watch(body, actor);
  }

  @Post('endpoints/probe')
  @HttpCode(HttpStatus.OK)
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  probeAll(@CurrentUser() user: GuardianPrincipal): Promise<EndpointView[]> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.endpoints.probeAll();
  }

  @Post('endpoints/:id/probe')
  @HttpCode(HttpStatus.OK)
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  probe(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<EndpointView> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.endpoints.probe(id);
  }

  @Delete('endpoints/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(GuardianRole.Manager)
  @ServiceScope('pki:manage')
  unwatch(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    this.realmAccess.assertAllRealms(
      user,
      'PKI access requires realmScope "all".',
    );
    return this.endpoints.unwatch(id, actor);
  }
}

/** A serial from a path, with or without its colons. */
function serialOf(value: string): string {
  const serial = parseSerial(value);
  if (!serial) throw new BadRequestException('Invalid serial number.');
  return serial;
}

/** `GET /pki/certificates/export.csv`: one line per certificate, as the table lists them. */
export function certificatesCsv(rows: CertificateView[]): string {
  const header = [
    'serial',
    'common_name',
    'names',
    'used_by',
    'key',
    'key_class',
    'authentication',
    'issuer',
    'not_before',
    'not_after',
    'status',
    'revoked_at',
    'revocation_reason',
    'key_origin',
    'issued_at',
    'issued_by',
    'served_on',
  ];
  const lines = rows.map((r) =>
    csvLine([
      r.serial,
      r.commonName,
      r.names.join(' '),
      r.profile,
      r.keyAlgorithm,
      r.keyClass,
      r.authentication,
      r.issuer,
      r.notBefore,
      r.notAfter,
      r.status,
      r.revokedAt,
      r.revocationReason,
      r.keyOrigin,
      r.issuedAt,
      r.issuedBy,
      r.servedOn.map((e) => `${e.host}:${e.port}`).join(' '),
    ]),
  );
  return csvLine(header) + lines.join('');
}
