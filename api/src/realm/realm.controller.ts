import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import {
  GuardianRole,
  REALM_MEMBER,
  type GuardianPrincipal,
} from '../auth/roles';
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
  constructor(
    private readonly realms: RealmService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Post()
  @Roles(GuardianRole.Admin)
  @ServiceScope('realms:manage')
  async mint(
    @Body() body: MintRealmDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmView> {
    if (
      this.realmAccess.isServiceAccount(user) &&
      user.realmScope !== 'all' &&
      user.realmScope !== 'own-created'
    ) {
      throw new ForbiddenException(
        'Service accounts restricted to specific sub-realms cannot mint new sub-realms.',
      );
    }
    return toRealmView(
      await this.realms.mint({
        name: body.name,
        description: body.description ?? '',
        cidr: body.cidr,
        createdBy: user.subject,
      }),
    );
  }

  @Get()
  @Roles(GuardianRole.User, REALM_MEMBER)
  @ServiceScope('realms:read', 'realms:manage')
  async list(
    @Query() query: ListRealmsDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmView[]> {
    const [allowed, rows] = await Promise.all([
      this.realmAccess.readableRealmIds(user),
      this.realms.findAll(query.status),
    ]);
    if (allowed === null) return rows.map(toRealmView);
    const allowedSet = new Set(allowed);
    return rows.filter((row) => allowedSet.has(row.id)).map(toRealmView);
  }

  @Get(':id')
  @Roles(GuardianRole.User, REALM_MEMBER)
  @ServiceScope('realms:read', 'realms:manage')
  async findOne(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmView> {
    await this.realmAccess.assertRealmAccess(id, user, 'viewer');
    return toRealmView(await this.realms.findOne(id));
  }

  @Patch(':id')
  @Roles(GuardianRole.Admin)
  @ServiceScope('realms:manage')
  async update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateRealmDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmView> {
    await this.realmAccess.assertRealmAccess(id, user, 'operator');
    return toRealmView(await this.realms.rename(id, body, user.subject));
  }

  @Delete(':id')
  @Roles(GuardianRole.Admin)
  @ServiceScope('realms:manage')
  async archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmView> {
    await this.realmAccess.assertRealmAccess(id, user, 'operator');
    return toRealmView(await this.realms.archive(id, user.subject));
  }
}
