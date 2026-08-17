import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { CreateRealmDto, ListRealmsDto, UpdateRealmDto } from './realm.dto';
import { RealmService, type Realm } from './realm.service';

/**
 * Realms — one virtual network each.
 *
 * **Creating and archiving are admin; reading is open to auditors.** Carving up
 * the address space is a decision about the shape of the network rather than
 * about a single machine, which is the line this deployment draws between admin
 * and operator elsewhere too — an operator brings clients up inside a realm
 * that already exists.
 */
@Controller('realms')
export class RealmController {
  constructor(private readonly realms: RealmService) {}

  @Roles(GuardianRole.Admin)
  @Post()
  create(
    @Body() dto: CreateRealmDto,
    @CurrentUser('subject') subject: string,
  ): Promise<Realm> {
    return this.realms.create(
      dto.name,
      dto.description ?? '',
      dto.cidr,
      subject,
    );
  }

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get()
  list(@Query() query: ListRealmsDto): Promise<Realm[]> {
    return this.realms.findAll(query.status);
  }

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get(':id')
  findOne(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<Realm> {
    return this.realms.findOne(id);
  }

  /** Name and description only — the range is not editable. */
  @Roles(GuardianRole.Admin)
  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateRealmDto,
  ): Promise<Realm> {
    return this.realms.update(id, dto);
  }

  /**
   * Archives a realm. There is no hard delete.
   *
   * Refused while any conflux in it is still active: archiving would leave
   * those clients connected with nothing describing the network they are on.
   * Revoke them first.
   */
  @Roles(GuardianRole.Admin)
  @Delete(':id')
  archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<Realm> {
    return this.realms.archive(id);
  }
}
