import {
  BadRequestException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { status, type ServiceError } from '@grpc/grpc-js';

/**
 * Turns the daemon's vocabulary into ours.
 *
 * gRPC codes are how anchord reports; HTTP statuses are how this API does. The
 * translation lives here rather than at each call site because most of these
 * conditions have exactly one right answer, and a second copy of this switch is
 * one route away from disagreeing with the first about what a caller should be
 * told.
 */
export function mapGrpcError(error: ServiceError): HttpException {
  switch (error.code) {
    /**
     * No anchor is running. Every Node and Messaging method answers this way,
     * and it is temporary by nature — the supervisor is already starting one.
     */
    case status.FAILED_PRECONDITION:
      return new ServiceUnavailableException('The anchor is not running');

    /**
     * A network condition, and the daemon chooses it deliberately over
     * `INTERNAL` for `Messaging.Send` so a caller knows it is worth retrying.
     * Also what the channel reports when the socket has gone.
     */
    case status.UNAVAILABLE:
      return new ServiceUnavailableException(error.details);

    /**
     * `RouteTo` with no route. An answer, not a fault: a realm that has not
     * converged yet has no path to somewhere it will reach in a moment.
     */
    case status.NOT_FOUND:
      return new NotFoundException(error.details);

    case status.INVALID_ARGUMENT:
      return new BadRequestException(error.details);

    /**
     * A **peer** refused, not this caller. `CollectTelemetry` answers this way when
     * the realm rule holds: an anchor reports to the realm directly above it and to
     * nobody else, so a request that runs uphill or sideways is declined by design.
     *
     * Deliberately not `Unauthorized`: nothing about the caller's own credentials are
     * in question, and telling them to sign in again would send them somewhere
     * useless. Anchor goes to real trouble to keep a refusal distinguishable from a
     * broken anchor — a dedicated error, and a `%v`->`%w` fix so the code survives
     * the trip — and flattening it into a 500 here would throw all of that away.
     */
    case status.PERMISSION_DENIED:
      return new ForbiddenException(error.details);

    /**
     * The daemon was started with `-allow-credentials=false`. The service is
     * left unregistered rather than stubbed, and the contract asks callers to
     * read that as policy rather than as a missing feature — so this is a
     * deployment decision surfacing, not a bug to retry.
     */
    case status.UNIMPLEMENTED:
      return new NotImplementedException(
        'This daemon does not serve the Credentials service',
      );

    /**
     * Our token, not the caller's. A 401 here would tell an API consumer to
     * sign in again, which is both untrue and useless — the credential that
     * was refused is one they have never seen.
     */
    case status.UNAUTHENTICATED:
      return new InternalServerErrorException('The anchord token was refused');

    case status.DEADLINE_EXCEEDED:
      return new GatewayTimeoutException('The anchor did not answer in time');

    default:
      return new InternalServerErrorException(error.details);
  }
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
