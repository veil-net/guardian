import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import { CurrentUser, RequirePermission } from '../../auth/decorators';
import { RealmAccessService } from '../../auth/realm-access.service';
import type { GuardianPrincipal } from '../../auth/roles';
import { CATALOGUE, type Catalogue, type Control } from '../catalogue';
import { controlStatus, type TestStatus } from './checks';
import {
  AuditTestsService,
  type TestDetail,
  type TestView,
} from './audit-tests.service';

export class ConfigureTestDto {
  /** An enabled account's id, or null for none. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  owner?: string | null;

  /** Days a test may stay wrong before it is overdue, or null for no deadline. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(({ value }: { value: unknown }) => value)
  @IsInt()
  @Min(1)
  @Max(365)
  deadlineDays?: number | null;
}

/** A requirement in the catalogue, with its status from its tests' latest run. */
type ControlWithStatus = Control & { status: TestStatus | 'untested' };

/**
 * Guardian's tests of its own records, and the catalogue each bears on, with
 * every requirement's status worked out here from its tests. Reading is
 * `auditor` (and `admin`); running them now, setting owners and deadlines are `admin`.
 */
@Controller('audit')
export class TestsController {
  constructor(
    private readonly tests: AuditTestsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /**
   * What guardian can evidence, framework by framework: each requirement, the
   * evidence and tests that bear on it with its status from their latest run,
   * and the known gaps against it.
   */
  @Get('catalogue')
  @RequirePermission('compliance:read')
  async catalogue(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Catalogue & { frameworks: { controls: ControlWithStatus[] }[] }> {
    await this.realmAccess.assertAllRealms(
      user,
      'Compliance catalogue requires access to all realms.',
    );
    const latest = await this.tests.statuses();
    return {
      ...CATALOGUE,
      frameworks: CATALOGUE.frameworks.map((f) => ({
        ...f,
        controls: f.controls.map((c) => ({
          ...c,
          status: controlStatus(c.tests, latest),
        })),
      })),
    };
  }

  @Get('tests')
  @RequirePermission('compliance:read')
  async list(@CurrentUser() user: GuardianPrincipal): Promise<TestView[]> {
    await this.realmAccess.assertAllRealms(
      user,
      'Compliance test list requires access to all realms.',
    );
    return this.tests.list();
  }

  /** Runs every test now; answers them as they stand after. */
  @Post('tests/run')
  @HttpCode(200)
  @RequirePermission('compliance:write')
  async run(@CurrentUser() user: GuardianPrincipal): Promise<TestView[]> {
    await this.realmAccess.assertAllRealms(
      user,
      'Running compliance tests requires access to all realms.',
    );
    await this.tests.run();
    return this.tests.list();
  }

  @Get('tests/:id')
  @RequirePermission('compliance:read')
  async detail(
    @Param('id') id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<TestDetail> {
    await this.realmAccess.assertAllRealms(
      user,
      'Compliance test details require access to all realms.',
    );
    return this.tests.detail(id);
  }

  @Patch('tests/:id')
  @RequirePermission('compliance:write')
  async configure(
    @Param('id') id: string,
    @Body() body: ConfigureTestDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<TestView> {
    await this.realmAccess.assertAllRealms(
      user,
      'Configuring compliance tests requires access to all realms.',
    );
    return this.tests.configure(id, body, user.username ?? user.subject);
  }
}
