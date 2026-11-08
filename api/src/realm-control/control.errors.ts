import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  type HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { status } from '@grpc/grpc-js';

import {
  anchorReason,
  isServiceError,
  mapGrpcError,
} from '../anchor/anchor.errors';
import { Reason } from '../anchor/gen/anchor/v1/common';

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
 *    reached it first, or it is blocked. anchor's message names which, and is
 *    passed on whole — guardian has nothing to add to "the member was started
 *    without a directory".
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

  if (error.code === status.INVALID_ARGUMENT) {
    return new BadRequestException(error.details);
  }

  return mapGrpcError(error) satisfies HttpException;
}
