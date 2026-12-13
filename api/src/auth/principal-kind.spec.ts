import { ForbiddenException } from '@nestjs/common';

import { personOnly, serviceAccountOf, serviceOnly } from './principal-kind';
import type { GuardianPrincipal } from './roles';

const person = { kind: 'human', subject: 'p' } as unknown as GuardianPrincipal;
const service = {
  kind: 'service',
  subject: 's',
  serviceAccountId: 'sa-1',
} as unknown as GuardianPrincipal;

describe('principal kind', () => {
  it('lets a service account through where only one may write, and says why to a person', () => {
    expect(() => serviceOnly(service, 'why')).not.toThrow();
    expect(() => serviceOnly(person, 'why')).toThrow(
      new ForbiddenException('why'),
    );
    expect(serviceAccountOf(service, 'why')).toBe('sa-1');
    expect(() => serviceAccountOf(person, 'why')).toThrow(ForbiddenException);
  });

  it('lets a person through where only a person may decide, and says why to a service account', () => {
    expect(() => personOnly(person, 'why')).not.toThrow();
    expect(() => personOnly(service, 'why')).toThrow(
      new ForbiddenException('why'),
    );
  });
});
