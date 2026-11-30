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
import { NODE_THROTTLE } from '../common/throttle';
import { RenewNodeDto } from './conflux-node.dto';
import { ManifestLinks } from './conflux-node.links';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Where a commissioned node comes back for a fresh credential, and where a
 * phone collects its manifest by the link it was shown.
 *
 * **Its own controller, not a route on the operator one, because the caller is a
 * different kind of thing.** Every other route in this API is reached by a
 * person holding a role in Keycloak, through a bearer token that names a
 * subject, nested under a realm they were shown in a UI. This one is reached by
 * an unattended process on a machine in a cupboard that has no session, no
 * person, and — routinely — an expired credential. Putting it beside routes that
 * are session-authenticated would invite somebody to assume it was.
 *
 * Its two routes are among the four `@Public()` ones in this API that are not
 * health probes -- the others are the collector's OTLP ingestion
 * (`inventory/otlp.controller.ts`, held to its own bearer) and the certificate
 * authorities' distribution point (`pki/pki.public.controller.ts`, published
 * files only) -- and `@Public()` is **not the same as
 * unauthenticated**: the bearer presented is
 * checked in the service, a renewal's in constant time against a per-node
 * secret sealed in the database, a manifest link's against the hash of the one
 * bearer issued for it. What they are public *to* is `JwtAuthGuard`, which
 * knows only about people.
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
 * What is left is the cost of being asked: this is a route an unauthenticated
 * caller on the internet can reach, and each request is a database read, an
 * unseal and — when it succeeds — an ML-DSA signature. The limits are generous
 * against honest traffic and bound the rest (`NODE_THROTTLE`).
 *
 * They also bound how fast the renewal audit table can grow, which is the
 * other reason a refusal is only recorded for a node that exists.
 */
@Controller('nodes/:id')
export class ConfluxNodeMachineController {
  constructor(
    private readonly nodes: ConfluxNodeService,
    private readonly links: ManifestLinks,
  ) {}

  /**
   * Ten a minute for each node from each address, and a hundred a minute from
   * one address whatever nodes it names (`common/throttle.ts`).
   *
   * By the node and not the address alone, because the callers share
   * addresses: several machines behind one NAT, or an office of phones, each
   * of which sleeps, wakes and comes back on its own schedule. By the address
   * alone they spent one minute between them, and the eleventh request of any
   * of them locked all of them out for the next.
   */
  @Post('credential')
  @HttpCode(HttpStatus.OK)
  @Public()
  @Throttle(NODE_THROTTLE)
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
    // the one the throttle above counts by, rather than caddy's for the whole
    // fleet.
    return this.nodes.renew(
      nodeId,
      secret,
      body.anchorId,
      sourceAddrOf(request),
    );
  }

  /**
   * A phone collecting its manifest by the link its manager was shown
   * (contract §10): `Authorization: Bearer <nodeId>.<token>`, the link's
   * fragment verbatim, and no body.
   *
   * A POST with a header, never a GET of an address: whatever fetches the
   * link's address on the way -- a camera's preview, a mail scanner -- sends
   * neither, so it spends nothing and is told nothing. Answered once; every
   * refusal is the same 403; counted as a renewal is, by the node and the
   * address.
   */
  @Post('manifest')
  @HttpCode(HttpStatus.OK)
  @Public()
  @Throttle(NODE_THROTTLE)
  async manifest(
    @Req() request: Request,
    @Param('id') id: string,
  ): Promise<{ manifest: string }> {
    const { id: nodeId, secret } = parseMachineToken(
      request.headers.authorization,
      id,
    );

    return {
      manifest: await this.links.redeem(nodeId, secret, sourceAddrOf(request)),
    };
  }
}
