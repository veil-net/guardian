import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { status } from '@grpc/grpc-js';

import { refusal } from '../testing/anchord.errors';
import { anchorReason, isPinnedRefusal, mapGrpcError } from './anchor.errors';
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
});
