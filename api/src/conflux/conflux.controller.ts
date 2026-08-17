import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import { IssueConfluxDto, ListConfluxesDto } from './conflux.dto';
import {
  ConfluxService,
  type Conflux,
  type IssuedConflux,
} from './conflux.service';

/**
 * Confluxes, nested under the realm they belong to.
 *
 * The nesting is not decoration: a conflux has no meaning outside a realm — it
 * draws its address from one — so the realm is part of every path, and reaching
 * a conflux through the wrong one reports 404 rather than handing it over.
 *
 * **Issuing sits with `user` and revoking with `admin`.** The line worth
 * drawing is additive against destructive: issuing is what bringing a client up
 * takes, and revoking cuts a live one off. Reading is open to auditors too — a
 * conflux record holds no secret.
 */
@Controller('realms/:realmId/confluxes')
export class ConfluxController {
  constructor(
    private readonly confluxes: ConfluxService,
    private readonly realms: RealmService,
  ) {}

  /**
   * Issues a conflux into this realm and returns its bundles — the only copies
   * of them there will ever be.
   *
   * **The response is the whole enrolment.** A conflux calls no API: it is
   * handed one of these bundles, connects to NATS with what is inside, and asks
   * for anything further over that connection. Losing a bundle costs a
   * re-issue, not a recovery.
   *
   * Two bundles rather than one because there are two ways in — this
   * deployment's own leaf node, or the traveller directly — and what each
   * server accepts differs. Both carry the same token and land in the same NATS
   * account, so a client using either is on the same fabric as one using the
   * other. `bundles.traveller` is null when this deployment does not relay.
   */
  @Roles(GuardianRole.Admin, GuardianRole.User)
  @Post()
  async issue(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() dto: IssueConfluxDto,
    @CurrentUser('subject') subject: string,
  ): Promise<IssuedConflux> {
    // Resolved before issuing so an archived realm is refused with its own
    // reason rather than as a foreign key failure from three layers down.
    await this.realms.findActive(realmId);

    return this.confluxes.issue(
      realmId,
      dto.name,
      dto.description ?? '',
      subject,
    );
  }

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get()
  async list(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: ListConfluxesDto,
  ): Promise<Conflux[]> {
    await this.realms.findOne(realmId);

    return this.confluxes.findAll(realmId, query.status);
  }

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get(':id')
  findOne(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<Conflux> {
    return this.confluxes.findOne(realmId, id);
  }

  /**
   * Revokes one conflux, leaving every other one connected.
   *
   * **It does not drop a live connection.** Authorization is asked when a
   * connection opens, so a revoked conflux stays attached until its user JWT
   * expires and it comes back through the callout — bounded by the auth TTL
   * that `GET /node` reports. Its address is freed immediately.
   */
  @Roles(GuardianRole.Admin)
  @Delete(':id')
  revoke(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<Conflux> {
    return this.confluxes.revoke(realmId, id, subject);
  }
}
