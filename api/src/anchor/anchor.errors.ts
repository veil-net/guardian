import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BinaryReader } from '@bufbuild/protobuf/wire';
import { status, type ServiceError } from '@grpc/grpc-js';

import { Reason, reasonFromJSON } from './gen/anchor/v1/common';

/**
 * Turns the daemon's vocabulary into ours.
 *
 * gRPC codes are how anchord reports; HTTP statuses are how this API does. The
 * translation lives here rather than at each call site because most of these
 * conditions have exactly one right answer, and a second copy of this switch is
 * one route away from disagreeing with the first about what a caller should be
 * told. Traveller's `anchor.errors.ts` is the same mapping. Orders an admin
 * node sends are mapped in `realm-control/control.errors.ts` first, and what it
 * leaves comes here.
 */
export function mapGrpcError(error: ServiceError): HttpException {
  switch (error.code) {
    /**
     * A state a retry reaches again, and the daemon's message names it. Only
     * `REASON_NOT_RUNNING` is temporary by nature: the signer hosts no anchor
     * and never sees it, but an admin node's daemon can, between its starts.
     */
    case status.FAILED_PRECONDITION:
      if (anchorReason(error) === Reason.REASON_NOT_RUNNING) {
        return new ServiceUnavailableException('The anchor is not running');
      }
      return ourFault(error) ?? new ConflictException(error.details);

    /**
     * What the channel reports when the socket has gone. Worth retrying. The
     * channel's own words (`No connection established … connect ENOENT
     * /run/anchor/control.sock`) carry no reason and name a local path, so they
     * are answered in ours and logged.
     */
    case status.UNAVAILABLE:
      return new ServiceUnavailableException(
        daemonSaid(error, 'The anchor is not reachable'),
      );

    case status.NOT_FOUND:
      return new NotFoundException(error.details);

    case status.INVALID_ARGUMENT:
      return ourFault(error) ?? new BadRequestException(error.details);

    /**
     * A rule refused, not this caller: a path outside `-credentials-dir`, for
     * one. Deliberately not `Unauthorized`, which would send an operator to sign
     * in again for a refusal that has nothing to do with them.
     */
    case status.PERMISSION_DENIED:
      return new ForbiddenException(error.details);

    /**
     * Bare, the daemon was started with `-allow-credentials=false`: the service
     * is left unregistered rather than stubbed, and the contract asks callers to
     * read that as policy. With a reason, the binary does not match the
     * contract this API was generated from.
     */
    case status.UNIMPLEMENTED:
      return anchorReason(error) === Reason.REASON_UNSPECIFIED
        ? new NotImplementedException(
            'This daemon does not serve the Credentials service',
          )
        : new InternalServerErrorException(error.details);

    /**
     * Our token, not the caller's. A 401 here would tell an API consumer to
     * sign in again, which is both untrue and useless — the credential that
     * was refused is one they have never seen.
     */
    case status.UNAUTHENTICATED:
      return new InternalServerErrorException('The anchord token was refused');

    case status.DEADLINE_EXCEEDED:
      return new GatewayTimeoutException('The anchor did not answer in time');

    /** grpc-js's own among them (`CANCELLED`, `RESOURCE_EXHAUSTED`, `INTERNAL`), whose words are not the daemon's. */
    default:
      return new InternalServerErrorException(
        daemonSaid(error, 'The anchor failed the call'),
      );
  }
}

/**
 * A refusal of something only this deployment could have got wrong, as a 500
 * so it is logged rather than read as the caller's mistake.
 *
 * Every root and chain guardian signs with is its own, so a pinned daemon
 * refusing one (`REASON_REALM_ROOT_PINNED`) means the conflux release this API
 * runs is pinned to another genesis than the credential descends from. And
 * every taint set guardian issues under is one it chose, so
 * `REASON_CRED_TAINTS` is a bug here.
 *
 * The refusal is kept as the cause, so a caller that has to tell a pin from
 * anything else can (`isPinnedRefusal`).
 */
function ourFault(error: ServiceError): HttpException | null {
  switch (anchorReason(error)) {
    case Reason.REASON_REALM_ROOT_PINNED:
      return new InternalServerErrorException(
        `${error.details}. The anchord this API runs is pinned to a different ` +
          'genesis than the realm credential descends from: deploy from the ' +
          "branch whose conflux channel is pinned to it (the credential's " +
          'release pin), or give setup.sh --conflux one that is.',
        { cause: error },
      );
    case Reason.REASON_CRED_TAINTS:
      return new InternalServerErrorException(error.details);
    default:
      return null;
  }
}

const logger = new Logger('AnchorErrors');

/**
 * The daemon's own words when the daemon said them, else `ours`, with theirs in
 * the log. A refusal anchord sends carries a `Reason`; one grpc-js makes up (a
 * socket that has gone, a stream cut short) carries none and can name local
 * paths, which a response body must not.
 */
function daemonSaid(error: ServiceError, ours: string): string {
  if (anchorReason(error) !== Reason.REASON_UNSPECIFIED) return error.details;
  logger.warn(`anchord call failed (${status[error.code]}): ${error.details}`);

  return ours;
}

/**
 * Whether an error, as `AnchorClient` throws it, is the daemon refusing a root or
 * chain because it is pinned to another genesis: the one refusal no request can fix.
 */
export function isPinnedRefusal(error: unknown): error is HttpException & {
  cause: ServiceError;
} {
  return (
    error instanceof HttpException &&
    isServiceError(error.cause) &&
    anchorReason(error.cause) === Reason.REASON_REALM_ROOT_PINNED
  );
}

/** Whether an error is a gRPC one, so a caller can tell it from a bug. */
export function isServiceError(error: unknown): error is ServiceError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as ServiceError).code === 'number'
  );
}

const ERROR_INFO = 'type.googleapis.com/google.rpc.ErrorInfo';

/**
 * The anchor `Reason` a refusal carries, or `REASON_UNSPECIFIED` when it
 * carries none.
 *
 * It travels as a `google.rpc.ErrorInfo` detail in `grpc-status-details-bin`,
 * under the domain `anchor.v1`. Decoded field by field rather than through the
 * googleapis protos: `google.rpc.Status` keeps its details in field 3 as `Any`
 * (type URL 1, value 2), and `ErrorInfo` puts the reason and domain in fields 1
 * and 2, which is all of either this needs.
 */
export function anchorReason(error: ServiceError): Reason {
  for (const details of error.metadata?.get('grpc-status-details-bin') ?? []) {
    const status = new BinaryReader(details as Buffer);
    while (status.pos < status.len) {
      const [field, wireType] = status.tag();
      if (field !== 3) {
        status.skip(wireType);
        continue;
      }

      const any = new BinaryReader(status.bytes());
      let typeUrl = '';
      let value: Uint8Array = new Uint8Array();
      while (any.pos < any.len) {
        const [anyField, anyWireType] = any.tag();
        if (anyField === 1) typeUrl = any.string();
        else if (anyField === 2) value = any.bytes();
        else any.skip(anyWireType);
      }
      if (typeUrl !== ERROR_INFO) continue;

      const info = new BinaryReader(value);
      let reason = '';
      let domain = '';
      while (info.pos < info.len) {
        const [infoField, infoWireType] = info.tag();
        if (infoField === 1) reason = info.string();
        else if (infoField === 2) domain = info.string();
        else info.skip(infoWireType);
      }
      if (domain === 'anchor.v1') return reasonFromJSON(reason);
    }
  }

  return Reason.REASON_UNSPECIFIED;
}
