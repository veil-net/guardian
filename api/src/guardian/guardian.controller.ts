import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import type { ConfigType } from '@nestjs/config';
import guardianConfig from '../config/guardian.config';

/**
 * What this deployment is, as VeilNet sees it.
 *
 * Named for the guardian rather than for the leaf node it reports on, because
 * `node` means three things in this codebase -- the runtime, a conflux node,
 * and the leaf -- and this is the one route that speaks for the deployment as
 * a whole.
 *
 * One route, and it answers the question every other VeilNet route's failure
 * eventually reduces to: is this Guardian enrolled, at what tier, and against
 * which endpoints. Nothing sealed and no secret from the credential — public keys,
 * ids and URLs.
 *
 * 503 rather than 404 when there is no credential. The route exists; the deployment
 * has simply not joined VeilNet, and that is a configuration answer rather than
 * a routing one.
 */
@Controller('guardian')
export class GuardianController {
  constructor(
    @Inject(guardianConfig.KEY)
    private readonly config: ConfigType<typeof guardianConfig>,
  ) {}

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get()
  status() {
    const credential = this.config.credential;
    if (!credential) {
      throw new ServiceUnavailableException(
        'This Guardian is not enrolled in VeilNet. Re-run setup.sh with --credential.',
      );
    }

    return {
      guardian: {
        id: credential.guardian.id,
        name: credential.guardian.name,
        accountPublicKey: credential.guardian.accountPublicKey,
        /**
         * The tier the *running node's config* was rendered at, which is not
         * necessarily what the guardian is entitled to now. A `free` credential
         * under an upgraded guardian means this node needs enrolling again —
         * it has no `leafnodes` block and never will.
         */
        tier: credential.guardian.tier,
      },
      node: {
        nodeId: credential.node.nodeId,
        name: credential.node.name,
      },
      relay: {
        // Empty on a tier with no bridge, which is how the traveller renders it.
        leafUrl: credential.server.leafUrl,
        travellerUrl: this.config.travellerUrl,
      },
      local: {
        // How the API reaches the node, and how a conflux does. The second is
        // the one that can be unset, and conflux node credentials cannot be built
        // without it.
        internalUrl: this.config.localUrl,
        publicUrl: this.config.nodePublicUrl,
      },
      confluxAuthTtlSeconds: this.config.confluxAuthTtlSeconds,
      enrolledAt: credential.issuedAt,
    };
  }
}
