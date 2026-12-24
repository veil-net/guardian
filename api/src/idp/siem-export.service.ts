import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import { KeyedTurns } from '../common/turns';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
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
  type: 'control_event' | 'data_op';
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
 * `AnchorID <-> UPN/device` and `realmId:grantId <-> PIM ticket` strictly
 * before egress so PII never touches `anchor`'s wire.
 */
@Injectable()
export class SiemExportService {
  private readonly turns = new KeyedTurns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly idp: IdpService,
    private readonly sealer: SealService,
    private readonly events: ControlEventsService,
  ) {}

  async listForwarders(): Promise<SiemForwarderView[]> {
    this.idp.assertEnabled();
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

    try {
      const saved = await this.db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(siemForwarders)
          .values({
            name,
            kind: dto.kind,
            enabled: dto.enabled ?? false,
            endpointUrl: dto.endpointUrl.trim(),
            enrichIdentity: dto.enrichIdentity ?? true,
            eventTypes: dto.eventTypes ?? ['control_event', 'data_op'],
            createdBySubject: actor.subject,
            createdByUsername: actor.username,
            updatedBySubject: actor.subject,
            updatedByUsername: actor.username,
          })
          .returning();

        if (!dto.authToken) return inserted;
        const sealed = this.sealer.seal(
          Buffer.from(dto.authToken, 'utf8'),
          sealedAt(siemForwarders.sealedAuthToken, inserted.id),
        );
        const [updated] = await tx
          .update(siemForwarders)
          .set({ sealedAuthToken: sealed })
          .where(eq(siemForwarders.id, inserted.id))
          .returning();
        return updated ?? inserted;
      });
      return toSiemForwarderView(saved);
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new ConflictException(`SIEM forwarder "${name}" already exists.`);
      }
      throw err;
    }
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
      patch.name = name;
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.endpointUrl !== undefined) {
      const urlErr = validateHttpsEndpointUrl(dto.endpointUrl, 'endpointUrl');
      if (urlErr) throw new BadRequestException(urlErr);
      patch.endpointUrl = dto.endpointUrl.trim();
    }
    if (dto.enrichIdentity !== undefined) {
      patch.enrichIdentity = dto.enrichIdentity;
    }
    if (dto.eventTypes !== undefined) patch.eventTypes = dto.eventTypes;
    if (dto.authToken !== undefined) {
      patch.sealedAuthToken = dto.authToken
        ? this.sealer.seal(
            Buffer.from(dto.authToken, 'utf8'),
            sealedAt(siemForwarders.sealedAuthToken, existing.id),
          )
        : null;
    }

    try {
      const [updated] = await this.db
        .update(siemForwarders)
        .set(patch)
        .where(eq(siemForwarders.id, existing.id))
        .returning();
      return toSiemForwarderView(updated ?? existing);
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new ConflictException(
          `SIEM forwarder "${patch.name ?? existing.name}" already exists.`,
        );
      }
      throw err;
    }
  }

  async deleteForwarder(id: string): Promise<{ id: string; deleted: true }> {
    this.idp.assertEnabled();
    const existing = await this.getForwarderRow(id);
    await this.db
      .delete(siemForwarders)
      .where(eq(siemForwarders.id, existing.id));
    return { id: existing.id, deleted: true };
  }

  /**
   * Exports the next ascending batch of events after `lastExportAt` (preserved
   * across failures, excluding `siem-exported` self-events) and advances the
   * watermark to the latest exported event's timestamp.
   */
  async exportNow(
    id: string,
    actor: Actor,
  ): Promise<{
    forwarder: SiemForwarderView;
    sent: number;
    error: string | null;
  }> {
    this.idp.assertEnabled();
    return this.turns.run(`siem:${id}`, async () => {
      const row = await this.getForwarderRow(id);
      if (!row.enabled) {
        throw new ConflictException('SIEM forwarder is disabled.');
      }

      const ceLastAt = row.lastControlEventAt;
      const ceLastId = row.lastControlEventId;
      const opLastAt = row.lastDataOpAt;
      const opLastId = row.lastDataOpId;
      const types = new Set(
        Array.isArray(row.eventTypes) ? row.eventTypes : [],
      );
      const batch: EnrichedSiemEvent[] = [];
      let nextCeAt = ceLastAt;
      let nextCeId = ceLastId;
      let nextOpAt = opLastAt;
      let nextOpId = opLastId;
      let maxEventAt: Date | null = null;
      const trackAt = (d: Date) => {
        if (!maxEventAt || d.getTime() > maxEventAt.getTime()) maxEventAt = d;
      };

      if (types.has('control_event')) {
        const conds = [ne(controlEvents.action, 'siem-exported')];
        if (ceLastAt && ceLastId) {
          const cursorCond = or(
            gt(controlEvents.at, ceLastAt),
            and(eq(controlEvents.at, ceLastAt), gt(controlEvents.id, ceLastId)),
          );
          if (cursorCond) conds.push(cursorCond);
        } else if (ceLastAt) {
          conds.push(gt(controlEvents.at, ceLastAt));
        }
        const ceRows = await this.db
          .select()
          .from(controlEvents)
          .where(and(...conds))
          .orderBy(asc(controlEvents.at), asc(controlEvents.id))
          .limit(50);
        for (const ce of ceRows) {
          trackAt(ce.at);
          nextCeAt = ce.at;
          nextCeId = ce.id;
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
        const opCond =
          opLastAt && opLastId
            ? or(
                gt(dataOpRecords.observedAt, opLastAt),
                and(
                  eq(dataOpRecords.observedAt, opLastAt),
                  gt(dataOpRecords.id, opLastId),
                ),
              )
            : opLastAt
              ? gt(dataOpRecords.observedAt, opLastAt)
              : undefined;
        const opRows = await this.db
          .select()
          .from(dataOpRecords)
          .where(opCond)
          .orderBy(asc(dataOpRecords.observedAt), asc(dataOpRecords.id))
          .limit(50);
        for (const op of opRows) {
          trackAt(op.observedAt);
          nextOpAt = op.observedAt;
          nextOpId = op.id;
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
        const realmIds = [...new Set(batch.map((e) => e.realmId))];
        const [links, grants] = await Promise.all([
          nodeIds.length > 0
            ? this.db
                .select()
                .from(idpIdentityLinks)
                .where(inArray(idpIdentityLinks.nodeId, nodeIds))
                .orderBy(
                  sql`${idpIdentityLinks.lastVerifiedAt} DESC NULLS LAST`,
                )
            : Promise.resolve(
                [] as Array<typeof idpIdentityLinks.$inferSelect>,
              ),
          grantIds.length > 0 && realmIds.length > 0
            ? this.db
                .select({
                  realmId: jitGrants.realmId,
                  grantId: jitGrants.grantId,
                  externalTicketId: jitGrants.externalTicketId,
                })
                .from(jitGrants)
                .where(
                  and(
                    inArray(jitGrants.realmId, realmIds),
                    inArray(jitGrants.grantId, grantIds),
                  ),
                )
            : Promise.resolve(
                [] as Array<{
                  realmId: string;
                  grantId: string;
                  externalTicketId: string | null;
                }>,
              ),
        ]);
        const linkByNode = new Map<
          string,
          typeof idpIdentityLinks.$inferSelect
        >();
        for (const l of links) {
          if (!linkByNode.has(l.nodeId)) linkByNode.set(l.nodeId, l);
        }
        // Key by realmId:grantId because grant_id is unique per realm, not globally.
        const ticketByGrant = new Map(
          grants.map(
            (g) => [`${g.realmId}:${g.grantId}`, g.externalTicketId] as const,
          ),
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
            evt.pimTicketId =
              ticketByGrant.get(`${evt.realmId}:${evt.grantId}`) ?? null;
          }
        }
      }

      const now = new Date();
      let exportError: string | null = null;
      let token: string | null = null;
      if (row.sealedAuthToken) {
        try {
          token = this.sealer
            .open(
              row.sealedAuthToken,
              sealedAt(siemForwarders.sealedAuthToken, row.id),
            )
            .toString('utf8');
        } catch (err) {
          exportError = `Failed to unseal auth token: ${scrubExternalError(err)}`;
        }
      }

      if (!exportError && batch.length > 0) {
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
      }

      const nextWatermark = exportError
        ? row.lastExportAt
        : (maxEventAt ?? row.lastExportAt);

      const [updated] = await this.db
        .update(siemForwarders)
        .set({
          lastExportAt: nextWatermark,
          lastControlEventAt: exportError ? row.lastControlEventAt : nextCeAt,
          lastControlEventId: exportError ? row.lastControlEventId : nextCeId,
          lastDataOpAt: exportError ? row.lastDataOpAt : nextOpAt,
          lastDataOpId: exportError ? row.lastDataOpId : nextOpId,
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
    });
  }
}
