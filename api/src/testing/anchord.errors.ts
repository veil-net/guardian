import { BinaryWriter } from '@bufbuild/protobuf/wire';
import { Metadata, type ServiceError } from '@grpc/grpc-js';

import { Reason, reasonToJSON } from '../anchor/gen/anchor/v1/common';

/**
 * The `google.rpc.ErrorInfo` detail anchord attaches, encoded the way the
 * daemon sends it: `Status.details[0]` is an `Any` holding the `ErrorInfo`,
 * whose reason and domain are fields 1 and 2.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
export function reasonMetadata(reason: Reason): Metadata {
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

/** A refusal as grpc-js hands it over: a code, the daemon's words, and its reason if any. */
export const refusal = (
  code: number,
  details: string,
  reason?: Reason,
): ServiceError =>
  Object.assign(new Error(details), {
    code,
    details,
    metadata: reason === undefined ? new Metadata() : reasonMetadata(reason),
  });
