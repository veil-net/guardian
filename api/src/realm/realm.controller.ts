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
import {
  ListRealmsDto,
  MintRealmDto,
  UpdateRealmDto,
  toRealmView,
  type RealmView,
} from './realm.dto';
import { RealmService } from './realm.service';

/**
 * The realm tree, as an operator manages it.
 *
 * Minting and archiving are `admin`; reading is every role. The asymmetry is the
 * one already in this codebase — additive against destructive — with one
 * addition: minting a sub-realm **spends a delegation level that cannot be
 * recovered by archiving it**, because `pathLen` is signed into a chain and this
 * guardian cannot re-sign its own. That makes it closer to destructive than it
 * looks, which is why it is not `user`.
 */
@Controller('realms')
export class RealmController {
  constructor(private readonly realms: RealmService) {}

  @Post()
  @Roles(GuardianRole.Admin)
  async mint(
    @Body() body: MintRealmDto,
    @CurrentUser('subject') subject: string,
  ): Promise<RealmView> {
    return toRealmView(
      await this.realms.mint({
        name: body.name,
        description: body.description ?? '',
        cidr: body.cidr,
        createdBy: subject,
      }),
    );
  }

  @Get()
  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  async list(@Query() query: ListRealmsDto): Promise<RealmView[]> {
    const rows = await this.realms.findAll(query.status);

    return rows.map(toRealmView);
  }

  @Get(':id')
  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  async findOne(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<RealmView> {
    return toRealmView(await this.realms.findOne(id));
  }

  @Patch(':id')
  @Roles(GuardianRole.Admin)
  async update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateRealmDto,
  ): Promise<RealmView> {
    return toRealmView(await this.realms.rename(id, body));
  }

  @Delete(':id')
  @Roles(GuardianRole.Admin)
  async archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<RealmView> {
    return toRealmView(await this.realms.archive(id));
  }
}
