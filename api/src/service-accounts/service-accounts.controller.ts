import {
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
  type StreamableFile,
} from '@nestjs/common';

import { AccountsService } from '../accounts/accounts.service';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { delegablePermissions, hasPermission } from '../auth/permissions';
import {
  RealmAccessService,
  type BoundedServiceAccount,
} from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import { rangeFilename, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import {
  CreateServiceAccountDto,
  UpdateServiceAccountDto,
  type CreatedServiceAccountView,
  type RotatedServiceAccountView,
  type ServiceAccountEventView,
  type ServiceAccountView,
  type ServiceAccountsListView,
} from './service-accounts.dto';
import {
  ServiceAccountsService,
  beyondManager,
} from './service-accounts.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Human-managed service accounts for MCP and external automation.
 *
 * `service-accounts` is strictly human-only in the RBAC resource catalogue so a
 * service account can never read, create, escalate, rotate, or revoke service
 * accounts.
 */
@Controller('service-accounts')
export class ServiceAccountsController {
  constructor(
    private readonly serviceAccounts: ServiceAccountsService,
    /** What a person's agent's owner holds, which their agent must be within. */
    private readonly people: AccountsService,
    /** Which accounts a manager reaches: within the realms they operate and the privileges they may hand on, and their own agent alone of people's. */
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @RequirePermission('service-accounts:read')
  async list(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceAccountsListView> {
    const [list, bound] = await Promise.all([
      this.serviceAccounts.list(),
      this.realmAccess.serviceAccountBound(user, 'read'),
    ]);
    if (!bound) return list;
    // A manager is offered only the privileges they may hand on.
    const held = delegablePermissions(user.roles);
    return {
      ...list,
      availableScopes: list.availableScopes.filter((s) =>
        hasPermission(held, s),
      ),
      serviceAccounts: await this.filterVisible(bound, list.serviceAccounts),
    };
  }

  @Get('events')
  @RequirePermission('service-accounts:read')
  async events(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<ServiceAccountEventView>> {
    return this.serviceAccounts.events(toRange(query), await this.only(user));
  }

  @Get('events.csv')
  @RequirePermission('service-accounts:read')
  async eventsCsv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    return streamedAttachment(
      this.serviceAccounts.eventsCsv(range, await this.only(user)),
      'text/csv; charset=utf-8',
      rangeFilename('service-account-events', range.from, range.to, 'csv'),
    );
  }

  /** One account, if the person sees it: one beyond what a manager reaches is not found, as their list never showed it. */
  @Get(':id')
  @RequirePermission('service-accounts:read')
  async findOne(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceAccountView> {
    const bound = await this.realmAccess.serviceAccountBound(user, 'read');
    const sa = await this.serviceAccounts.findOne(id);
    if (bound && (await this.filterVisible(bound, [sa])).length === 0) {
      throw new NotFoundException('Service account not found');
    }
    return sa;
  }

  @Post()
  @RequirePermission('service-accounts:write')
  async create(
    @Body() body: CreateServiceAccountDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CreatedServiceAccountView> {
    this.serviceAccounts.validateRealmScope(
      body.realmScope,
      body.realmIds ?? [],
      body.scopes,
    );
    const bound = await this.realmAccess.serviceAccountBound(user);
    if (
      bound &&
      !bound({
        realmScope: body.realmScope,
        realmIds: body.realmScope === 'specific' ? (body.realmIds ?? []) : [],
        scopes: body.scopes,
      })
    ) {
      throw beyondManager();
    }
    return this.serviceAccounts.create(body, actor);
  }

  /**
   * A change, checked against what a manager may reach in the change's own
   * turn, as the account then stands. An admin's is an admin's; anyone
   * else reaches only their own agent among people's agents, so theirs is
   * its owner's (`ServiceAccountsService.update`).
   */
  @Patch(':id')
  @RequirePermission('service-accounts:write')
  async update(
    @Param('id', uuid) id: string,
    @Body() body: UpdateServiceAccountDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceAccountView> {
    return this.serviceAccounts.update(
      id,
      body,
      actor,
      this.realmAccess.isAdmin(user) ? 'admin' : 'owner',
      {
        ownerRoles: (subject) => this.people.rolesOf(subject),
        within: await this.realmAccess.serviceAccountBound(user),
      },
    );
  }

  @Post(':id/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('service-accounts:write')
  async rotate(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RotatedServiceAccountView> {
    return this.serviceAccounts.rotate(id, actor, {
      within: await this.realmAccess.serviceAccountBound(user),
    });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('service-accounts:write')
  async revoke(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<void> {
    return this.serviceAccounts.revoke(id, actor, {
      within: await this.realmAccess.serviceAccountBound(user),
    });
  }

  /** Filters accounts to those within `bound`, attaching agent ownership in one query. */
  private async filterVisible<T extends BoundedServiceAccount & { id: string }>(
    bound: (sa: BoundedServiceAccount) => boolean,
    items: readonly T[],
  ): Promise<T[]> {
    if (items.length === 0) return [];
    const owners = await this.serviceAccounts.agentOwners(
      items.map((s) => s.id),
    );
    return items.filter((s) =>
      bound({ ...s, agentOwner: owners.get(s.id) ?? null }),
    );
  }

  /** The accounts whose events a person reads: every one (`null`), or a manager's. */
  private async only(user: GuardianPrincipal): Promise<string[] | null> {
    const bound = await this.realmAccess.serviceAccountBound(user, 'read');
    if (!bound) return null;
    const rows = await this.serviceAccounts.listBounded();
    return (await this.filterVisible(bound, rows)).map((s) => s.id);
  }
}
