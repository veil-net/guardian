import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BinaryWriter } from '@bufbuild/protobuf/wire';
import { Metadata, status, type ServiceError } from '@grpc/grpc-js';

import { anchorReason, mapGrpcError } from './anchor.errors';
import { Reason, reasonToJSON } from './gen/anchor/v1/common';

/**
 * The `google.rpc.ErrorInfo` detail anchord attaches, encoded the way the
 * daemon sends it: `Status.details[0]` is an `Any` holding the `ErrorInfo`,
 * whose reason and domain are fields 1 and 2.
 */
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
  metadata = new Metadata(),
): ServiceError =>
  Object.assign(new Error(details), { code, details, metadata });

describe('anchorReason', () => {
  it('reads the reason anchord attaches as an ErrorInfo detail', () => {
    expect(
      anchorReason(
        refusal(
          status.INVALID_ARGUMENT,
          'realm root is not the pinned genesis',
          reasonMetadata(Reason.REASON_REALM_ROOT_PINNED),
        ),
      ),
    ).toBe(Reason.REASON_REALM_ROOT_PINNED);
  });

  it('is unspecified for a refusal that carries none', () => {
    expect(anchorReason(refusal(status.INVALID_ARGUMENT, 'bad id'))).toBe(
      Reason.REASON_UNSPECIFIED,
    );
  });
});

describe('mapGrpcError', () => {
  it('reads a pinned refusal as a deployment fault, and names the fix', () => {
    // Every root and chain guardian signs with is its own, so a pinned daemon
    // refusing one means bin/ was built for another genesis.
    const pinned = mapGrpcError(
      refusal(
        status.INVALID_ARGUMENT,
        'realm root is not the pinned genesis',
        reasonMetadata(Reason.REASON_REALM_ROOT_PINNED),
      ),
    );
    expect(pinned).toBeInstanceOf(InternalServerErrorException);
    expect(pinned.message).toMatch(/release pin/);

    expect(
      mapGrpcError(refusal(status.INVALID_ARGUMENT, 'member: bad id')),
    ).toBeInstanceOf(BadRequestException);
  });

  it('reads FAILED_PRECONDITION as unavailable only when no anchor is running', () => {
    expect(
      mapGrpcError(
        refusal(
          status.FAILED_PRECONDITION,
          'no anchor is running',
          reasonMetadata(Reason.REASON_NOT_RUNNING),
        ),
      ),
    ).toBeInstanceOf(ServiceUnavailableException);

    expect(
      mapGrpcError(refusal(status.FAILED_PRECONDITION, 'would narrow')),
    ).toBeInstanceOf(ConflictException);
  });

  it('reads a bare UNIMPLEMENTED as the Credentials service turned off', () => {
    expect(mapGrpcError(refusal(status.UNIMPLEMENTED, ''))).toBeInstanceOf(
      NotImplementedException,
    );
  });
});
