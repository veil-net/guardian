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
import { ConfluxService } from '../conflux/conflux.service';
import { RealmService } from '../realm/realm.service';
import { EnrolConfluxNodeDto, ListConfluxNodesDto } from './conflux-node.dto';
import {
  ConfluxNodeService,
  type ConfluxNode,
  type IssuedConfluxNode,
} from './conflux-node.service';

/**
 * Conflux nodes — the machines holding one address.
 *
 * **Enrolling sits with `user` and revoking with `admin`.** The line worth
 * drawing is additive against destructive: enrolling is what bringing a machine
 * up takes, and revoking cuts a live one off. Reading is open to auditors too —
 * a node record holds no secret.
 */
@Controller('realms/:realmId/confluxes/:confluxId/nodes')
export class ConfluxNodeController {
  constructor(
    private readonly nodes: ConfluxNodeService,
    private readonly confluxes: ConfluxService,
    private readonly realms: RealmService,
  ) {}

  /**
   * Enrols one machine against this conflux and returns its credentials — the
   * only copies of them there will ever be.
   *
   * **The response is the whole enrolment.** A conflux node calls no API: it is
   * handed one of these credentials, connects to NATS with what is inside, and
   * asks for anything further over that connection. Losing them costs a
   * re-enrolment, not a recovery — and because the address belongs to the
   * conflux, re-enrolling never disturbs it or the siblings holding it.
   *
   * Two rather than one because there are two ways in — this deployment's own
   * leaf node, or the traveller directly — and what each server accepts
   * differs. Both carry the same token and land in the same NATS account.
   * `credentials.traveller` is null when this deployment does not relay.
   */
  @Roles(GuardianRole.Admin, GuardianRole.User)
  @Post()
  async enrol(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('confluxId', new ParseUUIDPipe({ version: '4' })) confluxId: string,
    @Body() dto: EnrolConfluxNodeDto,
    @CurrentUser('subject') subject: string,
  ): Promise<IssuedConfluxNode> {
    // Both resolved before anything is minted, so an archived realm or a
    // revoked conflux is refused with its own reason rather than as a foreign
    // key failure — and so the credential can name them without a second read.
    const realm = await this.realms.findActive(realmId);
    const conflux = await this.confluxes.findActive(realmId, confluxId);

    return this.nodes.issue(
      realm,
      conflux,
      dto.name,
      dto.description ?? '',
      subject,
    );
  }

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get()
  async list(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('confluxId', new ParseUUIDPipe({ version: '4' })) confluxId: string,
    @Query() query: ListConfluxNodesDto,
  ): Promise<ConfluxNode[]> {
    await this.confluxes.findOne(realmId, confluxId);

    return this.nodes.findAll(confluxId, query.status);
  }

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get(':id')
  async findOne(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('confluxId', new ParseUUIDPipe({ version: '4' })) confluxId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<ConfluxNode> {
    await this.confluxes.findOne(realmId, confluxId);

    return this.nodes.findOne(confluxId, id);
  }

  /**
   * Revokes one machine, leaving its siblings and the address alone.
   *
   * That is the whole reason for the split: a stolen box costs you that node,
   * not the conflux and not the other machines holding the same address.
   *
   * **It does not drop a live connection.** Authorization is asked when a
   * connection opens, so a revoked node stays attached until its user JWT
   * expires and it comes back through the callout — bounded by the auth TTL
   * that `GET /guardian` reports.
   */
  @Roles(GuardianRole.Admin)
  @Delete(':id')
  async revoke(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('confluxId', new ParseUUIDPipe({ version: '4' })) confluxId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<ConfluxNode> {
    await this.confluxes.findOne(realmId, confluxId);

    return this.nodes.revoke(confluxId, id, subject);
  }
}
