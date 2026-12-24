import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { desc, eq, inArray } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  controlEvents,
  dataOpRecords,
  idpIdentityLinks,
  jitGrants,
  siemForwarders,
  type SiemForwarderRow,
} from '../database/schema';
import { ControlEventsService } from '../realm-control/control-events.service';
import {
  toSiemForwarderView,
  type CreateSiemForwarderDto,
  type SiemForwarderView,
  type UpdateSiemForwarderDto,
} from './idp.dto';
import { IdpService } from './idp.service';
import {
  safeHttpsFetch,
  scrubExternalError,
  validateHttpsEndpointUrl,
} from './idp.url';

export interface EnrichedSiemEvent {
  type: 'control_event' | 'data_op' | 'refused' | 'observed_flow';
  at: string;
  realmId: string;
  nodeId: string | null;
  action?: string;
  outcome?: string;
  bucket?: string | null;
  grantId?: string | null;
  identity?: {
    upn: string | null;
    externalUserId: string | null;
    externalDeviceId: string | null;
    postureState: string;
  };
  pimTicketId?: string | null;
  details: Record<string, unknown>;
}

/**
 * Optional outbound SIEM forwarder supporting generic HTTPS webhooks,
 * Microsoft Sentinel HTTP ingestion, and Splunk HEC. Joins Postgres-local
 * `AnchorID <-> UPN/device` and `grant_id <-> PIM ticket` strictly before
 * egress so PII never touches `anchor`'s wire.
 */
@Injectable()
export class SiemExportService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly idp: IdpService,
    private readonly sealer: SealService,
    private readonly events: ControlEventsService,
  ) {}

  async listForwarders(): Promise<SiemForwarderView[]> {
    const rows = await this.db
      .select()
      .from(siemForwarders)
      .orderBy(siemForwarders.name);
    return rows.map(toSiemForwarderView);
  }

  async getForwarderRow(id: string): Promise<SiemForwarderRow> {
    const [row] = await this.db
      .select()
      .from(siemForwarders)
      .where(eq(siemForwarders.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('SIEM forwarder not found.');
    return row;
  }

  async createForwarder(
    dto: CreateSiemForwarderDto,
    actor: Actor,
  ): Promise<SiemForwarderView> {
    this.idp.assertEnabled();
    const name = dto.name.trim();
    const urlErr = validateHttpsEndpointUrl(dto.endpointUrl, 'endpointUrl');
    if (urlErr) throw new BadRequestException(urlErr);

    const [dup] = await this.db
      .select({ id: siemForwarders.id })
      .from(siemForwarders)
      .where(eq(siemForwarders.name, name))
      .limit(1);
    if (dup) {
      throw new ConflictException(`SIEM forwarder "${name}" already exists.`);
    }

    const [inserted] = await this.db
      .insert(siemForwarders)
      .values({
        name,
        kind: dto.kind,
        enabled: dto.enabled ?? false,
        endpointUrl: dto.endpointUrl.trim(),
        enrichIdentity: dto.enrichIdentity ?? true,
        eventTypes: dto.eventTypes ?? [
          'control_event',
          'data_op',
          'refused',
          'observed_flow',
        ],
        createdBySubject: actor.subject,
        createdByUsername: actor.username,
        updatedBySubject: actor.subject,
        updatedByUsername: actor.username,
      })
      .returning();

    let finalRow = inserted;
    if (dto.authToken) {
      const sealed = this.sealer.seal(
        Buffer.from(dto.authToken, 'utf8'),
        sealedAt(siemForwarders.sealedAuthToken, inserted.id),
      );
      const [updated] = await this.db
        .update(siemForwarders)
        .set({ sealedAuthToken: sealed })
        .where(eq(siemForwarders.id, inserted.id))
        .returning();
      finalRow = updated ?? inserted;
    }

    return toSiemForwarderView(finalRow);
  }

  async updateForwarder(
    id: string,
    dto: UpdateSiemForwarderDto,
    actor: Actor,
  ): Promise<SiemForwarderView> {
    this.idp.assertEnabled();
    const existing = await this.getForwarderRow(id);
    const patch: Partial<typeof siemForwarders.$inferInsert> = {
      updatedBySubject: actor.subject,
      updatedByUsername: actor.username,
      updatedAt: new Date(),
    };
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw new BadRequestException('Name cannot be empty.');
      if (name !== existing.name) {
        const [dup] = await this.db
          .select({ id: siemForwarders.id })
          .from(siemForwarders)
          .where(eq(siemForwarders.name, name))
          .limit(1);
        if (dup) {
          throw new ConflictException(
            `SIEM forwarder "${name}" already exists.`,
          );
        }
      }
      patch.name = name;
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.endpointUrl !== undefined) {
      const urlErr = validateHttpsEndpointUrl(dto.endpointUrl, 'endpointUrl');
      if (urlErr) throw new BadRequestException(urlErr);
      patch.endpointUrl = dto.endpointUrl.trim();
    }
    if (dto.enrichIdentity !== undefined)
      patch.enrichIdentity = dto.enrichIdentity;
    if (dto.eventTypes !== undefined) patch.eventTypes = dto.eventTypes;
    if (dto.authToken !== undefined) {
      patch.sealedAuthToken = dto.authToken
        ? this.sealer.seal(
            Buffer.from(dto.authToken, 'utf8'),
            sealedAt(siemForwarders.sealedAuthToken, existing.id),
          )
        : null;
    }

    const [updated] = await this.db
      .update(siemForwarders)
      .set(patch)
      .where(eq(siemForwarders.id, existing.id))
      .returning();
    return toSiemForwarderView(updated ?? existing);
  }

  async deleteForwarder(id: string): Promise<{ id: string; deleted: true }> {
    this.idp.assertEnabled();
    const existing = await this.getForwarderRow(id);
    await this.db
      .delete(siemForwarders)
      .where(eq(siemForwarders.id, existing.id));
    return { id: existing.id, deleted: true };
  }

  /** Builds a bounded enriched batch of recent events and exports it once. */
  async exportNow(
    id: string,
    actor: Actor,
  ): Promise<{
    forwarder: SiemForwarderView;
    sent: number;
    error: string | null;
  }> {
    this.idp.assertEnabled();
    const row = await this.getForwarderRow(id);
    if (!row.enabled) {
      throw new ConflictException('SIEM forwarder is disabled.');
    }

    const types = new Set(Array.isArray(row.eventTypes) ? row.eventTypes : []);
    const batch: EnrichedSiemEvent[] = [];

    if (types.has('control_event')) {
      const ceRows = await this.db
        .select()
        .from(controlEvents)
        .orderBy(desc(controlEvents.at))
        .limit(50);
      for (const ce of ceRows) {
        batch.push({
          type: 'control_event',
          at: ce.at.toISOString(),
          realmId: ce.realmId,
          nodeId: ce.nodeId,
          action: ce.action,
          outcome: ce.outcome,
          details: ce.details,
        });
      }
    }

    if (types.has('data_op')) {
      const opRows = await this.db
        .select()
        .from(dataOpRecords)
        .orderBy(desc(dataOpRecords.observedAt))
        .limit(50);
      for (const op of opRows) {
        batch.push({
          type: 'data_op',
          at: op.observedAt.toISOString(),
          realmId: op.realmId,
          nodeId: op.nodeId,
          action: op.op,
          outcome: op.outcome,
          bucket: op.bucket,
          grantId: op.grantId,
          details: {
            callerAnchorId: op.callerAnchorId,
            bytes: op.bytes,
            ruleId: op.ruleId,
            pqcSuite: op.pqcSuite,
          },
        });
      }
    }

    if (row.enrichIdentity && batch.length > 0) {
      const nodeIds = [
        ...new Set(
          batch.map((e) => e.nodeId).filter((v): v is string => Boolean(v)),
        ),
      ];
      const grantIds = [
        ...new Set(
          batch.map((e) => e.grantId).filter((v): v is string => Boolean(v)),
        ),
      ];
      const [links, grants] = await Promise.all([
        nodeIds.length > 0
          ? this.db
              .select()
              .from(idpIdentityLinks)
              .where(inArray(idpIdentityLinks.nodeId, nodeIds))
          : Promise.resolve([] as Array<typeof idpIdentityLinks.$inferSelect>),
        grantIds.length > 0
          ? this.db
              .select({
                grantId: jitGrants.grantId,
                externalTicketId: jitGrants.externalTicketId,
              })
              .from(jitGrants)
              .where(inArray(jitGrants.grantId, grantIds))
          : Promise.resolve(
              [] as Array<{
                grantId: string;
                externalTicketId: string | null;
              }>,
            ),
      ]);
      const linkByNode = new Map(links.map((l) => [l.nodeId, l] as const));
      const ticketByGrant = new Map(
        grants.map((g) => [g.grantId, g.externalTicketId] as const),
      );
      for (const evt of batch) {
        if (evt.nodeId) {
          const link = linkByNode.get(evt.nodeId);
          if (link) {
            evt.identity = {
              upn: link.upn,
              externalUserId: link.externalUserId,
              externalDeviceId: link.externalDeviceId,
              postureState: link.postureState,
            };
          }
        }
        if (evt.grantId) {
          evt.pimTicketId = ticketByGrant.get(evt.grantId) ?? null;
        }
      }
    }

    const token = row.sealedAuthToken
      ? this.sealer
          .open(
            row.sealedAuthToken,
            sealedAt(siemForwarders.sealedAuthToken, row.id),
          )
          .toString('utf8')
      : null;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (token) {
      headers.authorization =
        row.kind === 'splunk' ? `Splunk ${token}` : `Bearer ${token}`;
    }
    const payload =
      row.kind === 'splunk'
        ? batch.map((e) => ({ time: Date.parse(e.at) / 1000, event: e }))
        : { events: batch };

    const now = new Date();
    let exportError: string | null = null;
    try {
      const res = await safeHttpsFetch(row.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        exportError = `SIEM endpoint returned HTTP ${res.status}.`;
      }
    } catch (err) {
      exportError = scrubExternalError(err);
    }

    const [updated] = await this.db
      .update(siemForwarders)
      .set({
        lastExportAt: now,
        lastExportStatus: exportError ? 'error' : 'ok',
        lastExportError: exportError,
        lastExportCount: exportError ? 0 : batch.length,
        updatedAt: now,
      })
      .where(eq(siemForwarders.id, row.id))
      .returning();

    const firstRealm = batch[0]?.realmId;
    if (firstRealm) {
      await this.events.record({
        actor,
        realmId: firstRealm,
        nodeId: null,
        action: 'siem-exported',
        outcome: exportError ? 'failed' : 'done',
        details: {
          forwarderId: row.id,
          kind: row.kind,
          sent: exportError ? 0 : batch.length,
        },
        message: exportError,
      });
    }

    return {
      forwarder: toSiemForwarderView(updated ?? row),
      sent: exportError ? 0 : batch.length,
      error: exportError,
    };
  }
}
