import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  inArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import { Readable } from 'node:stream';

import { AccountsService } from '../../accounts/accounts.service';
import type { AccountsConfig } from '../../accounts/accounts.config';
import type { AccountsView } from '../../accounts/accounts.dto';
import { GuardianRole } from '../../auth/roles';
import { streamCsv } from '../../common/csv';
import { csvLine, slug } from '../../common/files';
import {
  newestFirst,
  period,
  rangeWhere,
  type Range,
} from '../../common/paging';
import type { GuardianConfig } from '../../config/guardian.config';
import { ConfluxService } from '../../conflux/conflux.service';
import { DRIZZLE, type Database } from '../../database/database.module';
import {
  controlEvents,
  nodeRenewals,
  nodes,
  pkiEvents,
  realms,
} from '../../database/schema';
import { InventoryService } from '../../inventory/inventory.service';
import { certificatesCsv } from '../../pki/pki.controller';
import { EndpointsService } from '../../pki/pki.endpoints';
import { PkiService } from '../../pki/pki.service';
import { REALM_CONTROL_CSV } from '../../realm-control/control-events.service';
import { RealmControlService } from '../../realm-control/realm-control.service';
import { AuditService, usernames } from '../audit.service';
import { ReviewsService } from '../reviews/reviews.service';
import { CATALOGUE, type EvidenceId } from '../catalogue';

/** What an evidence item is asked for: a period, and the realms it covers. */
export interface EvidenceQuery {
  from?: Date;
  to?: Date;
  /** Every active realm when empty. */
  realmIds: string[];
}

/**
 * What the items of one pack read once between them: Keycloak's accounts,
 * listed by the first item that asks, so a pack's people and its privileged
 * accounts are one listing's. An item made on its own is handed a fresh one.
 */
export interface PackReads {
  accounts?: Promise<AccountsView>;
}

/** One file of an item, as it goes into a download or a pack. */
export interface EvidenceFile {
  /** Its name inside a pack, under `evidence/`. */
  path: string;
  type: string;
  body: Readable | Buffer;
}

/** How far an item reaches, said in the manifest beside its files. */
export type AsOf =
  /** As at the moment it was made: who holds what now. */
  | 'build'
  /** Every record in the period asked for. */
  | 'period'
  /** What the observers reported over the inventory's window, ending at the build. */
  | 'inventory-window'
  /** Each endpoint's latest probe. */
  | 'latest-probe';

export interface EvidenceOutput {
  files: EvidenceFile[];
  asOf: AsOf;
  /** Where it comes from: guardian's records, Keycloak, the realms' admin nodes, setup. */
  source: 'guardian' | 'keycloak' | 'admin-node' | 'setup';
  /** What a reader should know about it: a realm that did not answer, a window. */
  notes: string[];
}

/** An item that cannot be produced here, and why. */
export class EvidenceUnavailable extends Error {}

const CSV = 'text/csv; charset=utf-8';
const JSON_TYPE = 'application/json';
const csv = (header: string[], rows: unknown[][]) =>
  Buffer.from(
    [header, ...rows]
      .map((r) => csvLine(r as (string | number | null | undefined)[]))
      .join(''),
    'utf8',
  );
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/**
 * The evidence registry: each item the catalogue names, made from guardian's
 * own records, on its own or for a pack.
 *
 * A log covers the period asked for and streams; a snapshot is as at the
 * moment it is made. Each log file is one consistent read (`streamCsv`), and a
 * pack's files are made one after another, each saying how far it reaches.
 * What comes from outside guardian's database says so: people and their
 * roles from Keycloak, blocks from each realm's admin node, the platform as
 * setup declared it.
 */
@Injectable()
export class EvidenceService {
  private readonly producers: Record<
    EvidenceId,
    (q: EvidenceQuery, reads: PackReads) => Promise<EvidenceOutput>
  >;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: AccountsService,
    private readonly audit: AuditService,
    private readonly inventory: InventoryService,
    private readonly pki: PkiService,
    private readonly endpoints: EndpointsService,
    private readonly control: RealmControlService,
    private readonly conflux: ConfluxService,
    private readonly reviews: ReviewsService,
    private readonly config: ConfigService,
  ) {
    this.producers = {
      'people-roles': (_q, reads) => this.peopleRoles(reads),
      'access-changes': (q) =>
        Promise.resolve(
          this.log('access-changes', 'guardian', this.accounts.eventsCsv(q)),
        ),
      'privileged-accounts': (q, reads) => this.privileged(q, reads),
      'machine-inventory': (q) => this.machines(q),
      'credential-renewals': (q) => this.renewals(q),
      revocations: (q) => this.revocations(q),
      'network-control-changes': (q) => this.controlChanges(q),
      'blocks-in-force': (q) => this.blocks(q),
      cbom: (q) => this.cbom(q),
      'certificate-inventory': () => this.certificates(),
      'key-management-record': (q) =>
        Promise.resolve(
          this.log('key-management-record', 'guardian', this.pki.eventsCsv(q)),
        ),
      'tls-probes': () => this.probes(),
      'monitoring-coverage': (q) => this.coverage(q),
      'platform-configuration': () => this.platform(),
      'sign-ins': async (q) =>
        this.log('sign-ins', 'keycloak', await this.audit.signInsCsv(q)),
      'keycloak-changes': async (q) =>
        this.log(
          'keycloak-changes',
          'keycloak',
          await this.audit.keycloakChangesCsv(q),
        ),
      'access-review': (q) => this.accessReview(q),
      'known-gaps': () => Promise.resolve(this.knownGaps()),
    };
  }

  /**
   * Every item, as the catalogue names it, and whether this guardian makes it:
   * Keycloak's two records only once the `guardian-audit` client is set up.
   */
  items() {
    return CATALOGUE.evidence.map((e) => ({
      ...e,
      available: !KEYCLOAK_ITEMS.has(e.id) || this.audit.configured,
    }));
  }

  async produce(
    id: string,
    q: EvidenceQuery,
    reads: PackReads = {},
  ): Promise<EvidenceOutput> {
    // The registry's own keys only: `constructor` and the rest every object
    // inherits are no item either.
    if (!Object.hasOwn(this.producers, id))
      throw new NotFoundException(`Evidence item ${id} not found.`);
    return this.producers[id as EvidenceId](q, reads);
  }

  // --- items ---------------------------------------------------------------

  private log(
    name: string,
    source: EvidenceOutput['source'],
    body: Readable,
  ): EvidenceOutput {
    return {
      files: [{ path: `${name}.csv`, type: CSV, body }],
      asOf: 'period',
      source,
      notes: [],
    };
  }

  /** Keycloak's accounts, listed once for whatever shares `reads`. */
  private listed(reads: PackReads): Promise<AccountsView> {
    return (reads.accounts ??= this.accounts.list(''));
  }

  private async peopleRoles(reads: PackReads): Promise<EvidenceOutput> {
    const { accounts } = await this.listed(reads);
    return {
      files: [
        {
          path: 'people-roles.csv',
          type: CSV,
          body: csv(
            [
              'username',
              'first_name',
              'last_name',
              'email',
              'role',
              'enabled',
              'pending',
              'federated',
              'protected',
              'created_at',
              'last_sign_in_at',
              'locked_out',
            ],
            accounts.map((a) => [
              a.username,
              a.firstName,
              a.lastName,
              a.email,
              a.role,
              String(a.enabled),
              a.pending.join(' '),
              String(a.federated),
              a.protected,
              a.createdAt,
              a.lastSignInAt,
              a.lockedOut === null ? null : String(a.lockedOut),
            ]),
          ),
        },
      ],
      asOf: 'build',
      source: 'keycloak',
      notes: [],
    };
  }

  private async privileged(
    q: EvidenceQuery,
    reads: PackReads,
  ): Promise<EvidenceOutput> {
    const { accounts } = await this.listed(reads);
    const held = accounts.filter(
      (a) => a.role === GuardianRole.Admin || a.role === GuardianRole.Manager,
    );
    const ids = held.map((a) => a.id);
    const [commissioned, issued] = ids.length
      ? await Promise.all([
          this.db
            .select({ by: nodes.issuedBy, n: count() })
            .from(nodes)
            .where(inArray(nodes.issuedBy, ids))
            .groupBy(nodes.issuedBy),
          this.db
            .select({ by: pkiEvents.actorSubject, n: count() })
            .from(pkiEvents)
            .where(
              and(
                inArray(pkiEvents.actorSubject, ids),
                eq(pkiEvents.action, 'issued'),
                eq(pkiEvents.outcome, 'done'),
                ...period(pkiEvents.at, q),
              ),
            )
            .groupBy(pkiEvents.actorSubject),
        ])
      : [[], []];
    const of = (rows: { by: string | null; n: number }[], id: string) =>
      rows.find((r) => r.by === id)?.n ?? 0;
    return {
      files: [
        {
          path: 'privileged-accounts.csv',
          type: CSV,
          body: csv(
            [
              'username',
              'role',
              'enabled',
              'protected',
              'nodes_commissioned',
              'certificates_issued_in_period',
              'last_sign_in_at',
            ],
            held.map((a) => [
              a.username,
              a.role,
              String(a.enabled),
              a.protected,
              of(commissioned, a.id),
              of(issued, a.id),
              a.lastSignInAt,
            ]),
          ),
        },
      ],
      asOf: 'build',
      source: 'keycloak',
      notes: [
        'Nodes commissioned are counted over all time; certificates issued are counted over the period.',
      ],
    };
  }

  private async machines(q: EvidenceQuery): Promise<EvidenceOutput> {
    const rows = await this.db
      .select({
        node: {
          name: nodes.name,
          role: nodes.role,
          status: nodes.status,
          address: nodes.address,
          anchorId: nodes.anchorId,
          ownerUsername: nodes.ownerUsername,
          ownerSubject: nodes.ownerSubject,
          issuedBy: nodes.issuedBy,
          issuedAt: nodes.issuedAt,
          notAfter: nodes.notAfter,
          lastRenewedAt: nodes.lastRenewedAt,
          revokedBy: nodes.revokedBy,
          revokedAt: nodes.revokedAt,
        },
        realm: realms.name,
      })
      .from(nodes)
      .innerJoin(realms, eq(realms.id, nodes.realmId))
      .where(
        q.realmIds.length
          ? inArray(nodes.realmId, q.realmIds)
          : eq(realms.status, 'active'),
      )
      .orderBy(asc(realms.name), asc(nodes.name));
    const names = await usernames(
      this.db,
      rows.flatMap((r) => [r.node.issuedBy, r.node.revokedBy]),
    );
    const who = (s: string | null) => (s ? (names.get(s) ?? s) : null);
    return {
      files: [
        {
          path: 'machine-inventory.csv',
          type: CSV,
          body: csv(
            [
              'realm',
              'node',
              'role',
              'status',
              'address',
              'anchor_id',
              'owner',
              'commissioned_by',
              'commissioned_at',
              'credential_not_after',
              'last_renewed_at',
              'revoked_by',
              'revoked_at',
            ],
            rows.map(({ node: n, realm }) => [
              realm,
              n.name,
              n.role,
              n.status,
              n.address,
              n.anchorId,
              n.ownerUsername ?? n.ownerSubject,
              who(n.issuedBy),
              iso(n.issuedAt),
              iso(n.notAfter),
              iso(n.lastRenewedAt),
              who(n.revokedBy),
              iso(n.revokedAt),
            ]),
          ),
        },
      ],
      asOf: 'build',
      source: 'guardian',
      notes: [],
    };
  }

  private renewals(q: EvidenceQuery): Promise<EvidenceOutput> {
    const where = (cursor?: Range['cursor']): SQL | undefined =>
      and(
        inRealms(nodeRenewals.realmId, q),
        ...rangeWhere(nodeRenewals.at, nodeRenewals.id, { ...q, cursor }),
      );
    const body = streamCsv(this.db, {
      header: [
        'at',
        'realm',
        'node',
        'outcome',
        'reason',
        'source_addr',
        'presented_anchor_id',
      ],
      read: (tx, cursor, limit) =>
        tx
          .select({
            id: nodeRenewals.id,
            at: nodeRenewals.at,
            outcome: nodeRenewals.outcome,
            reason: nodeRenewals.reason,
            sourceAddr: nodeRenewals.sourceAddr,
            presented: nodeRenewals.presentedAnchorId,
            machine: nodes.name,
            realm: realms.name,
          })
          .from(nodeRenewals)
          .innerJoin(nodes, eq(nodes.id, nodeRenewals.nodeId))
          .innerJoin(realms, eq(realms.id, nodeRenewals.realmId))
          .where(where(cursor))
          .orderBy(...newestFirst(nodeRenewals.at, nodeRenewals.id))
          .limit(limit),
      cells: (r) => [
        r.at.toISOString(),
        r.realm,
        r.machine,
        r.outcome,
        r.reason,
        r.sourceAddr,
        r.presented,
      ],
    });
    return Promise.resolve(this.log('credential-renewals', 'guardian', body));
  }

  private async revocations(q: EvidenceQuery): Promise<EvidenceOutput> {
    const [machines, certificates] = await Promise.all([
      this.db
        .select({
          name: nodes.name,
          realm: realms.name,
          at: nodes.revokedAt,
          by: nodes.revokedBy,
        })
        .from(nodes)
        .innerJoin(realms, eq(realms.id, nodes.realmId))
        .where(
          and(
            inRealms(nodes.realmId, q),
            sql`${nodes.revokedAt} IS NOT NULL`,
            ...period(nodes.revokedAt, q),
          ),
        ),
      this.db
        .select({
          at: pkiEvents.at,
          serial: pkiEvents.serial,
          by: pkiEvents.actorUsername,
          subject: pkiEvents.actorSubject,
          details: pkiEvents.details,
        })
        .from(pkiEvents)
        .where(
          and(
            eq(pkiEvents.action, 'revoked'),
            eq(pkiEvents.outcome, 'done'),
            ...period(pkiEvents.at, q),
          ),
        ),
    ]);
    const names = await usernames(
      this.db,
      machines.map((m) => m.by),
    );
    const rows = [
      ...machines.map((m) => [
        iso(m.at),
        'node',
        `${m.realm}/${m.name}`,
        m.by ? (names.get(m.by) ?? m.by) : null,
        null,
      ]),
      ...certificates.map((c) => [
        iso(c.at),
        'certificate',
        c.serial,
        c.by ?? c.subject,
        (c.details as { reason?: string }).reason ?? null,
      ]),
    ].sort((a, b) => String(b[0]).localeCompare(String(a[0])));
    return {
      files: [
        {
          path: 'revocations.csv',
          type: CSV,
          body: csv(['at', 'kind', 'what', 'by', 'reason'], rows),
        },
      ],
      asOf: 'period',
      source: 'guardian',
      notes: [],
    };
  }

  private controlChanges(q: EvidenceQuery): Promise<EvidenceOutput> {
    const body = streamCsv(this.db, {
      ...REALM_CONTROL_CSV,
      read: (tx, cursor, limit) =>
        tx
          .select({ ...getTableColumns(controlEvents), realm: realms.name })
          .from(controlEvents)
          .innerJoin(realms, eq(realms.id, controlEvents.realmId))
          .where(
            and(
              inRealms(controlEvents.realmId, q),
              ...rangeWhere(controlEvents.at, controlEvents.id, {
                ...q,
                cursor,
              }),
            ),
          )
          .orderBy(...newestFirst(controlEvents.at, controlEvents.id))
          .limit(limit),
    });
    return Promise.resolve(
      this.log('network-control-changes', 'guardian', body),
    );
  }

  private async blocks(q: EvidenceQuery): Promise<EvidenceOutput> {
    const rows: unknown[][] = [];
    const notes: string[] = [];
    // Every realm's admin node at once: one that does not answer holds up none.
    const realmRows = await this.realmRows(q);
    const answers = await Promise.allSettled(
      realmRows.map((realm) => this.control.blocks(realm.id)),
    );
    answers.forEach((answer, i) => {
      const realm = realmRows[i];
      if (answer.status === 'rejected') {
        notes.push(
          `${realm.name}: the admin node did not respond (${(answer.reason as Error).message}); its blocks are not included.`,
        );
        return;
      }
      for (const b of answer.value)
        rows.push([
          realm.name,
          b.nodeName,
          b.anchorId,
          b.issuer,
          b.since,
          b.until,
          b.reason,
        ]);
    });
    return {
      files: [
        {
          path: 'blocks-in-force.csv',
          type: CSV,
          body: csv(
            [
              'realm',
              'node',
              'anchor_id',
              'issuer',
              'since',
              'until',
              'reason',
            ],
            rows,
          ),
        },
      ],
      asOf: 'build',
      source: 'admin-node',
      notes,
    };
  }

  private async cbom(q: EvidenceQuery): Promise<EvidenceOutput> {
    const rows = await this.realmRows(q);
    // Disambiguate colliding slugs (e.g. "Prod/East" and "Prod East") with a
    // short realm-id suffix so ZIP entries, manifest.json, and SHA256SUMS never
    // carry duplicate paths.
    const counts = new Map<string, number>();
    for (const r of rows) {
      const s = slug(r.name);
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    const files: EvidenceFile[] = await Promise.all(
      rows.map(async (realm) => {
        const { bom } = await this.inventory.cbom(realm.id, {
          window: '90d',
          source: 'interfaces',
          policy: 'nist',
        });
        const base = slug(realm.name);
        const name =
          (counts.get(base) ?? 0) > 1
            ? `${base}-${realm.id.slice(0, 8)}`
            : base;
        return {
          path: `cbom/${name}.cdx.json`,
          type: JSON_TYPE,
          body: Buffer.from(JSON.stringify(bom, null, 2), 'utf8'),
        };
      }),
    );
    return {
      files,
      asOf: 'inventory-window',
      source: 'guardian',
      notes: [
        "The last 90 days of each realm's observer reports, assessed under the NIST policy.",
      ],
    };
  }

  private async certificates(): Promise<EvidenceOutput> {
    return {
      files: [
        {
          path: 'certificate-inventory.csv',
          type: CSV,
          body: Buffer.from(
            certificatesCsv(await this.pki.certificates()),
            'utf8',
          ),
        },
      ],
      asOf: 'build',
      source: 'guardian',
      notes: [],
    };
  }

  private async probes(): Promise<EvidenceOutput> {
    const rows = (await this.endpoints.list()).map((e) => [
      e.host,
      e.port,
      e.serverName,
      e.origin,
      e.probedAt,
      e.outcome,
      e.report?.version,
      e.report?.cipher,
      e.report?.group,
      e.report?.groupClass,
      e.report?.signature,
      e.report?.chainValid === undefined ? null : String(e.report.chainValid),
      e.report?.problem,
      e.served?.serial,
      e.report?.leafIssuer,
      e.report?.leafNotBefore,
      e.report?.leafNotAfter,
    ]);
    return {
      files: [
        {
          path: 'tls-probes.csv',
          type: CSV,
          body: csv(
            [
              'host',
              'port',
              'server_name',
              'origin',
              'probed_at',
              'outcome',
              'protocol',
              'cipher',
              'key_exchange',
              'key_exchange_class',
              'signature',
              'chain_valid',
              'problem',
              'served_serial',
              // The certificate the endpoint served, whoever issued it, as its
              // last probe dated it: empty where it was not reached, or was
              // probed by a conflux before 1.1.0, which reported no leaf.
              'leaf_issuer',
              'leaf_not_before',
              'leaf_not_after',
            ],
            rows,
          ),
        },
      ],
      asOf: 'latest-probe',
      source: 'guardian',
      notes: [],
    };
  }

  private async coverage(q: EvidenceQuery): Promise<EvidenceOutput> {
    const perRealm = await Promise.all(
      (await this.realmRows(q)).map(async (realm) => ({
        realm,
        machines: await this.inventory.machines(realm.id, {
          window: '7d',
          source: 'interfaces',
          policy: 'nist',
        }),
      })),
    );
    const rows: unknown[][] = perRealm.flatMap(({ realm, machines }) =>
      machines.map((m) => [
        realm.name,
        m.name,
        String(m.flows),
        m.state,
        m.lastRecordAt,
        m.records,
      ]),
    );
    return {
      files: [
        {
          path: 'monitoring-coverage.csv',
          type: CSV,
          body: csv(
            [
              'realm',
              'node',
              'flows_on',
              'state',
              'last_record_at',
              'records_7d',
            ],
            rows,
          ),
        },
      ],
      asOf: 'build',
      source: 'guardian',
      notes: [
        'Whether each node reports flows, and its records over the last 7 days.',
      ],
    };
  }

  private platform(): Promise<EvidenceOutput> {
    const guardian = this.config.getOrThrow<GuardianConfig>('guardian');
    const accounts = this.config.getOrThrow<AccountsConfig>('accounts');
    const doc = {
      note: 'As declared by setup.sh and the API configuration; not verified from outside the stack.',
      publishedPorts: [443],
      identityMode: accounts.mode,
      profile: guardian.profile,
      reportMarking: guardian.reportMarking,
      consoleControl: guardian.consoleControl,
      nodeCredentialDays: guardian.nodeCredentialDays,
      delegationDays: guardian.delegationDays,
      apiUrl: guardian.apiUrl,
      conflux: this.conflux.view(),
    };
    return Promise.resolve({
      files: [
        {
          path: 'platform-configuration.json',
          type: JSON_TYPE,
          body: Buffer.from(JSON.stringify(doc, null, 2), 'utf8'),
        },
      ],
      asOf: 'build',
      source: 'setup',
      notes: [
        "Published ports are those declared in docker-compose.yml; an external scan is the deployer's responsibility.",
      ],
    });
  }

  /** The latest review closed in the period, decisions and all. */
  private async accessReview(q: EvidenceQuery): Promise<EvidenceOutput> {
    const id = await this.reviews.latestClosed(q);
    if (!id) {
      throw new EvidenceUnavailable(
        'No access review was closed in the period.',
      );
    }
    const { review, body } = await this.reviews.csv(id);
    const notes = [
      `${review.title}: started by ${review.startedBy} ${review.startedAt}, closed by ${review.closedBy} ${review.closedAt}.`,
    ];
    if (review.noIndependentReviewer) {
      notes.push('Closed without an independent admin reviewer.');
    }
    return {
      files: [
        {
          path: 'access-review.csv',
          type: CSV,
          body: Buffer.from(body, 'utf8'),
        },
      ],
      asOf: 'period',
      source: 'guardian',
      notes,
    };
  }

  private knownGaps(): EvidenceOutput {
    return {
      files: [
        {
          path: 'known-gaps.csv',
          type: CSV,
          body: csv(
            ['number', 'title', 'status', 'against'],
            CATALOGUE.gaps.map((g) => [
              g.number,
              g.title,
              g.status,
              g.against.join(' '),
            ]),
          ),
        },
      ],
      asOf: 'build',
      source: 'guardian',
      notes: [
        `From guardian's compliance document (catalogue ${CATALOGUE.version}).`,
      ],
    };
  }

  // --- helpers -------------------------------------------------------------

  private realmRows(q: EvidenceQuery) {
    return this.db
      .select({ id: realms.id, name: realms.name })
      .from(realms)
      .where(
        q.realmIds.length
          ? inArray(realms.id, q.realmIds)
          : eq(realms.status, 'active'),
      )
      .orderBy(asc(realms.name));
  }
}

/**
 * The realms a period's record covers: the ones named, or every one -- a realm
 * archived since the period still answers for what happened in it. What is
 * as at the build (machines, blocks, coverage) is the active realms' instead.
 */
function inRealms(
  column: Parameters<typeof inArray>[0],
  q: EvidenceQuery,
): SQL | undefined {
  return q.realmIds.length ? inArray(column, q.realmIds) : undefined;
}

/** The items read from Keycloak's records, through the `guardian-audit` client. */
const KEYCLOAK_ITEMS = new Set<string>(['sign-ins', 'keycloak-changes']);
