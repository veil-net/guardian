import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BinaryWriter } from '@bufbuild/protobuf/wire';
import { Metadata, status, type ServiceError } from '@grpc/grpc-js';

import { Reason, reasonToJSON } from '../anchor/gen/anchor/v1/common';
import { controlError } from './control.errors';

/** anchord's `ErrorInfo` detail, encoded as in anchor.errors.spec.ts. */
function reasonMetadata(reason: Reason): Metadata {
  const info = new BinaryWriter()
    .uint32(10)
    .string(reasonToJSON(reason))
    .uint32(18)
    .string('anchor.v1')
    .finish();
  const any = new BinaryWriter()
    .uint32(10)
    .string('type.googleapis.com/google.rpc.ErrorInfo')
    .uint32(18)
    .bytes(info)
    .finish();
  const metadata = new Metadata();
  metadata.set(
    'grpc-status-details-bin',
    Buffer.from(new BinaryWriter().uint32(26).bytes(any).finish()),
  );

  return metadata;
}

const refusal = (
  code: number,
  details: string,
  reason?: Reason,
): ServiceError =>
  Object.assign(new Error(details), {
    code,
    details,
    metadata: reason === undefined ? new Metadata() : reasonMetadata(reason),
  });

describe('controlError', () => {
  it.each([
    [status.PERMISSION_DENIED, Reason.REASON_BLOCK_REFUSED, ConflictException],
    [status.PERMISSION_DENIED, Reason.REASON_ORDER_REFUSED, ConflictException],
    [status.PERMISSION_DENIED, Reason.REASON_PEER_BLOCKED, ConflictException],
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
