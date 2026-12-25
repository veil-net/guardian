import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { status } from '@grpc/grpc-js';

import { refusal } from '../testing/anchord.errors';
import {
  anchorReason,
  isExpiredDelegationError,
  isPinnedRefusal,
  mapGrpcError,
} from './anchor.errors';
import { Reason } from './gen/anchor/v1/common';

describe('anchorReason', () => {
  it('reads the reason anchord attaches as an ErrorInfo detail', () => {
    expect(
      anchorReason(
        refusal(
          status.INVALID_ARGUMENT,
          'realm root is not the pinned genesis',
          Reason.REASON_REALM_ROOT_PINNED,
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
  /** What each 500 wrote to the log, which Nest's exception filter does not. */
  let errors: string[];

  beforeEach(() => {
    errors = [];
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((message: unknown) => {
        errors.push(String(message));
      });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('logs every 500 it answers with, which nothing after it would', () => {
    // Nest's exception filter logs only what is not an HttpException, so a 500
    // chosen here reaches the caller and nobody else unless it is logged here.
    const answered = [
      mapGrpcError(refusal(status.UNAUTHENTICATED, 'bad token')),
      mapGrpcError(
        refusal(
          status.INVALID_ARGUMENT,
          'realm root is not the pinned genesis',
          Reason.REASON_REALM_ROOT_PINNED,
        ),
      ),
      mapGrpcError(
        refusal(
          status.FAILED_PRECONDITION,
          'the realm credential does not grant this anchor’s taints',
          Reason.REASON_CRED_TAINTS,
        ),
      ),
      mapGrpcError(
        refusal(
          status.UNIMPLEMENTED,
          'no such method',
          Reason.REASON_CRED_REFUSED,
        ),
      ),
      mapGrpcError(refusal(status.CANCELLED, 'Call cancelled')),
    ];

    for (const error of answered) {
      expect(error).toBeInstanceOf(InternalServerErrorException);
    }
    expect(errors).toEqual([
      'anchord call failed (UNAUTHENTICATED): bad token',
      'anchord call failed (INVALID_ARGUMENT): realm root is not the pinned genesis',
      'anchord call failed (FAILED_PRECONDITION): the realm credential does not grant this anchor’s taints',
      'anchord call failed (UNIMPLEMENTED): no such method',
      'anchord call failed (CANCELLED): Call cancelled',
    ]);
  });

  it('logs nothing as an error for an answer a caller can act on', () => {
    mapGrpcError(refusal(status.INVALID_ARGUMENT, 'member: bad id'));
    mapGrpcError(refusal(status.NOT_FOUND, 'unknown peer'));
    mapGrpcError(refusal(status.FAILED_PRECONDITION, 'would narrow'));
    mapGrpcError(refusal(status.UNIMPLEMENTED, ''));

    expect(errors).toEqual([]);
  });

  it('logs nothing for the refusal a caller asked for, and anything else as ever', () => {
    // ConfluxPin asks a pinned daemon to refuse a stranger's root at every boot
    // and trial: that refusal is the answer, mapped as ever.
    const pinned = mapGrpcError(
      refusal(
        status.INVALID_ARGUMENT,
        'realm root is not the pinned genesis',
        Reason.REASON_REALM_ROOT_PINNED,
      ),
      Reason.REASON_REALM_ROOT_PINNED,
    );
    expect(pinned).toBeInstanceOf(InternalServerErrorException);
    expect(isPinnedRefusal(pinned)).toBe(true);
    expect(errors).toEqual([]);

    // The same call failing any other way is a fault, logged.
    mapGrpcError(
      refusal(status.UNAUTHENTICATED, 'bad token'),
      Reason.REASON_REALM_ROOT_PINNED,
    );
    mapGrpcError(
      refusal(
        status.FAILED_PRECONDITION,
        'the realm credential does not grant this anchor’s taints',
        Reason.REASON_CRED_TAINTS,
      ),
      Reason.REASON_REALM_ROOT_PINNED,
    );
    expect(errors).toEqual([
      'anchord call failed (UNAUTHENTICATED): bad token',
      'anchord call failed (FAILED_PRECONDITION): the realm credential does not grant this anchor’s taints',
    ]);
  });

  it('reads a pinned refusal as a deployment fault, and names the fix', () => {
    // Every root and chain guardian signs with is its own, so a pinned daemon
    // refusing one means the conflux it runs is pinned to another genesis.
    const pinned = mapGrpcError(
      refusal(
        status.INVALID_ARGUMENT,
        'realm root is not the pinned genesis',
        Reason.REASON_REALM_ROOT_PINNED,
      ),
    );
    expect(pinned).toBeInstanceOf(InternalServerErrorException);
    expect(pinned.message).toMatch(/conflux channel/);
    expect(isPinnedRefusal(pinned)).toBe(true);
    expect(
      isPinnedRefusal(
        mapGrpcError(refusal(status.INVALID_ARGUMENT, 'member: bad id')),
      ),
    ).toBe(false);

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
          Reason.REASON_NOT_RUNNING,
        ),
      ),
    ).toBeInstanceOf(ServiceUnavailableException);

    expect(
      mapGrpcError(refusal(status.FAILED_PRECONDITION, 'would narrow')),
    ).toBeInstanceOf(ConflictException);
  });

  it('answers in its own words what the channel says, never the channel’s', () => {
    // grpc-js's own, with no reason: it names the socket's path.
    const gone = mapGrpcError(
      refusal(
        status.UNAVAILABLE,
        'No connection established. Last error: connect ENOENT /run/anchor/control.sock',
      ),
    );
    expect(gone).toBeInstanceOf(ServiceUnavailableException);
    expect(gone.message).toBe('The anchor is not reachable');

    const cut = mapGrpcError(refusal(status.CANCELLED, 'Call cancelled'));
    expect(cut).toBeInstanceOf(InternalServerErrorException);
    expect(cut.message).toBe('The anchor call failed');

    // The daemon's own, with its reason: what it said is the answer.
    expect(
      mapGrpcError(
        refusal(
          status.UNAVAILABLE,
          'no connection to peer',
          Reason.REASON_NO_CONNECTION,
        ),
      ).message,
    ).toBe('no connection to peer');
  });

  it('reads a bare UNIMPLEMENTED as the Credentials service turned off', () => {
    expect(mapGrpcError(refusal(status.UNIMPLEMENTED, ''))).toBeInstanceOf(
      NotImplementedException,
    );
  });

  it('reads an UNIMPLEMENTED with a reason as a daemon built from another contract', () => {
    expect(
      mapGrpcError(
        refusal(
          status.UNIMPLEMENTED,
          'no such method',
          Reason.REASON_CRED_REFUSED,
        ),
      ),
    ).toBeInstanceOf(InternalServerErrorException);
  });

  it('reads a credential that does not grant our own taints as our fault', () => {
    // Every credential this API's daemons run under is one it issued, under
    // taints it chose, so either code means a bug here rather than a caller's
    // mistake.
    for (const code of [status.INVALID_ARGUMENT, status.FAILED_PRECONDITION]) {
      expect(
        mapGrpcError(
          refusal(
            code,
            'anchor: the realm credential does not grant this anchor’s taints',
            Reason.REASON_CRED_TAINTS,
          ),
        ),
      ).toBeInstanceOf(InternalServerErrorException);
    }
  });

  it('decodes REASON_POLICY_REFUSED and REASON_REALM_LIMIT_EXCEEDED as 403 without logging 500s', () => {
    for (const [reason, message] of [
      [Reason.REASON_POLICY_REFUSED, 'missing policy capability'],
      [Reason.REASON_REALM_LIMIT_EXCEEDED, 'realm node limit exceeded'],
    ] as const) {
      const error = refusal(status.PERMISSION_DENIED, message, reason);
      expect(anchorReason(error)).toBe(reason);
      const mapped = mapGrpcError(error);
      expect(mapped).toBeInstanceOf(ForbiddenException);
      expect(mapped.message).toBe(message);
    }
    expect(errors).toEqual([]);
  });

  it('matches expired-delegation refusals mapped from INVALID_ARGUMENT without a cause', () => {
    const mapped = mapGrpcError(
      refusal(
        status.INVALID_ARGUMENT,
        'issuing: credential expired: parent link 0 expired 5 seconds ago',
        Reason.REASON_CRED_REFUSED,
      ),
    );
    expect(mapped).toBeInstanceOf(BadRequestException);
    expect(mapped.cause).toBeUndefined();
    expect(isExpiredDelegationError(mapped)).toBe(true);
    expect(errors).toEqual([]);
  });
});
