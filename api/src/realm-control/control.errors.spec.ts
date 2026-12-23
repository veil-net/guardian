import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { status } from '@grpc/grpc-js';

import { Reason } from '../anchor/gen/anchor/v1/common';
import { refusal } from '../testing/anchord.errors';
import { controlError } from './control.errors';

describe('controlError', () => {
  it.each([
    [status.PERMISSION_DENIED, Reason.REASON_BLOCK_REFUSED, ConflictException],
    [status.PERMISSION_DENIED, Reason.REASON_ORDER_REFUSED, ConflictException],
    [status.PERMISSION_DENIED, Reason.REASON_PEER_BLOCKED, ConflictException],
    [status.PERMISSION_DENIED, Reason.REASON_POLICY_REFUSED, ConflictException],
    [
      status.PERMISSION_DENIED,
      Reason.REASON_REALM_LIMIT_EXCEEDED,
      ConflictException,
    ],
    [
      status.UNAVAILABLE,
      Reason.REASON_ORDER_UNREACHABLE,
      ServiceUnavailableException,
    ],
    [
      status.DEADLINE_EXCEEDED,
      Reason.REASON_ORDER_TIMEOUT,
      GatewayTimeoutException,
    ],
    [status.UNAVAILABLE, Reason.REASON_ORDER_FAILED, BadGatewayException],
  ])('answers code %i with reason %i as %p', (code, reason, expected) => {
    const message = 'the member was started without a directory';
    const answer = controlError(refusal(code, message, reason));

    expect(answer).toBeInstanceOf(expected);
    // anchor's own words reach the operator.
    expect((answer as Error).message).toContain(message);
  });

  it('answers a request anchor refused as malformed with 400', () => {
    expect(
      controlError(
        refusal(status.INVALID_ARGUMENT, 'a reason is at most 256 bytes'),
      ),
    ).toBeInstanceOf(BadRequestException);
  });

  it('leaves anything that is not a gRPC error as it is', () => {
    const bug = new TypeError('undefined is not a function');

    expect(controlError(bug)).toBe(bug);
  });
});
