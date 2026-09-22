import { Controller, Get } from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { GuardianService, type GuardianStatus } from './guardian.service';

/**
 * What this deployment was given, and how its one relationship upward is doing.
 *
 * Readable by every role, including auditor: it carries public identifiers, two
 * dates and the reason the last renewal failed, and none of that is a secret.
 * Nothing sealed is reachable from here — the response is built field by field
 * rather than spread out of a row, so a column added later is absent by default.
 */
@Controller('guardian')
export class GuardianController {
  constructor(private readonly guardian: GuardianService) {}

  /**
   * `adopted: false` rather than a 503 when nothing has been ingested.
   *
   * It is a state the UI has to render — "this deployment has a credential to be
   * given" is the first screen an operator sees — and an error status would make
   * the normal first boot indistinguishable from a fault.
   */
  @Get()
  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  status(): Promise<GuardianStatus> {
    return this.guardian.status();
  }
}
