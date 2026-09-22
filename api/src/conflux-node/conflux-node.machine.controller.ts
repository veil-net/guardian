import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';

import { Public } from '../auth/decorators';
import { parseMachineToken } from '../auth/machine.token';
import { RenewNodeDto } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Where a commissioned machine comes back for a fresh credential.
 *
 * **Its own controller, not a route on the operator one, because the caller is a
 * different kind of thing.** Every other route in this API is reached by a
 * person holding a role in Keycloak, through a bearer token that names a
 * subject, nested under a realm they were shown in a UI. This one is reached by
 * an unattended process on a machine in a cupboard that has no session, no
 * person, and — routinely — an expired credential. Putting it beside routes that
 * are session-authenticated would invite somebody to assume it was.
 *
 * It is the only `@Public()` route in this API that is not a health probe, and
 * `@Public()` is **not the same as unauthenticated**: the bearer presented is
 * checked in the service, in constant time, against a per-node secret sealed in
 * the database. What it is public *to* is `JwtAuthGuard`, which knows only about
 * people.
 *
 * Three things are checked and all three are about the same machine: the
 * bearer's id equals the `:id` in the path, the secret matches, and the
 * `anchorId` in the body equals the row's. The third is what stops a valid token
 * being used to mint a chain for a different anchor.
 *
 * **It works after the credential has expired**, and that is a requirement
 * rather than an accident. A machine off a shelf after a month renews on its
 * next start and keeps its AnchorID and its overlay address. The alternative —
 * refusing, and re-enrolling — is a new identity, a new address, and every peer
 * that had the old one orphaned with nothing said, so conflux will not do it and
 * this must not make it necessary.
 *
 * The request and response shapes are `docs/contracts/guardian-node.md`, which
 * conflux implements on the other side. `{"anchorId": "anchor…"}` in,
 * `{"chain": "<base64>", "notAfter": "<timestamp>"}` out.
 */
@Controller('nodes/:id/credential')
export class ConfluxNodeMachineController {
  constructor(private readonly nodes: ConfluxNodeService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Public()
  renew(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: RenewNodeDto,
  ): Promise<{ chain: string; notAfter: string }> {
    const { id: nodeId, secret } = parseMachineToken(
      request.headers.authorization,
      id,
    );

    return this.nodes.renew(nodeId, secret, body.anchorId);
  }
}
