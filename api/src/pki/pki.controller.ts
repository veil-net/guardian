import {
  BadRequestException,
  ForbiddenException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, HumanOnly, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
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
  @RequirePermission('pki-authorities:read', 'pki-certificates:read')
  async toolkit(@CurrentUser() user: GuardianPrincipal): Promise<ToolkitView> {
    await this.mine(user, 'read');
    return this.pki.toolkit();
  }

  // --- authorities ---------------------------------------------------------

  @Get('authorities')
  @RequirePermission('pki-authorities:read', 'pki-certificates:read')
  async authorities(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuthorityView[]> {
    return this.pki.authorities(await this.mine(user, 'read'));
  }

  @Post('authorities')
  @RequirePermission('pki-authorities:write')
  async createAuthority(
    @Body() body: CreateAuthorityDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AuthorityView> {
    await this.mine(user);
    return this.pki.createAuthority(body, actor);
  }

  @Get('authorities/:id')
  @RequirePermission('pki-authorities:read', 'pki-certificates:read')
  async authority(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuthorityView> {
    await this.ownAuthority(user, id, 'read');
    return this.pki.authority(id);
  }

  @Patch('authorities/:id')
  @RequirePermission('pki-authorities:write')
  async updateAuthority(
    @Param('id', uuid) id: string,
    @Body() body: UpdateAuthorityDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AuthorityView> {
    await this.ownAuthority(user, id);
    return this.pki.updateAuthority(id, body, actor);
  }

  /** Publishes its lists again now, numbered on, as the daily run does. */
  @Post('authorities/:id/crl')
  @RequirePermission('pki-authorities:write')
  async publishCrl(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AuthorityView> {
    await this.ownAuthority(user, id);
    return this.pki.publishCrl(id, actor);
  }

  /** `chain`, `root`, `crl` or `root-crl`, to download. */
  @Get('authorities/:id/files/:file')
  @RequirePermission('pki-authorities:read')
  @HumanOnly()
  async authorityFile(
    @Param('id', uuid) id: string,
    @Param('file') file: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.ownAuthority(user, id, 'read');
    if (!(AUTHORITY_FILES as readonly string[]).includes(file)) {
      throw new BadRequestException(
        `file must be one of ${AUTHORITY_FILES.join(', ')}`,
      );
    }
    return attachment(await this.pki.authorityFile(id, file as AuthorityFile));
  }

  // --- certificates --------------------------------------------------------

  @Get('certificates')
  @RequirePermission('pki-certificates:read')
  async certificates(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CertificateView[]> {
    return this.pki.certificates(
      await this.mine(user, 'read'),
      await this.mine(user),
    );
  }

  @Get('certificates/export.csv')
  @RequirePermission('pki-certificates:read')
  @HumanOnly()
  async csv(@CurrentUser() user: GuardianPrincipal): Promise<StreamableFile> {
    const rows = await this.pki.certificates(await this.mine(user, 'read'));
    return attachment({
      body: certificatesCsv(rows),
      type: 'text/csv; charset=utf-8',
      name: `certificates-${new Date().toISOString().slice(0, 10)}.csv`,
    });
  }

  /** Issues a certificate: for a request, or for a key made here and handed over once. */
  @Post('certificates')
  @RequirePermission('pki-certificates:write')
  async issue(
    @Body() body: IssueDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<IssuedView> {
    const by = await this.ownAuthority(user, body.authorityId);
    return this.pki.issue(body, actor, by);
  }

  /** What a signing request asks for, before anything is issued for it. */
  @Post('requests')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('pki-certificates:write')
  async inspect(
    @Body() body: InspectRequestDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RequestView> {
    await this.mine(user);
    return this.pki.inspectRequest(body.request);
  }

  @Get('certificates/:serial')
  @RequirePermission('pki-certificates:read')
  async certificate(
    @Param('serial') serial: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CertificateDetail> {
    const by = await this.ownCertificate(user, serialOf(serial), 'read');
    return this.pki.certificate(serialOf(serial), by, await this.mine(user));
  }

  /** `pem`, `chain` (as a server presents it), `der`, or `ca` (the authority's chain). */
  @Get('certificates/:serial/files/:form')
  @RequirePermission('pki-certificates:read')
  @HumanOnly()
  async download(
    @Param('serial') serial: string,
    @Param('form') form: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.ownCertificate(user, serialOf(serial), 'read');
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
  @RequirePermission('pki-certificates:write')
  async renew(
    @Param('serial') serial: string,
    @Body() body: RenewDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<IssuedView> {
    const by = await this.ownCertificate(user, serialOf(serial));
    await this.fromOwnAuthority(by, serialOf(serial));
    return this.pki.renew(serialOf(serial), body, actor, by);
  }

  @Post('certificates/:serial/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('pki-authorities:write')
  async revoke(
    @Param('serial') serial: string,
    @Body() body: RevokeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<CertificateView> {
    const by = await this.ownCertificate(user, serialOf(serial));
    await this.fromOwnAuthority(by, serialOf(serial));
    return this.pki.revoke(serialOf(serial), body.reason, actor, by);
  }

  /** The record over a period, a page at a time: `?from&to&limit&cursor`. */
  @Get('events')
  @RequirePermission('audit-logs:read')
  async events(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<PkiEventView>> {
    return this.pki.events(toRange(query), await this.mine(user, 'read'));
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('events.csv')
  @RequirePermission('audit-logs:read')
  @HumanOnly()
  async eventsCsv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    return streamedAttachment(
      this.pki.eventsCsv(range, await this.mine(user, 'read')),
      'text/csv; charset=utf-8',
      rangeFilename('certificate-events', range.from, range.to, 'csv'),
    );
  }

  // --- endpoints -----------------------------------------------------------

  @Get('endpoints')
  @RequirePermission('endpoints:read')
  async endpointList(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<EndpointView[]> {
    return this.endpoints.list(await this.mine(user, 'read'));
  }

  /** Watches an endpoint, and probes it now. */
  @Post('endpoints')
  @RequirePermission('endpoints:write')
  async watch(
    @Body() body: WatchEndpointDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<EndpointView> {
    return this.endpoints.watch(body, actor, await this.mine(user));
  }

  @Post('endpoints/probe')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('endpoints:write')
  async probeAll(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<EndpointView[]> {
    return this.endpoints.probeAll(await this.mine(user));
  }

  @Post('endpoints/:id/probe')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('endpoints:write')
  async probe(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<EndpointView> {
    await this.ownEndpoint(user, id);
    return this.endpoints.probe(id);
  }

  @Delete('endpoints/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('endpoints:write')
  async unwatch(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    await this.ownEndpoint(user, id);
    return this.endpoints.unwatch(id, actor);
  }

  /**
   * Whose certificates a person works with: everyone's (`null`) for an admin,
   * and for a service account that reaches every realm; for reading, also for
   * anyone who reads everyone (`readsEveryone`: an auditor, a manager who is
   * one too). A manager's own otherwise, wherever they operate: the
   * authorities, certificates and TLS endpoints they made, and nothing of
   * anyone else's.
   */
  private async mine(
    user: GuardianPrincipal,
    purpose: 'read' | 'write' = 'write',
  ): Promise<string | null> {
    if (this.realmAccess.isServiceAccount(user)) {
      await this.realmAccess.assertAllRealms(
        user,
        'PKI access requires access to all realms.',
      );
      return null;
    }
    if (
      this.realmAccess.isAdmin(user) ||
      (purpose === 'read' && this.realmAccess.readsEveryone(user))
    ) {
      return null;
    }
    return user.subject;
  }

  /** Refuses another person's authority to a manager, as not found: their list never showed it. */
  private async ownAuthority(
    user: GuardianPrincipal,
    id: string,
    purpose: 'read' | 'write' = 'write',
  ): Promise<string | null> {
    const by = await this.mine(user, purpose);
    if (by && (await this.pki.authorityMaker(id)) !== by) {
      throw new NotFoundException('Certificate authority not found.');
    }
    return by;
  }

  private async ownCertificate(
    user: GuardianPrincipal,
    serial: string,
    purpose: 'read' | 'write' = 'write',
  ): Promise<string | null> {
    const by = await this.mine(user, purpose);
    if (by && (await this.pki.certificateIssuer(serial)) !== by) {
      throw new NotFoundException('No certificate has that serial number.');
    }
    return by;
  }

  /**
   * A manager renews or revokes only a certificate of an authority they made:
   * either signs with that authority's key, which is its maker's.
   */
  private async fromOwnAuthority(by: string | null, serial: string) {
    if (by && (await this.pki.certificateAuthorityMaker(serial)) !== by) {
      throw new ForbiddenException(
        'Only whoever made its authority, or an admin, renews or revokes this certificate.',
      );
    }
  }

  private async ownEndpoint(user: GuardianPrincipal, id: string) {
    const by = await this.mine(user);
    if (by && (await this.endpoints.addedBy(id)) !== by) {
      throw new NotFoundException('Endpoint not found.');
    }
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
