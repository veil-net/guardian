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
 * API uses: minting an overlay sub-realm **signs a delegation that archiving
 * cannot take back**. Revocation is by expiry, so a sub-realm's chain, and every
 * credential beneath it, verifies until its own `notAfter` whatever happens to
 * the row; archiving only stops renewing it. So creating is closer to
 * irreversible than deleting, and the whole of this controller sits above
 * `manager` — a manager runs the fleet inside the tree and does not reshape the
 * tree.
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
