import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  type INestApplication,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { IS_PUBLIC_KEY, REQUIRED_ROLES_KEY } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { requestPipe } from '../common/dto';
import type { Database } from '../database/database.module';
import {
  controlEvents,
  nodeManifestLinks,
  nodes as nodesTable,
} from '../database/schema';
import { ConfluxNodeController } from './conflux-node.controller';
import { MANIFEST_LINK_MINUTES, ManifestLinks } from './conflux-node.links';
import { ConfluxNodeMachineController } from './conflux-node.machine.controller';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * A phone's manifest by a link (contract §10): issued to a manager once,
 * redeemed by the phone once, and nothing of its bearer kept.
 */
describe('a phone’s manifest link', () => {
  const REALM = 'realm-1';
  const PHONE = {
    id: '6f1c2a5e-0000-4000-8000-0000000000aa',
    realmId: REALM,
    name: 'phone-ana',
    anchorId: 'anchorphone',
    kind: 'phone',
    status: 'active',
  };
  const ACTOR = { subject: 'sub-mgr', username: 'mo', sourceAddr: '10.0.0.9' };
  const MANIFEST = Buffer.from('{"kind":"anchor"}').toString('base64');

  interface Link {
    id: string;
    nodeId: string;
    tokenHash: string;
    createdAt: Date;
    expiresAt: Date;
    usedAt: Date | null;
    usedFrom: string | null;
  }

  /**
   * The service over a table of links kept in memory, which reads a
   * statement's conditions as Postgres would for the ones that matter: the
   * node and the link (or its bearer's hash) by the statement's parameters,
   * and "pending" by the moment the statement itself compares `expires_at`
   * with, never by this fake's own clock. Every statement's SQL is kept, to
   * be read, and every row lock asked for.
   */
  const setup = (node: Record<string, unknown> | null = PHONE) => {
    const links: Link[] = [];
    const events: Record<string, unknown>[] = [];
    const statements: string[] = [];
    const locks: string[] = [];
    const dialect = new PgDialect();
    const read = (condition: SQL | undefined) => {
      const query = dialect.sqlToQuery(condition!);
      statements.push(query.sql);
      return query.params.map(String);
    };
    // A statement that names no moment asked for no pending link.
    const pending = (link: Link, params: string[]) => {
      const moment = params.find((p) => /^\d{4}-\d\d-\d\dT/.test(p));
      return (
        moment === undefined ||
        (link.usedAt === null && link.expiresAt > new Date(moment))
      );
    };
    const named = (link: Link, params: string[]) =>
      params.includes(link.nodeId) &&
      (params.includes(link.id) || params.includes(link.tokenHash));

    const select = (columns: Record<string, unknown>) => ({
      from: (table: unknown) =>
        table === nodesTable
          ? {
              // Issuing reads the node through its realm, and holds its row.
              where: (condition: SQL) => {
                const params = read(condition);
                const found =
                  node && params.includes(REALM) && params.includes(PHONE.id)
                    ? [node]
                    : [];
                return {
                  for: (strength: string) => {
                    locks.push(strength);
                    return { limit: () => Promise.resolve(found) };
                  },
                };
              },
            }
          : {
              innerJoin: () => ({
                where: (condition: SQL) => {
                  const params = read(condition);
                  // Its status reads the whole link, whatever became of it,
                  // through the node's realm; a redemption, which knows no
                  // realm, reads a pending link alone, and learns the realm.
                  const found =
                    'link' in columns
                      ? links
                          .filter(
                            (l) => named(l, params) && params.includes(REALM),
                          )
                          .map((link) => ({ link, node: node?.status }))
                      : links
                          .filter((l) => named(l, params) && pending(l, params))
                          .map((l) => ({ id: l.id, realmId: REALM }));
                  return { limit: () => Promise.resolve(found) };
                },
              }),
            },
    });
    const update = () => ({
      set: (values: Partial<Link>) => ({
        where: (condition: SQL) => {
          const params = read(condition);
          // Redeeming spends the link the statement names; issuing, which
          // names none, ends every pending link of the node it names.
          const one = links.some((l) => params.includes(l.id));
          const affected = links.filter(
            (l) =>
              pending(l, params) &&
              (one ? params.includes(l.id) : params.includes(l.nodeId)),
          );
          for (const link of affected) Object.assign(link, values);
          return Object.assign(Promise.resolve(), {
            returning: () =>
              Promise.resolve(affected.map((l) => ({ id: l.id }))),
          });
        },
      }),
    });
    const insert = (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (table === controlEvents) {
          events.push(row);
          return Promise.resolve();
        }
        expect(table).toBe(nodeManifestLinks);
        const link = {
          id: `00000000-0000-4000-8000-${String(links.length + 1).padStart(12, '0')}`,
          createdAt: new Date(),
          usedAt: null,
          usedFrom: null,
          ...row,
        } as Link;
        links.push(link);
        return { returning: () => Promise.resolve([link]) };
      },
    });
    const tx = { select, update, insert };
    const db = {
      ...tx,
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    };

    const nodes = { manifest: jest.fn(() => Promise.resolve(MANIFEST)) };
    const service = new ManifestLinks(
      db as unknown as Database,
      nodes as unknown as ConfluxNodeService,
      {
        getOrThrow: () => 'https://guardian.example.gov',
      } as unknown as ConfigService,
    );

    return { service, links, events, statements, locks, nodes };
  };

  /** The bearer a link's fragment carries: `<nodeId>.<token>`. */
  const bearerOf = (url: string) => url.slice(url.indexOf('#') + 1);
  const tokenOf = (url: string) => bearerOf(url).split('.')[1];

  describe('issued', () => {
    it('answers the link once, and keeps of its bearer only a hash', async () => {
      const { service, links, events } = setup();
      const before = Date.now();

      const issued = await service.issue(REALM, PHONE.id, ACTOR);

      // The guardian's own address, the node's, and the bearer as the
      // fragment, which no browser sends: 32 bytes, base64url.
      expect(issued.url).toMatch(
        new RegExp(
          `^https://guardian\\.example\\.gov/nodes/${PHONE.id}/manifest#${PHONE.id}\\.[A-Za-z0-9_-]{43}$`,
        ),
      );
      expect(issued).toMatchObject({
        state: 'pending',
        usedAt: null,
        usedFrom: null,
      });
      const ttl = Date.parse(issued.expiresAt) - before;
      expect(ttl).toBeGreaterThan((MANIFEST_LINK_MINUTES - 1) * 60_000);
      expect(ttl).toBeLessThanOrEqual(MANIFEST_LINK_MINUTES * 60_000 + 1_000);

      const token = tokenOf(issued.url);
      expect(links).toHaveLength(1);
      expect(links[0].tokenHash).toBe(
        createHash('sha256').update(token).digest('base64url'),
      );
      expect(JSON.stringify([links, events])).not.toContain(token);
      // On the record: who made a way in, to which node, until when.
      expect(events).toEqual([
        {
          actorSubject: 'sub-mgr',
          actorUsername: 'mo',
          realmId: REALM,
          nodeId: PHONE.id,
          action: 'manifest-link-issued',
          outcome: 'done',
          details: { link: issued.id, expiresAt: issued.expiresAt },
          message: null,
          sourceAddr: '10.0.0.9',
        },
      ]);
    });

    it('holds the node’s row while the link is made, so two asked for at once are made in turn', async () => {
      const { service, locks } = setup();

      await service.issue(REALM, PHONE.id, ACTOR);

      // Without it each of two transactions ends the pending links it can
      // see, which is not the other's, and both stay good for ten minutes.
      expect(locks).toEqual(['update']);
    });

    it('ends the node’s pending link when another is issued', async () => {
      const { service } = setup();

      const first = await service.issue(REALM, PHONE.id, ACTOR);
      const second = await service.issue(REALM, PHONE.id, ACTOR);

      await expect(
        service.redeem(PHONE.id, tokenOf(first.url), null),
      ).rejects.toThrow(ForbiddenException);
      expect((await service.status(REALM, PHONE.id, first.id)).state).toBe(
        'expired',
      );
      await expect(
        service.redeem(PHONE.id, tokenOf(second.url), null),
      ).resolves.toBe(MANIFEST);
    });

    it('is for a phone in service, in the realm asked through', async () => {
      await expect(
        setup({ ...PHONE, kind: 'machine' }).service.issue(
          REALM,
          PHONE.id,
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
      await expect(
        setup({ ...PHONE, status: 'revoked' }).service.issue(
          REALM,
          PHONE.id,
          ACTOR,
        ),
      ).rejects.toThrow(ConflictException);
      const elsewhere = setup(null);
      await expect(
        elsewhere.service.issue(REALM, PHONE.id, ACTOR),
      ).rejects.toThrow(NotFoundException);
      expect(elsewhere.links).toEqual([]);
      expect(elsewhere.events).toEqual([]);
    });

    it('is read through its node’s realm, and through no other', async () => {
      const { service } = setup();
      const issued = await service.issue(REALM, PHONE.id, ACTOR);

      await expect(
        service.status(REALM, PHONE.id, issued.id),
      ).resolves.toMatchObject({ id: issued.id, state: 'pending' });
      await expect(
        service.status('realm-2', PHONE.id, issued.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('reads as over once its node is revoked, which no redemption survives', async () => {
      const phone = { ...PHONE };
      const { service } = setup(phone);
      const issued = await service.issue(REALM, PHONE.id, ACTOR);

      phone.status = 'revoked';

      expect((await service.status(REALM, PHONE.id, issued.id)).state).toBe(
        'expired',
      );
    });
  });

  it('is a manager’s to issue and an auditor’s to read, and the phone’s route is open to no session at all', () => {
    const of = (key: string, controller: object, handler: string) =>
      Reflect.getMetadata(
        key,
        Object.getOwnPropertyDescriptor(controller, handler)!.value as object,
      ) as unknown;
    const operator = ConfluxNodeController.prototype;

    // As the manifest itself is: the tier that hands credentials out.
    expect(of(REQUIRED_ROLES_KEY, operator, 'issueManifestLink')).toEqual([
      GuardianRole.Manager,
    ]);
    // What became of it answers no bearer, and is the record's reader's too.
    expect(of(REQUIRED_ROLES_KEY, operator, 'manifestLink')).toEqual([
      GuardianRole.Auditor,
    ]);
    // Public to the session guard, and held to its bearer in the service.
    expect(
      of(IS_PUBLIC_KEY, ConfluxNodeMachineController.prototype, 'manifest'),
    ).toBe(true);
  });

  describe('redeemed', () => {
    it('hands the manifest over once, and says when and to whom', async () => {
      const { service, nodes } = setup();
      const issued = await service.issue(REALM, PHONE.id, ACTOR);
      const token = tokenOf(issued.url);

      await expect(
        service.redeem(PHONE.id, token, '198.51.100.20'),
      ).resolves.toBe(MANIFEST);
      expect(nodes.manifest).toHaveBeenCalledWith(REALM, PHONE.id);

      const status = await service.status(REALM, PHONE.id, issued.id);
      expect(status).toMatchObject({
        state: 'collected',
        usedFrom: '198.51.100.20',
      });
      expect(Date.parse(status.usedAt!)).toBeGreaterThan(Date.now() - 60_000);

      // Spent: the same bearer again is refused, and builds nothing.
      await expect(
        service.redeem(PHONE.id, token, '198.51.100.20'),
      ).rejects.toThrow(ForbiddenException);
      expect(nodes.manifest).toHaveBeenCalledTimes(1);
    });

    it('answers one of two callers presenting the same bearer at once', async () => {
      const { service } = setup();
      const token = tokenOf((await service.issue(REALM, PHONE.id, ACTOR)).url);

      // Both find it pending and build; the guarded write lets one through.
      const answers = await Promise.allSettled([
        service.redeem(PHONE.id, token, '198.51.100.20'),
        service.redeem(PHONE.id, token, '203.0.113.99'),
      ]);

      expect(answers.map((a) => a.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
    });

    it('spends by one statement that finds the link only while it is pending', async () => {
      const { service, statements } = setup();
      const token = tokenOf((await service.issue(REALM, PHONE.id, ACTOR)).url);
      statements.length = 0;

      await service.redeem(PHONE.id, token, null);

      // The read, by the bearer's hash and the node, and the write, by the
      // link: each only where nobody has collected it and its time is not up.
      expect(statements).toHaveLength(2);
      expect(statements[0]).toContain('"token_hash" = $1');
      expect(statements[1]).toContain('"node_manifest_links"."id" = $1');
      for (const statement of statements) {
        expect(statement).toContain('"used_at" is null');
        expect(statement).toContain('"expires_at" > $');
      }
    });

    it('refuses a bearer nobody issued, another node’s, and one whose time is up', async () => {
      const { service, links, nodes } = setup();
      const issued = await service.issue(REALM, PHONE.id, ACTOR);
      const token = tokenOf(issued.url);

      await expect(service.redeem(PHONE.id, 'made-up', null)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        service.redeem('6f1c2a5e-0000-4000-8000-0000000000bb', token, null),
      ).rejects.toThrow(ForbiddenException);
      links[0].expiresAt = new Date(Date.now() - 1);
      await expect(service.redeem(PHONE.id, token, null)).rejects.toThrow(
        ForbiddenException,
      );
      expect(nodes.manifest).not.toHaveBeenCalled();
    });

    it('refuses a link whose time ran out while its manifest was being built', async () => {
      const { service, links, nodes } = setup();
      const token = tokenOf((await service.issue(REALM, PHONE.id, ACTOR)).url);

      // Found pending; a lapsed manifest takes the signer a while.
      nodes.manifest.mockImplementationOnce(() => {
        links[0].expiresAt = new Date(Date.now() - 1);
        return Promise.resolve(MANIFEST);
      });

      // The spend asks again, at its own moment, and finds nothing.
      await expect(service.redeem(PHONE.id, token, null)).rejects.toThrow(
        ForbiddenException,
      );
      expect(links[0].usedAt).toBeNull();
    });

    it('says in the log why guardian itself refused one, which the phone is not told', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const { service, nodes } = setup();
      const issued = await service.issue(REALM, PHONE.id, ACTOR);

      // Lapsed, in a realm whose own delegation has lapsed: nothing to sign.
      nodes.manifest.mockRejectedValueOnce(
        new ConflictException('Realm "field" is past its delegation'),
      );
      await expect(
        service.redeem(PHONE.id, tokenOf(issued.url), null),
      ).rejects.toThrow(new ForbiddenException('Not redeemable'));

      expect(warn).toHaveBeenCalledWith(
        `Manifest link ${issued.id} for node ${PHONE.id} was not redeemed: ` +
          'Realm "field" is past its delegation',
      );
      warn.mockRestore();
    });

    it('keeps the link when the manifest could not be built, and spends it on the next try', async () => {
      const { service, nodes } = setup();
      const issued = await service.issue(REALM, PHONE.id, ACTOR);
      const token = tokenOf(issued.url);

      // A lapsed manifest is re-signed, and the signer is down.
      nodes.manifest.mockRejectedValueOnce(
        new ServiceUnavailableException('The anchor is not reachable'),
      );
      await expect(service.redeem(PHONE.id, token, null)).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect((await service.status(REALM, PHONE.id, issued.id)).state).toBe(
        'pending',
      );

      await expect(service.redeem(PHONE.id, token, null)).resolves.toBe(
        MANIFEST,
      );
    });
  });

  /** The route a phone asks, over HTTP: `POST /nodes/:id/manifest`. */
  describe('POST /nodes/:id/manifest', () => {
    let app: INestApplication<App>;
    afterEach(() => app.close());

    const serve = async (made: ReturnType<typeof setup>) => {
      const moduleRef = await Test.createTestingModule({
        controllers: [ConfluxNodeMachineController],
        providers: [
          { provide: ConfluxNodeService, useValue: made.nodes },
          { provide: ManifestLinks, useValue: made.service },
        ],
      }).compile();
      const nest = moduleRef.createNestApplication<NestExpressApplication>();
      nest.set('trust proxy', 1);
      nest.useGlobalPipes(requestPipe());
      await nest.init();
      app = nest;

      return (bearer: string, id = PHONE.id) =>
        supertest(app.getHttpServer())
          .post(`/nodes/${id}/manifest`)
          .set('X-Forwarded-For', '198.51.100.20')
          .set('Authorization', `Bearer ${bearer}`);
    };

    it('answers the bearer in the link’s fragment with the manifest, once', async () => {
      const made = setup();
      const post = await serve(made);
      const issued = await made.service.issue(REALM, PHONE.id, ACTOR);

      const answer = await post(bearerOf(issued.url)).expect(200);
      expect(answer.body).toEqual({ manifest: MANIFEST });
      expect(
        (await made.service.status(REALM, PHONE.id, issued.id)).usedFrom,
      ).toBe('198.51.100.20');
    });

    it('answers every refusal with the same status and the same bytes', async () => {
      const made = setup();
      const post = await serve(made);
      const spent = bearerOf(
        (await made.service.issue(REALM, PHONE.id, ACTOR)).url,
      );
      await post(spent).expect(200);
      const revoked = bearerOf(
        (await made.service.issue(REALM, PHONE.id, ACTOR)).url,
      );

      const answers = new Set<string>();
      // Nobody's bearer, and one already collected...
      for (const bearer of [`${PHONE.id}.made-up`, spent]) {
        const refusal = await post(bearer).expect(403);
        answers.add(refusal.text);
      }
      // ...and a good one, for a node revoked since it was issued.
      made.nodes.manifest.mockRejectedValueOnce(
        new ConflictException('Node "phone-ana" is revoked.'),
      );
      answers.add((await post(revoked).expect(403)).text);

      expect([...answers]).toEqual([
        JSON.stringify({
          message: 'Not redeemable',
          error: 'Forbidden',
          statusCode: 403,
        }),
      ]);
    });

    it('answers a bearer that is not one with a 400, and a GET of the address with nothing', async () => {
      const made = setup();
      const post = await serve(made);
      const issued = await made.service.issue(REALM, PHONE.id, ACTOR);

      await post('no-dot-here').expect(400);
      // A bearer naming another node than the path.
      await post(
        bearerOf(issued.url),
        '6f1c2a5e-0000-4000-8000-0000000000bb',
      ).expect(400);
      // What a camera's preview or a link scanner sends: it spends nothing.
      await supertest(app.getHttpServer())
        .get(`/nodes/${PHONE.id}/manifest`)
        .expect(404);
      expect(
        (await made.service.status(REALM, PHONE.id, issued.id)).state,
      ).toBe('pending');
    });
  });
});
