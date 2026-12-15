import { ForbiddenException, NotFoundException } from '@nestjs/common';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import { PkiController } from './pki.controller';
import type { EndpointsService } from './pki.endpoints';
import type { PkiService } from './pki.service';

const MANAGER: GuardianPrincipal = {
  subject: 'm-sub',
  username: 'm',
  roles: [GuardianRole.Manager],
};
const ADMIN: GuardianPrincipal = {
  subject: 'root-sub',
  username: 'root',
  roles: [GuardianRole.Admin],
};
const ACTOR: Actor = { subject: 'm-sub', username: 'm', sourceAddr: null };
const MINE = '0b6c1a5e-0000-4000-8000-0000000000aa';
const THEIRS = '0b6c1a5e-0000-4000-8000-0000000000bb';
const MY_CERT = '01:AA';
const THEIR_CERT = '01:BB';
/** One the manager issued from an authority an admin made. */
const MINE_FROM_THEIRS = '01:CC';

/**
 * A manager's certificates: the authorities, certificates and TLS endpoints
 * they made, and nothing of anyone else's (Q4); an admin's and an auditor's
 * are everyone's.
 */
describe('PkiController, for a manager', () => {
  function controller() {
    const owners: Record<string, string> = {
      [MINE]: 'm-sub',
      [THEIRS]: 'root-sub',
      [MY_CERT]: 'm-sub',
      [THEIR_CERT]: 'root-sub',
      [MINE_FROM_THEIRS]: 'm-sub',
    };
    const authorityOf: Record<string, string> = {
      [MY_CERT]: MINE,
      [THEIR_CERT]: THEIRS,
      [MINE_FROM_THEIRS]: THEIRS,
    };
    const pki = {
      toolkit: jest.fn(() => Promise.resolve({})),
      authorities: jest.fn(() => Promise.resolve([])),
      authority: jest.fn(() => Promise.resolve({})),
      updateAuthority: jest.fn(() => Promise.resolve({})),
      publishCrl: jest.fn(() => Promise.resolve({})),
      certificates: jest.fn(() => Promise.resolve([])),
      certificate: jest.fn(() => Promise.resolve({})),
      issue: jest.fn(() => Promise.resolve({})),
      renew: jest.fn(() => Promise.resolve({})),
      revoke: jest.fn(() => Promise.resolve({})),
      download: jest.fn(() =>
        Promise.resolve({ body: '', type: 'text/plain', name: 'x' }),
      ),
      events: jest.fn(() => Promise.resolve({ items: [], next: null })),
      authorityMaker: jest.fn((id: string) =>
        Promise.resolve(owners[id] ?? null),
      ),
      certificateIssuer: jest.fn((serial: string) =>
        Promise.resolve(owners[serial] ?? null),
      ),
      certificateAuthorityMaker: jest.fn((serial: string) =>
        Promise.resolve(owners[authorityOf[serial]] ?? null),
      ),
    };
    const endpoints = {
      list: jest.fn(() => Promise.resolve([])),
      probeAll: jest.fn(() => Promise.resolve([])),
      probe: jest.fn(() => Promise.resolve({})),
      unwatch: jest.fn(() => Promise.resolve()),
      addedBy: jest.fn((id: string) => Promise.resolve(owners[id] ?? null)),
    };
    const realmAccess = {
      isServiceAccount: () => false,
      isAdmin: (u: GuardianPrincipal) => u.roles.includes(GuardianRole.Admin),
      isAuditorOnly: () => false,
      readsEveryone: (u: GuardianPrincipal) =>
        u.roles.includes(GuardianRole.Admin) ||
        u.roles.includes(GuardianRole.Auditor),
      assertAllRealms: jest.fn(() => Promise.resolve()),
    };
    return {
      pki,
      endpoints,
      c: new PkiController(
        pki as unknown as PkiService,
        endpoints as unknown as EndpointsService,
        realmAccess as unknown as RealmAccessService,
      ),
    };
  }

  it('lists only what they made, wherever they operate; an admin everything', async () => {
    const { c, pki, endpoints } = controller();
    await c.authorities(MANAGER);
    await c.certificates(MANAGER);
    await c.endpointList(MANAGER);
    await c.probeAll(MANAGER);
    expect(pki.authorities).toHaveBeenCalledWith('m-sub');
    expect(pki.certificates).toHaveBeenCalledWith('m-sub', 'm-sub');
    expect(endpoints.list).toHaveBeenCalledWith('m-sub');
    expect(endpoints.probeAll).toHaveBeenCalledWith('m-sub');
    await c.authorities(ADMIN);
    expect(pki.authorities).toHaveBeenLastCalledWith(null);
  });

  it('answers another person’s authority, certificate or endpoint as not found, and acts on none', async () => {
    const { c, pki, endpoints } = controller();
    await expect(c.authority(THEIRS, MANAGER)).rejects.toThrow(
      new NotFoundException('Certificate authority not found.'),
    );
    await expect(c.updateAuthority(THEIRS, {}, MANAGER, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    await expect(c.publishCrl(THEIRS, MANAGER, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      c.issue({ authorityId: THEIRS } as never, MANAGER, ACTOR),
    ).rejects.toThrow(NotFoundException);
    await expect(c.certificate(THEIR_CERT, MANAGER)).rejects.toThrow(
      new NotFoundException('No certificate has that serial number.'),
    );
    await expect(c.renew(THEIR_CERT, {}, MANAGER, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      c.revoke(THEIR_CERT, { reason: 'superseded' } as never, MANAGER, ACTOR),
    ).rejects.toThrow(NotFoundException);
    await expect(c.download(THEIR_CERT, 'pem', MANAGER)).rejects.toThrow(
      NotFoundException,
    );
    await expect(c.probe(THEIRS, MANAGER)).rejects.toThrow(
      new NotFoundException('Endpoint not found.'),
    );
    await expect(c.unwatch(THEIRS, MANAGER, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    for (const fn of [
      pki.authority,
      pki.updateAuthority,
      pki.publishCrl,
      pki.issue,
      pki.certificate,
      pki.renew,
      pki.revoke,
      pki.download,
      endpoints.probe,
      endpoints.unwatch,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('reads the certificate record of what they made and did only', async () => {
    const { c, pki } = controller();
    await c.events({}, MANAGER);
    expect(pki.events).toHaveBeenCalledWith(expect.anything(), 'm-sub');
  });

  it('acts on what they made: issues from their authority, revokes their certificate', async () => {
    const { c, pki } = controller();
    await c.issue({ authorityId: MINE } as never, MANAGER, ACTOR);
    await c.revoke(MY_CERT, { reason: 'superseded' } as never, MANAGER, ACTOR);
    await c.updateAuthority(MINE, {}, MANAGER, ACTOR);
    expect(pki.issue).toHaveBeenCalledTimes(1);
    expect(pki.revoke).toHaveBeenCalledTimes(1);
    expect(pki.updateAuthority).toHaveBeenCalledTimes(1);
  });

  it('reads everyone’s as a manager who is an auditor too, and still acts on only their own (S15)', async () => {
    const { c, pki } = controller();
    const both: GuardianPrincipal = {
      ...MANAGER,
      roles: [GuardianRole.Manager, GuardianRole.Auditor],
    };
    await c.authorities(both);
    expect(pki.authorities).toHaveBeenLastCalledWith(null);
    // What they may change is still only their own (B-1).
    await c.certificates(both);
    expect(pki.certificates).toHaveBeenLastCalledWith(null, 'm-sub');
    await c.certificate(THEIR_CERT, both);
    expect(pki.certificate).toHaveBeenLastCalledWith(THEIR_CERT, null, 'm-sub');
    await expect(
      c.revoke(THEIR_CERT, { reason: 'superseded' } as never, both, ACTOR),
    ).rejects.toThrow(NotFoundException);
    await expect(c.updateAuthority(THEIRS, {}, both, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    expect(pki.revoke).not.toHaveBeenCalled();
    expect(pki.updateAuthority).not.toHaveBeenCalled();
  });

  it('renews or revokes only a certificate of an authority they made (S13)', async () => {
    const { c, pki } = controller();
    await expect(
      c.revoke(
        MINE_FROM_THEIRS,
        { reason: 'superseded' } as never,
        MANAGER,
        ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(c.renew(MINE_FROM_THEIRS, {}, MANAGER, ACTOR)).rejects.toThrow(
      ForbiddenException,
    );
    expect(pki.revoke).not.toHaveBeenCalled();
    expect(pki.renew).not.toHaveBeenCalled();
    // An admin may.
    await c.revoke(
      MINE_FROM_THEIRS,
      { reason: 'superseded' } as never,
      ADMIN,
      ACTOR,
    );
    expect(pki.revoke).toHaveBeenCalledTimes(1);
  });

  it('asks for a certificate, an issue and a revocation as theirs alone, so nobody else’s endpoint shows (S13)', async () => {
    const { c, pki } = controller();
    await c.certificate(MY_CERT, MANAGER);
    expect(pki.certificate).toHaveBeenLastCalledWith(MY_CERT, 'm-sub', 'm-sub');
    await c.issue({ authorityId: MINE } as never, MANAGER, ACTOR);
    expect(pki.issue).toHaveBeenLastCalledWith(
      { authorityId: MINE },
      ACTOR,
      'm-sub',
    );
    await c.revoke(MY_CERT, { reason: 'superseded' } as never, MANAGER, ACTOR);
    expect(pki.revoke).toHaveBeenLastCalledWith(
      MY_CERT,
      'superseded',
      ACTOR,
      'm-sub',
    );
    await c.certificate(MY_CERT, ADMIN);
    expect(pki.certificate).toHaveBeenLastCalledWith(MY_CERT, null, null);
  });
});
