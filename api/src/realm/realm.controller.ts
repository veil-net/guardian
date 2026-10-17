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
 * The overlay realm tree, as an operator manages it.
 *
 * **Every write here is `admin`, and that includes the rename.** Reading is
 * `user`, which through the composites is every tier.
 *
 * Not an additive-against-destructive split, which is the shape the rest of this
 * API uses: minting an overlay sub-realm **spends a delegation level that
 * archiving does not give back**, because `pathLen` is signed into a chain and
 * this guardian cannot re-sign its own. On tier2 there is exactly one to spend.
 * So creating is closer to irreversible than deleting, and the whole of this
 * controller sits above `manager` — a manager runs the fleet inside the tree and
 * does not reshape the tree.
 *
 * The rename is the weakest of the three and is `admin` anyway. A tier boundary
 * an operator can state in one sentence is worth more than a route-by-route
 * judgement about how much damage each does.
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
  @Roles(GuardianRole.User)
  async list(@Query() query: ListRealmsDto): Promise<RealmView[]> {
    const rows = await this.realms.findAll(query.status);

    return rows.map(toRealmView);
  }

  @Get(':id')
  @Roles(GuardianRole.User)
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
    @CurrentUser('subject') subject: string,
  ): Promise<RealmView> {
    return toRealmView(await this.realms.rename(id, body, subject));
  }

  @Delete(':id')
  @Roles(GuardianRole.Admin)
  async archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<RealmView> {
    return toRealmView(await this.realms.archive(id, subject));
  }
}
