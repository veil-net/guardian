import {
  Controller,
  Get,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { TurnService, type IceConfiguration } from './turn.service';

/**
 * ICE servers, with a freshly minted TURN credential.
 *
 * **Not part of conflux node credentials, deliberately.** A TURN credential
 * expires within the hour and those are issued once, so baking one in would
 * hand out a credential that is dead before most clients first use it. Anything
 * with a lifetime shorter than the artifact belongs on the connection instead —
 * which is where a node will ask for it, over NATS, once connected.
 *
 * Until that exists, this route is how an operator sees what will be handed
 * out, and how anything integrating today gets it. Minted per call and
 * short-lived, so it is a read that hands out a secret: `user` and above, never
 * `auditor`.
 */
@Controller('ice')
export class TurnController {
  constructor(private readonly turn: TurnService) {}

  @Roles(GuardianRole.Admin, GuardianRole.User)
  @Get()
  configuration(@Query('name') name?: string): IceConfiguration {
    if (!this.turn.available) {
      throw new ServiceUnavailableException(
        'No STUN/TURN server is configured. Set TURN_PUBLIC_HOST in .env and re-run setup.sh.',
      );
    }

    // The name rides in the credential's username, which puts a relayed session
    // in coturn's log next to whatever asked for it. A conflux id is the useful
    // thing to pass; nothing checks it, because nothing can -- the credential
    // is verified arithmetically and coturn has never heard of the client.
    return this.turn.configuration(name ?? 'conflux');
  }
}
