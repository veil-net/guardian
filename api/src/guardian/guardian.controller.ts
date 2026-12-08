import { Controller, Get } from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { GuardianService, type GuardianStatus } from './guardian.service';

/**
 * What this deployment was given, and how its one relationship upward is doing.
 *
 * `user`, which through the composites is every tier: it carries public
 * identifiers, two dates and the reason the last renewal failed, and none of
 * that is a secret.
 * Nothing sealed is reachable from here — the response is built field by field
 * rather than spread out of a row, so a column added later is absent by default.
 */
@Controller('guardian')
export class GuardianController {
  constructor(
    private readonly guardian: GuardianService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /**
   * `adopted: false` rather than a 503 when nothing has been ingested.
   *
   * It is a state the UI has to render — "this deployment has a credential to be
   * given" is the first screen an operator sees — and an error status would make
   * the normal first boot indistinguishable from a fault.
   */
  @Get()
  @Roles(GuardianRole.User)
  @ServiceScope(
    'realms:read',
    'realms:manage',
    'nodes:read',
    'nodes:manage',
    'nodes:control',
    'telemetry:read',
    'inventory:read',
    'audit:read',
    'pki:read',
    'pki:manage',
    'accounts:read',
    'accounts:provision-scoped',
  )
  status(@CurrentUser() user: GuardianPrincipal): Promise<GuardianStatus> {
    this.realmAccess.assertAllRealms(user);
    return this.guardian.status();
  }
}
