import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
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
import {
  hasPermission,
  resolveHumanPermissions,
  type Permission,
} from '../auth/permissions';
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
import { ServiceAccountsService } from './service-accounts.service';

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
    /** What a person's agent's owner holds, which a privilege an admin gives it must be within. */
    private readonly people: AccountsService,
    /** Which accounts a manager sees: within the realms they operate and the privileges they hold. */
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @RequirePermission('service-accounts:read')
  async list(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceAccountsListView> {
    const [list, bound] = await Promise.all([
      this.serviceAccounts.list(),
      this.realmAccess.serviceAccountBound(user),
    ]);
    if (!bound) return list;
    // A manager is offered only the privileges they hold to give.
    const held = resolveHumanPermissions(user.roles);
    return {
      ...list,
      availableScopes: list.availableScopes.filter((s) =>
        hasPermission(held, s as Permission),
      ),
      serviceAccounts: list.serviceAccounts.filter(bound),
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

  @Get(':id')
  @RequirePermission('service-accounts:read')
  async findOne(
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceAccountView> {
    return this.bounded(id, user);
  }

  @Post()
  @RequirePermission('service-accounts:write')
  async create(
    @Body() body: CreateServiceAccountDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CreatedServiceAccountView> {
    const bound = await this.realmAccess.serviceAccountBound(user);
    if (
      bound &&
      !bound({
        realmScope: body.realmScope,
        realmIds: body.realmScope === 'specific' ? (body.realmIds ?? []) : [],
        scopes: body.scopes,
      })
    ) {
      throw beyond();
    }
    return this.serviceAccounts.create(body, actor);
  }

  @Patch(':id')
  @RequirePermission('service-accounts:write')
  async update(
    @Param('id', uuid) id: string,
    @Body() body: UpdateServiceAccountDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceAccountView> {
    const bound = await this.realmAccess.serviceAccountBound(user);
    if (bound) {
      const now = await this.bounded(id, user, bound);
      const realmScope = body.realmScope ?? now.realmScope;
      const after = {
        realmScope,
        realmIds:
          realmScope !== 'specific'
            ? []
            : (body.realmIds ??
              (body.realmScope !== undefined ? [] : now.realmIds)),
        scopes: body.scopes ?? now.scopes,
      };
      if (!bound(after)) throw beyond();
    }
    return this.serviceAccounts.update(id, body, actor, 'admin', {
      ownerRoles: (subject) => this.people.rolesOf(subject),
    });
  }

  @Post(':id/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('service-accounts:write')
  async rotate(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RotatedServiceAccountView> {
    await this.bounded(id, user);
    return this.serviceAccounts.rotate(id, actor);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('service-accounts:write')
  async revoke(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<void> {
    await this.bounded(id, user);
    return this.serviceAccounts.revoke(id, actor);
  }

  /**
   * The account, if the person sees it: one beyond what a manager holds is
   * not found, as their list never showed it.
   */
  private async bounded(
    id: string,
    user: GuardianPrincipal,
    known?: ((sa: BoundedServiceAccount) => boolean) | null,
  ): Promise<ServiceAccountView> {
    const bound =
      known === undefined
        ? await this.realmAccess.serviceAccountBound(user)
        : known;
    const sa = await this.serviceAccounts.findOne(id);
    if (bound && !bound(sa)) {
      throw new NotFoundException('Service account not found');
    }
    return sa;
  }

  /** The accounts whose events a person reads: every one (`null`), or a manager's. */
  private async only(user: GuardianPrincipal): Promise<string[] | null> {
    const bound = await this.realmAccess.serviceAccountBound(user);
    if (!bound) return null;
    return (await this.serviceAccounts.list()).serviceAccounts
      .filter(bound)
      .map((s) => s.id);
  }
}

const beyond = () =>
  new ForbiddenException(
    'A manager gives a service account only the realms they operate and the privileges they hold.',
  );
