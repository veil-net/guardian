import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import type { ConfigType } from '@nestjs/config';
import veilnetConfig from '../config/veilnet.config';

/**
 * What this deployment is, as VeilNet sees it.
 *
 * One route, and it answers the question every other VeilNet route's failure
 * eventually reduces to: is this Guardian enrolled, at what tier, and against
 * which endpoints. Nothing sealed and no secret from the bundle — public keys,
 * ids and URLs.
 *
 * 503 rather than 404 when there is no bundle. The route exists; the deployment
 * has simply not joined VeilNet, and that is a configuration answer rather than
 * a routing one.
 */
@Controller('node')
export class NodeController {
  constructor(
    @Inject(veilnetConfig.KEY)
    private readonly config: ConfigType<typeof veilnetConfig>,
  ) {}

  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  @Get()
  status() {
    const bundle = this.config.bundle;
    if (!bundle) {
      throw new ServiceUnavailableException(
        'This Guardian is not enrolled in VeilNet. Re-run setup.sh with --bundle.',
      );
    }

    return {
      guardian: {
        id: bundle.guardian.id,
        name: bundle.guardian.name,
        accountPublicKey: bundle.guardian.accountPublicKey,
        /**
         * The tier the *running node's config* was rendered at, which is not
         * necessarily what the guardian is entitled to now. A `free` bundle
         * under an upgraded guardian means this node needs enrolling again —
         * it has no `leafnodes` block and never will.
         */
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
      local: {
        // How the API reaches the node, and how a conflux does. The second is
        // the one that can be unset, and conflux node credentials cannot be built
        // without it.
        internalUrl: this.config.localUrl,
        publicUrl: this.config.nodePublicUrl,
      },
      confluxAuthTtlSeconds: this.config.confluxAuthTtlSeconds,
      enrolledAt: bundle.issuedAt,
    };
  }
}
