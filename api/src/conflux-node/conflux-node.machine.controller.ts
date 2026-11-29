import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';

import { Public } from '../auth/decorators';
import { parseMachineToken } from '../auth/machine.token';
import { sourceAddrOf } from '../common/actor';
import { addressTracker } from '../common/throttle';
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
 * It is one of three `@Public()` routes in this API that are not health
 * probes -- the others are the collector's OTLP ingestion
 * (`inventory/otlp.controller.ts`, held to its own bearer) and the certificate
 * authorities' distribution point (`pki/pki.public.controller.ts`, published
 * files only) -- and `@Public()` is **not the same as
 * unauthenticated**: the bearer presented is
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
 * conflux implements on the other side. `{"anchorId": "anchor…", "taints": […]}`
 * in, `{"chain": "<base64>", "notAfter": "<timestamp>", "bootstrap": […]}` out.
 *
 * **Throttled, and not because the secret is guessable.** It is 256 bits of
 * CSPRNG output compared in constant time, so a brute force is not the threat.
 * What is left is the cost of being asked: this is the one route an
 * unauthenticated caller on the internet can reach, and each request is a
 * database read, an unseal and — when it succeeds — an ML-DSA signature. The
 * limit is generous against honest traffic and bounds the rest.
 *
 * It also bounds how fast the renewal audit table can grow, which is the other
 * reason a refusal is only recorded for a node that exists.
 */
@Controller('nodes/:id/credential')
export class ConfluxNodeMachineController {
  constructor(private readonly nodes: ConfluxNodeService) {}

  /**
   * Ten a minute per address.
   *
   * A machine renews at two thirds of its window — once every sixty days on the
   * default — and, at a start, only when that is due or its clock was found
   * off. A running machine retries a failure a minute later (conflux's
   * `minSleep`). One starting on an expired credential renews before each try
   * of its restart loop, which backs off from a second to thirty, so it asks
   * about six times in its first half-minute and twice a minute after. Ten
   * covers one machine's worst case with room over, and about five machines
   * behind one NAT all failing at once; more are throttled and catch up on
   * their next try, which is the cost of a bound on the one route an
   * unauthenticated caller can reach.
   *
   * By the address alone, whatever the bearer: one shaped like an operator's
   * token would otherwise be a count of its own (`operatorTracker`), and a
   * caller writing a fresh one each time would never meet this limit.
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000, getTracker: addressTracker } })
  renew(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: RenewNodeDto,
  ): Promise<{ chain: string; notAfter: string; bootstrap: string[] }> {
    const { id: nodeId, secret } = parseMachineToken(
      request.headers.authorization,
      id,
    );

    // What was observed rather than what was claimed: the address caddy saw.
    // main.ts trusts exactly one proxy hop and caddy discards any
    // X-Forwarded-For a client sent, so this is the node's own address -- and
    // the one the throttle above counts per, rather than caddy's for the whole
    // fleet.
    return this.nodes.renew(
      nodeId,
      secret,
      body.anchorId,
      sourceAddrOf(request),
    );
  }
}
