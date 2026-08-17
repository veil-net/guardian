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
import { CreateConfluxDto, ListConfluxesDto } from './conflux.dto';
import { ConfluxService, type Conflux } from './conflux.service';

/**
 * Confluxes — one address each, nested under the realm that allocated it.
 *
 * The nesting is not decoration: a conflux has no meaning outside a realm — it
 * draws its address from one — so the realm is part of every path, and reaching
 * a conflux through the wrong one reports 404 rather than handing it over.
 *
 * **No credential is issued here.** Creating a conflux takes an address out of
 * the realm and names it; the machines that hold it are enrolled against it one
 * at a time, under `./:id/nodes`.
 */
@Controller('realms/:realmId/confluxes')
export class ConfluxController {
  constructor(
    private readonly confluxes: ConfluxService,
    private readonly realms: RealmService,
  ) {}

  /** Allocates the lowest free address in the realm and names it. */
  @Roles(GuardianRole.Admin, GuardianRole.User)
  @Post()
  async create(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() dto: CreateConfluxDto,
    @CurrentUser('subject') subject: string,
  ): Promise<Conflux> {
    // Resolved first so an archived realm is refused with its own reason rather
    // than as a foreign key failure from three layers down.
    await this.realms.findActive(realmId);

    return this.confluxes.create(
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
  async findOne(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<Conflux & { activeNodes: number }> {
    const conflux = await this.confluxes.findOne(realmId, id);

    // How many machines hold this address right now. The one thing about a
    // conflux that is not on its own row, and the first thing an operator asks.
    return {
      ...conflux,
      activeNodes: await this.confluxes.countActiveNodes(conflux.id),
    };
  }

  /**
   * Revokes the address **and every node holding it**, returning it to the
   * realm.
   *
   * The cascade is the point rather than a convenience: a node still presenting
   * a token for a freed address would be admitted to an address that may
   * already belong to somebody else. To retire one machine and keep the
   * address, revoke that node instead.
   */
  @Roles(GuardianRole.Admin)
  @Delete(':id')
  revoke(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<{ conflux: Conflux; nodesRevoked: number }> {
    return this.confluxes.revoke(realmId, id, subject);
  }
}
