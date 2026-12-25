import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  anchorReason,
  isServiceError,
  mapGrpcError,
} from '../anchor/anchor.errors';
import { Reason } from '../anchor/gen/anchor/v1/common';
import type { AdminNodeService } from '../observability/admin-node.service';

export const CONNECT_MS = 10_000;

/** Best-effort `connectPeer` so `anchor` proves realm membership before policy/JIT/control RPCs. */
export async function connectPeerBestEffort(
  adminNodes: Pick<AdminNodeService, 'consoleActs' | 'adminNodeFor'>,
  realmId: string,
  anchorId: string | null | undefined,
): Promise<void> {
  if (!anchorId || !adminNodes.consoleActs) return;
  await adminNodes
    .adminNodeFor(realmId)
    ?.connectPeer(anchorId, CONNECT_MS)
    .catch(() => undefined);
}

/** Rebuilds an `HttpException` with a scrubbed message while preserving its class, status, and cause. */
export function withScrubbedMessage(
  error: HttpException,
  message: string,
): HttpException {
  const opts = error.cause !== undefined ? { cause: error.cause } : undefined;
  if (error instanceof BadRequestException)
    return new BadRequestException(message, opts);
  if (error instanceof ForbiddenException)
    return new ForbiddenException(message, opts);
  if (error instanceof NotFoundException)
    return new NotFoundException(message, opts);
  if (error instanceof ConflictException)
    return new ConflictException(message, opts);
  if (error instanceof BadGatewayException)
    return new BadGatewayException(message, opts);
  if (error instanceof GatewayTimeoutException) {
    return new GatewayTimeoutException(message, opts);
  }
  if (error instanceof ServiceUnavailableException) {
    return new ServiceUnavailableException(message, opts);
  }
  if (error instanceof InternalServerErrorException) {
    return new InternalServerErrorException(message, opts);
  }
  return new HttpException(message, error.getStatus(), opts);
}

/**
 * What an operator is told when an order or a block they asked for does not
 * go through, in anchor's own words.
 *
 * The first mapping here of order reasons, because nothing before acted on a
 * member: the telemetry poller records an order's failure as a fact about the
 * fleet rather than answering anybody (`failureOf`). An action is answered, so
 * each reason gets the status that says whose move it is:
 *
 *  - **409, a rule held.** anchor refused: the power is not held, the member
 *    is in another realm, it was started without a directory, another grant
 *    reached it first, it is blocked, a policy entry was refused, or a realm
 *    quota was exceeded. anchor's message names which, and is passed on whole
 *    — guardian has nothing to add to "the member was started without a
 *    directory".
 *  - **503, no path.** Nothing was sent: the admin node has no route to the
 *    member. It is offline, or has not been heard from.
 *  - **504, no answer.** Sent, and nothing came back before the order's
 *    lifetime ran out. Whether the member carried it out is unknown.
 *  - **502, the member's own error.** It answered, with a failure of its own:
 *    its host would not be set up to forward, say.
 *  - **400, the request.** A reason too long, an end in the past, a list past
 *    what an order carries.
 *
 * Anything else is the daemon's ordinary vocabulary (`mapGrpcError`), and
 * anything that is not a gRPC error at all is a bug, re-thrown as it is.
 */
export function controlError(error: unknown): unknown {
  if (!isServiceError(error)) return error;

  switch (anchorReason(error)) {
    case Reason.REASON_BLOCK_REFUSED:
    case Reason.REASON_ORDER_REFUSED:
    case Reason.REASON_PEER_BLOCKED:
    case Reason.REASON_POLICY_REFUSED:
    case Reason.REASON_REALM_LIMIT_EXCEEDED:
      return new ConflictException(error.details);
    case Reason.REASON_ORDER_UNREACHABLE:
      return new ServiceUnavailableException(
        `The admin node has no route to the node, so the order was not sent: ${error.details}`,
      );
    case Reason.REASON_ORDER_TIMEOUT:
      return new GatewayTimeoutException(
        'The node did not respond in time; it is unknown whether the order ' +
          `was carried out: ${error.details}`,
      );
    case Reason.REASON_ORDER_FAILED:
      return new BadGatewayException(error.details);
    default:
      break;
  }

  return mapGrpcError(error) satisfies HttpException;
}
