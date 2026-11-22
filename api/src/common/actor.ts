import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

import type { GuardianPrincipal } from '../auth/roles';

/** Who asked, and from where: what every record of an operator's change carries. */
export interface Actor {
  /** The Keycloak `sub`. */
  subject: string;
  username: string | null;
  /** The address the API saw: the one hop it trusts has replaced any the client claimed. */
  sourceAddr: string | null;
}

/**
 * The address a request came from, as the API saw it: `main.ts` trusts
 * exactly one proxy hop, and caddy, that hop, replaces any `X-Forwarded-For`
 * a client sent with the address it observed.
 */
export function sourceAddrOf(request: Request): string | null {
  return request.ip ?? request.socket.remoteAddress ?? null;
}

/** The caller of a request, as a record of what they changed names them. */
export function actorOf(user: GuardianPrincipal, request: Request): Actor {
  return {
    subject: user.subject,
    username: user.username ?? null,
    sourceAddr: sourceAddrOf(request),
  };
}

/**
 * Injects the caller as an `Actor`. Only on a route that is not `@Public()`:
 * the global guard has put the principal on the request by then.
 */
export const CurrentActor = createParamDecorator(
  (_field: unknown, ctx: ExecutionContext): Actor => {
    const request = ctx
      .switchToHttp()
      .getRequest<Request & { user: GuardianPrincipal }>();
    return actorOf(request.user, request);
  },
);
