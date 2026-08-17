import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import {
  ConfluxService,
  type ConfluxCredential,
  type IssuedConfluxCredential,
} from './conflux.service';
import { IssueConfluxCredentialDto, ListConfluxCredentialsDto } from './dto';
import { TurnService } from './turn.service';
import { VEILNET_CONFIG, type VeilnetConfig } from './veilnet.config';

/**
 * VeilNet: what this guardian is enrolled as, and the credentials it issues to
 * its own conflux clients.
 *
 * **Issuing sits with the operator role and revoking with admin.** The line
 * worth drawing is additive against destructive: issuing is what bringing a
 * client up takes, while revoking cuts one off. Reading is open to all three
 * roles, auditor included -- a credential record holds no secret.
 *
 * Every route reports 503 rather than 404 when this Guardian carries no
 * guardian bundle. The routes exist; the deployment has simply not joined
 * VeilNet, and that is a configuration answer rather than a routing one.
 */
@Controller('veilnet')
export class VeilnetController {
  constructor(
    @Inject(VEILNET_CONFIG) private readonly config: VeilnetConfig,
    private readonly conflux: ConfluxService,
    private readonly turn: TurnService,
  ) {}

  private requireBundle() {
    const bundle = this.config.bundle;
    if (!bundle) {
      throw new ServiceUnavailableException(
        'This Guardian is not enrolled in VeilNet. Re-run setup.sh with --bundle.',
      );
    }
    return bundle;
  }

  /**
   * What this guardian is, as VeilNet sees it.
   *
   * Public keys, ids and a tier -- nothing sealed, and no secret from the
   * bundle. The tier is the one worth reading: it says whether this node has a
   * bridge into VeilNet at all, and a `free` bundle under an upgraded guardian
   * means the node needs enrolling again.
   */
  @Roles(GuardianRole.Admin, GuardianRole.Operator, GuardianRole.Auditor)
  @Get()
  status() {
    const bundle = this.requireBundle();

    return {
      guardian: {
        id: bundle.guardian.id,
        name: bundle.guardian.name,
        accountPublicKey: bundle.guardian.accountPublicKey,
        tier: bundle.guardian.tier,
      },
      node: {
        credentialId: bundle.node.credentialId,
        name: bundle.node.name,
      },
      relay: {
        // Empty on a tier with no bridge, which is how the traveller renders it.
        leafUrl: bundle.server.leafUrl,
        travellerUrl: this.config.travellerUrl,
      },
      local: { url: this.config.localUrl },
      confluxAuthTtlSeconds: this.config.confluxAuthTtlSeconds,
      turnConfigured: this.turn.available,
      enrolledAt: bundle.issuedAt,
    };
  }

  /**
   * ICE servers for a conflux client, with a freshly minted TURN credential.
   *
   * Minted per call and short-lived, so this is a read that hands out a secret:
   * operator and above only. Nothing is stored -- coturn verifies the
   * credential arithmetically and has never heard of the client.
   */
  @Roles(GuardianRole.Admin, GuardianRole.Operator)
  @Get('ice')
  ice(@Query('name') name?: string) {
    this.requireBundle();

    if (!this.turn.available) {
      throw new ServiceUnavailableException(
        'No STUN/TURN server is configured. Set TURN_PUBLIC_HOST.',
      );
    }

    return this.turn.configuration(name ?? 'conflux');
  }

  /**
   * Issues a credential for one conflux client, and returns the only copy of
   * its token there will ever be.
   *
   * The token works on both paths: connected to this guardian's own node, or
   * connected straight to the traveller. Both land in the same account.
   */
  @Roles(GuardianRole.Admin, GuardianRole.Operator)
  @Post('conflux')
  async issue(
    @Body() dto: IssueConfluxCredentialDto,
    @CurrentUser('subject') subject: string,
  ): Promise<IssuedConfluxCredential> {
    this.requireBundle();

    return this.conflux.issue(dto.name, dto.description ?? '', subject);
  }

  @Roles(GuardianRole.Admin, GuardianRole.Operator, GuardianRole.Auditor)
  @Get('conflux')
  list(
    @Query() query: ListConfluxCredentialsDto,
  ): Promise<ConfluxCredential[]> {
    this.requireBundle();

    return this.conflux.findAll(query.status);
  }

  @Roles(GuardianRole.Admin, GuardianRole.Operator, GuardianRole.Auditor)
  @Get('conflux/:id')
  findOne(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<ConfluxCredential> {
    this.requireBundle();

    return this.conflux.findOne(id);
  }

  /**
   * Revokes one client, leaving every other one connected.
   *
   * **It does not drop a live connection.** Authorization is asked when a
   * connection opens, so a revoked client stays attached until its user JWT
   * expires -- bounded by `confluxAuthTtlSeconds`, reported by `GET /veilnet`.
   */
  @Roles(GuardianRole.Admin)
  @Delete('conflux/:id')
  revoke(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<ConfluxCredential> {
    this.requireBundle();

    return this.conflux.revoke(id, subject);
  }
}
