import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';

import { secretMatches } from '../auth/machine.token';
import type { Actor } from '../common/actor';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  dataBuckets,
  idpIdentityLinks,
  jitGrants,
  type IdpConnectorRow,
  type IdpPostureState,
} from '../database/schema';
import { JitService } from '../policies/jit.service';
import { ControlEventsService } from '../realm-control/control-events.service';
import { RealmControlService } from '../realm-control/realm-control.service';
import {
  verifyHmacWebhookSignature,
  type IdpWebhookEvent,
} from './idp.adapter';
import { IdpService } from './idp.service';
import { scrubExternalError } from './idp.url';

const WEBHOOK_ACTOR: Actor = {
  subject: 'system:idp-webhook',
  username: 'idp-webhook',
  sourceAddr: null,
};

const MAX_WEBHOOK_EVENTS = 50;
const MAX_SCIM_GROUPS = 128;
const MAX_SCIM_STR_LEN = 256;
const WEBHOOK_REPLAY_WINDOW_MS = 5 * 60 * 1000;
const MAX_SEEN_DELIVERIES = 2048;

/** Strips control characters and clamps reason to at most 256 UTF-8 bytes on code-point boundaries. */
function sanitizeReason(raw: unknown, fallback: string): string {
  const base =
    typeof raw === 'string' && raw.trim()
      ? raw
          // eslint-disable-next-line no-control-regex
          .replace(/[\x00-\x1f\x7f]+/g, ' ')
          .trim()
      : fallback;
  if (Buffer.byteLength(base, 'utf8') <= 256) return base || fallback;
  let bytes = 0;
  let out = '';
  for (const ch of base) {
    const cp = ch.codePointAt(0)!;
    const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + chBytes > 256) break;
    out += ch;
    bytes += chBytes;
  }
  return out || fallback;
}

/**
 * Handles authenticated inbound SCIM 2.0 updates and IdP webhooks (Intune
 * posture drops, Entra CAE revocations, and PIM JIT ticket transitions).
 */
@Injectable()
export class IdpEventsService {
  private readonly logger = new Logger(IdpEventsService.name);
  private readonly seenDeliveries = new Map<string, number>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly idp: IdpService,
    private readonly realmControl: RealmControlService,
    private readonly jit: JitService,
    private readonly events: ControlEventsService,
  ) {}

  private openConnectorSecret(
    row: IdpConnectorRow,
    field: 'sealedWebhookSecret' | 'sealedScimToken',
    message: string,
  ): string {
    try {
      const secret = this.idp.openSecret(row, field);
      if (!secret) throw new UnauthorizedException(message);
      return secret;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      this.logger.error(
        `Failed to open ${field} for connector ${row.id}: ${scrubExternalError(err)}`,
      );
      throw new UnauthorizedException(message);
    }
  }

  private checkAndRecordReplay(key: string): void {
    const now = Date.now();
    for (const [k, exp] of this.seenDeliveries) {
      if (exp <= now) this.seenDeliveries.delete(k);
    }
    const existing = this.seenDeliveries.get(key);
    if (existing && existing > now) {
      throw new UnauthorizedException(
        'Duplicate or replayed webhook delivery.',
      );
    }
    if (this.seenDeliveries.size >= MAX_SEEN_DELIVERIES) {
      const oldest = this.seenDeliveries.keys().next().value;
      if (oldest) this.seenDeliveries.delete(oldest);
    }
    this.seenDeliveries.set(key, now + WEBHOOK_REPLAY_WINDOW_MS);
  }

  private async authenticateScim(
    connectorId: string,
    authHeader: string | undefined,
  ): Promise<IdpConnectorRow> {
    this.idp.assertEnabled();
    const row = await this.idp.getConnectorRow(connectorId);
    if (!row.enabled) {
      throw new UnauthorizedException('IdP connector is disabled.');
    }
    const token = this.openConnectorSecret(
      row,
      'sealedScimToken',
      'Invalid SCIM bearer token.',
    );
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Invalid SCIM bearer token.');
    }
    const presented = authHeader.slice('Bearer '.length).trim();
    if (!secretMatches(token, presented)) {
      throw new UnauthorizedException('Invalid SCIM bearer token.');
    }
    return row;
  }

  async ingestScimUser(
    connectorId: string,
    authHeader: string | undefined,
    payload: Record<string, unknown>,
  ): Promise<{ updatedLinks: number; triggeredActions: number }> {
    const connector = await this.authenticateScim(connectorId, authHeader);
    const externalUserId =
      typeof payload.externalId === 'string' && payload.externalId.trim()
        ? payload.externalId.trim()
        : typeof payload.id === 'string' && payload.id.trim()
          ? payload.id.trim()
          : '';
    if (!externalUserId || externalUserId.length > MAX_SCIM_STR_LEN) {
      throw new BadRequestException(
        'SCIM user payload requires id or externalId (1..256 chars).',
      );
    }
    const hasUpn = typeof payload.userName === 'string';
    const upn = hasUpn ? (payload.userName as string).trim() || null : null;
    if (upn && upn.length > MAX_SCIM_STR_LEN) {
      throw new BadRequestException('SCIM userName exceeds 256 characters.');
    }
    const hasActive = typeof payload.active === 'boolean';
    const disabled = payload.active === false;
    const hasGroups = Array.isArray(payload.groups);
    if (hasGroups && (payload.groups as unknown[]).length > MAX_SCIM_GROUPS) {
      throw new BadRequestException(
        `SCIM groups array exceeds ${MAX_SCIM_GROUPS} entries.`,
      );
    }
    const groups = hasGroups
      ? [
          ...new Set(
            (payload.groups as unknown[])
              .map((g) => {
                if (!g || typeof g !== 'object') return '';
                const rec = g as Record<string, unknown>;
                const raw =
                  typeof rec.display === 'string' && rec.display.trim()
                    ? rec.display.trim()
                    : typeof rec.value === 'string'
                      ? rec.value.trim()
                      : '';
                if (raw.length > 128) {
                  throw new BadRequestException(
                    'SCIM group name exceeds 128 characters.',
                  );
                }
                return raw;
              })
              .filter(Boolean),
          ),
        ]
      : undefined;

    const matched = await this.db
      .select()
      .from(idpIdentityLinks)
      .where(
        and(
          eq(idpIdentityLinks.connectorId, connector.id),
          eq(idpIdentityLinks.externalUserId, externalUserId),
        ),
      );
    const now = new Date();
    let triggeredActions = 0;
    for (const link of matched) {
      let nextRevocationPending = link.revocationEnforcementPending;
      if (hasActive) {
        if (disabled) {
          if (!link.userDisabled || link.revocationEnforcementPending) {
            const doneSteps = await this.applyRevocation(
              connector,
              link.realmId,
              link.nodeId,
              'SCIM user deactivated',
            );
            const required = connector.autoBlockOnRevoke
              ? 'block'
              : 'quarantine';
            const revoked = doneSteps.includes(required);
            nextRevocationPending = !revoked;
            if (revoked) triggeredActions++;
          }
        } else {
          nextRevocationPending = false;
        }
      }

      const updatePatch: Partial<typeof idpIdentityLinks.$inferInsert> = {
        lastVerifiedAt: now,
        updatedAt: now,
      };
      if (upn !== null) updatePatch.upn = upn;
      if (groups !== undefined) updatePatch.groups = groups;
      if (hasActive) {
        updatePatch.userDisabled = disabled;
        updatePatch.revocationEnforcementPending = nextRevocationPending;
      }

      await this.db
        .update(idpIdentityLinks)
        .set(updatePatch)
        .where(eq(idpIdentityLinks.id, link.id));
    }
    return { updatedLinks: matched.length, triggeredActions };
  }

  async handleWebhook(
    connectorId: string,
    rawBody: Buffer,
    signatureHeader: string | undefined,
    body: unknown,
    meta?: { timestamp?: string; deliveryId?: string },
  ): Promise<{ handled: number; actions: string[] }> {
    this.idp.assertEnabled();
    const connector = await this.idp.getConnectorRow(connectorId);
    if (!connector.enabled) {
      throw new UnauthorizedException('IdP connector is disabled.');
    }
    const secret = this.openConnectorSecret(
      connector,
      'sealedWebhookSecret',
      'Invalid webhook signature.',
    );

    if (typeof meta?.timestamp !== 'string' || !meta.timestamp.trim()) {
      throw new UnauthorizedException(
        'Webhook x-guardian-timestamp header is required.',
      );
    }
    const tsRaw = meta.timestamp.trim();
    const tsSec = Number(tsRaw);
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      !/^\d+$/.test(tsRaw) ||
      !Number.isFinite(tsSec) ||
      Math.abs(nowSec - tsSec) > WEBHOOK_REPLAY_WINDOW_MS / 1000
    ) {
      throw new UnauthorizedException('Webhook timestamp out of range.');
    }
    const signed = Buffer.concat([Buffer.from(`${tsRaw}.`, 'utf8'), rawBody]);
    if (!verifyHmacWebhookSignature(signed, secret, signatureHeader)) {
      throw new UnauthorizedException('Invalid webhook signature.');
    }

    // Always bind the replay key to the HMAC-verified payload hash so an
    // unsigned deliveryId header cannot bypass replay deduplication.
    const bodyHash = createHash('sha256').update(signed).digest('hex');
    this.checkAndRecordReplay(`${connector.id}:h:${bodyHash}`);

    const rawEvents = Array.isArray(body)
      ? body
      : body &&
          typeof body === 'object' &&
          Array.isArray((body as { events?: unknown[] }).events)
        ? (body as { events: unknown[] }).events
        : [body];

    if (rawEvents.length > MAX_WEBHOOK_EVENTS) {
      throw new BadRequestException(
        `Webhook batch exceeds maximum of ${MAX_WEBHOOK_EVENTS} events.`,
      );
    }

    const actions: string[] = [];
    for (const item of rawEvents) {
      const evt = item as Partial<IdpWebhookEvent>;
      if (!evt || typeof evt.kind !== 'string') continue;

      if (evt.kind === 'posture_changed') {
        const posture = evt.postureState as IdpPostureState;
        if (
          posture !== 'compliant' &&
          posture !== 'non_compliant' &&
          posture !== 'unknown'
        ) {
          continue;
        }
        const links = await this.findTargetLinks(
          connector.id,
          evt.externalUserId,
          evt.externalDeviceId,
        );
        const now = new Date();
        const reason = sanitizeReason(
          evt.reason,
          'IdP device posture non-compliant',
        );
        for (const link of links) {
          let nextPosturePending = false;
          if (
            posture === 'non_compliant' &&
            connector.autoQuarantineOnNonCompliant
          ) {
            if (
              link.postureState !== 'non_compliant' ||
              link.postureEnforcementPending
            ) {
              const doneSteps = await this.applyPostureQuarantine(
                link.realmId,
                link.nodeId,
                reason,
              );
              if (doneSteps.length > 0) {
                actions.push(`${doneSteps.join('+')}:${link.nodeId}`);
              }
              nextPosturePending = !doneSteps.includes('quarantine');
            }
          }
          await this.db
            .update(idpIdentityLinks)
            .set({
              postureState: posture,
              postureEnforcementPending: nextPosturePending,
              lastVerifiedAt: now,
              updatedAt: now,
            })
            .where(eq(idpIdentityLinks.id, link.id));
        }
      } else if (evt.kind === 'user_disabled' || evt.kind === 'cae_revoked') {
        const links = await this.findTargetLinks(
          connector.id,
          evt.externalUserId,
          evt.externalDeviceId,
          'user-first',
        );
        const now = new Date();
        const reason = sanitizeReason(evt.reason, `IdP ${evt.kind}`);
        const required = connector.autoBlockOnRevoke ? 'block' : 'quarantine';
        for (const link of links) {
          let nextRevocationPending = false;
          if (
            evt.kind === 'cae_revoked' ||
            !link.userDisabled ||
            link.revocationEnforcementPending
          ) {
            const doneSteps = await this.applyRevocation(
              connector,
              link.realmId,
              link.nodeId,
              reason,
            );
            if (doneSteps.length > 0) {
              actions.push(`${doneSteps.join('+')}:${link.nodeId}`);
            }
            nextRevocationPending = !doneSteps.includes(required);
          }
          await this.db
            .update(idpIdentityLinks)
            .set({
              userDisabled: true,
              revocationEnforcementPending: nextRevocationPending,
              lastVerifiedAt: now,
              updatedAt: now,
            })
            .where(eq(idpIdentityLinks.id, link.id));
        }
      } else if (
        evt.kind === 'pim_revoked' &&
        typeof evt.ticketId === 'string' &&
        evt.ticketId.trim()
      ) {
        const ticketId = evt.ticketId.trim();
        const allowedRealms = await this.idp.affectedRealmIds(connector.id);
        const scopedRealms =
          typeof evt.realmId === 'string' && evt.realmId.trim()
            ? allowedRealms.filter((r) => r === evt.realmId!.trim())
            : allowedRealms;
        if (scopedRealms.length === 0) continue;

        const conds = [
          eq(jitGrants.externalTicketId, ticketId),
          eq(jitGrants.status, 'active'),
          inArray(jitGrants.realmId, scopedRealms),
        ];
        if (typeof evt.grantId === 'string' && evt.grantId.trim()) {
          conds.push(eq(jitGrants.grantId, evt.grantId.trim()));
        }
        if (evt.scopeKind === 'network' || evt.scopeKind === 'data') {
          conds.push(eq(jitGrants.scopeKind, evt.scopeKind));
        }

        // Always scope PIM revocations to nodes linked to this connector so one
        // connector cannot revoke another connector's or standalone grants.
        let targetNodeIds: Set<string>;
        if (
          typeof evt.externalUserId === 'string' &&
          evt.externalUserId.trim()
        ) {
          const userLinks = await this.findTargetLinks(
            connector.id,
            evt.externalUserId.trim(),
            undefined,
            'user-first',
          );
          targetNodeIds = new Set(userLinks.map((l) => l.nodeId));
        } else {
          const connLinks = await this.db
            .select({ nodeId: idpIdentityLinks.nodeId })
            .from(idpIdentityLinks)
            .where(
              and(
                eq(idpIdentityLinks.connectorId, connector.id),
                inArray(idpIdentityLinks.realmId, scopedRealms),
              ),
            );
          targetNodeIds = new Set(connLinks.map((l) => l.nodeId));
        }
        if (targetNodeIds.size === 0) continue;

        const reason = sanitizeReason(evt.reason, 'PIM elevation revoked');
        const grants = await this.db
          .select()
          .from(jitGrants)
          .where(and(...conds));
        for (const g of grants) {
          if (!g.clientNodeId || !targetNodeIds.has(g.clientNodeId)) {
            continue;
          }
          const ok = await this.safeExecute(
            g.realmId,
            g.clientNodeId,
            'idp-pim-action',
            () => this.jit.revoke(g.realmId, g.id, { reason }, WEBHOOK_ACTOR),
            reason,
          );
          if (ok) actions.push(`pim-revoke:${g.id}`);
        }
      }
    }

    return { handled: rawEvents.length, actions };
  }

  private async findTargetLinks(
    connectorId: string,
    externalUserId?: unknown,
    externalDeviceId?: unknown,
    mode: 'device-and-user' | 'user-first' = 'device-and-user',
  ) {
    const devId =
      typeof externalDeviceId === 'string' ? externalDeviceId.trim() : '';
    const userId =
      typeof externalUserId === 'string' ? externalUserId.trim() : '';
    if (!devId && !userId) return [];
    const conds = [eq(idpIdentityLinks.connectorId, connectorId)];
    if (mode === 'user-first') {
      if (userId) {
        conds.push(eq(idpIdentityLinks.externalUserId, userId));
      } else {
        conds.push(eq(idpIdentityLinks.externalDeviceId, devId));
      }
    } else {
      if (devId) conds.push(eq(idpIdentityLinks.externalDeviceId, devId));
      if (userId) conds.push(eq(idpIdentityLinks.externalUserId, userId));
    }
    return this.db
      .select()
      .from(idpIdentityLinks)
      .where(and(...conds));
  }

  /** Applies soft quarantine + killFlows independently for non-compliant posture. */
  async applyPostureQuarantine(
    realmId: string,
    nodeId: string,
    localReason?: string,
  ): Promise<string[]> {
    const doneSteps: string[] = [];
    const wireReason = 'IdP device posture non-compliant';
    const recordedReason = localReason
      ? sanitizeReason(localReason, wireReason)
      : undefined;
    if (
      await this.safeExecute(
        realmId,
        nodeId,
        'idp-posture-action',
        () =>
          this.realmControl.quarantine(
            realmId,
            nodeId,
            { reason: wireReason, notAfter: null },
            WEBHOOK_ACTOR,
          ),
        recordedReason,
      )
    ) {
      doneSteps.push('quarantine');
    }
    if (
      await this.safeExecute(
        realmId,
        nodeId,
        'idp-posture-action',
        () => this.realmControl.killFlows(realmId, nodeId, {}, WEBHOOK_ACTOR),
        recordedReason,
      )
    ) {
      doneSteps.push('kill');
    }
    return doneSteps;
  }

  /** Applies revocation steps independently so an offline killFlows failure never skips rekey. */
  async applyRevocation(
    connector: IdpConnectorRow,
    realmId: string,
    nodeId: string,
    localReason?: string,
  ): Promise<string[]> {
    const doneSteps: string[] = [];
    const wireReason = 'IdP access revoked';
    const recordedReason = localReason
      ? sanitizeReason(localReason, wireReason)
      : undefined;

    if (connector.autoBlockOnRevoke) {
      if (
        await this.safeExecute(
          realmId,
          nodeId,
          'idp-cae-action',
          () =>
            this.realmControl.block(
              realmId,
              nodeId,
              { reason: wireReason, notAfter: null },
              WEBHOOK_ACTOR,
            ),
          recordedReason,
        )
      ) {
        doneSteps.push('block');
      }
    } else if (
      await this.safeExecute(
        realmId,
        nodeId,
        'idp-cae-action',
        () =>
          this.realmControl.quarantine(
            realmId,
            nodeId,
            { reason: wireReason, notAfter: null },
            WEBHOOK_ACTOR,
          ),
        recordedReason,
      )
    ) {
      doneSteps.push('quarantine');
    }

    if (
      await this.safeExecute(
        realmId,
        nodeId,
        'idp-cae-action',
        () => this.realmControl.killFlows(realmId, nodeId, {}, WEBHOOK_ACTOR),
        recordedReason,
      )
    ) {
      doneSteps.push('kill');
    }

    if (
      await this.safeExecute(
        realmId,
        nodeId,
        'idp-cae-action',
        () => this.realmControl.rekey(realmId, nodeId, {}, WEBHOOK_ACTOR),
        recordedReason,
      )
    ) {
      doneSteps.push('rekey');
    }

    if (connector.autoRotateKeysOnRevoke) {
      // RotateBucketKey is local datanode gRPC only (PR 4 decision 2A): record
      // an explicit operator-actionable alert with bucket names and CLI command.
      const buckets = await this.db
        .select({ name: dataBuckets.name })
        .from(dataBuckets)
        .where(eq(dataBuckets.realmId, realmId));
      await this.events.record({
        actor: WEBHOOK_ACTOR,
        realmId,
        nodeId,
        action: 'idp-key-rotation-required',
        outcome: 'done',
        details: {
          connectorId: connector.id,
          buckets: buckets.map((b) => b.name),
          cliHint: buckets.map(
            (b) => `sudo conflux data rotate-key -bucket ${b.name} -reencrypt`,
          ),
        },
        message: 'Revocation completed; local bucket key rotation recommended.',
      });
    }

    return doneSteps;
  }

  private async safeExecute(
    realmId: string,
    nodeId: string | null,
    action: 'idp-posture-action' | 'idp-cae-action' | 'idp-pim-action',
    fn: () => Promise<unknown>,
    localReason?: string,
  ): Promise<boolean> {
    const details = localReason ? { reason: localReason } : {};
    try {
      await fn();
      await this.events.record({
        actor: WEBHOOK_ACTOR,
        realmId,
        nodeId,
        action,
        outcome: 'done',
        details,
        ...(localReason ? { message: localReason } : {}),
      });
      return true;
    } catch (err) {
      const msg = scrubExternalError(err);
      this.logger.warn(`IdP automated ${action} failed for ${realmId}: ${msg}`);
      await this.events.record({
        actor: WEBHOOK_ACTOR,
        realmId,
        nodeId,
        action,
        outcome: 'failed',
        details,
        message: msg,
      });
      return false;
    }
  }
}
