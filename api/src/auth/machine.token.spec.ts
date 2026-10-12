import { BadRequestException } from '@nestjs/common';

import { parseMachineToken } from './machine.token';

/** The node bearer on the one route an unauthenticated caller can reach. */
describe('parseMachineToken', () => {
  const ID = '6f1c2a5e-0000-4000-8000-000000000001';

  it('splits a node id from its secret at the first dot', () => {
    expect(parseMachineToken(`Bearer ${ID}.s3cr.et`, ID)).toEqual({
      id: ID,
      secret: 's3cr.et',
    });
  });

  it('refuses a token naming another node', () => {
    expect(() =>
      parseMachineToken(`Bearer ${ID}.secret`, ID.replace(/1$/, '2')),
    ).toThrow(/does not name this node/);
  });

  it('refuses as malformed an id that is not a UUID, before it reaches the database', () => {
    expect(() => parseMachineToken('Bearer x.secret', 'x')).toThrow(
      BadRequestException,
    );
  });

  it('refuses a header that is not a bearer', () => {
    expect(() => parseMachineToken(`Basic ${ID}.secret`, ID)).toThrow(
      BadRequestException,
    );
    expect(() => parseMachineToken(undefined, ID)).toThrow(BadRequestException);
  });
});
