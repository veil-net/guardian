import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';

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

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Handles authenticated inbound SCIM 2.0 updates and IdP webhooks (Intune
 * posture drops, Entra CAE revocations, and PIM JIT ticket transitions).
 */
@Injectable()
export class IdpEventsService {
  private readonly logger = new Logger(IdpEventsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly idp: IdpService,
    private readonly realmControl: RealmControlService,
    private readonly jit: JitService,
    private readonly events: ControlEventsService,
  ) {}

  private async authenticateScim(
    connectorId: string,
    authHeader: string | undefined,
  ): Promise<IdpConnectorRow> {
    this.idp.assertEnabled();
    const row = await this.idp.getConnectorRow(connectorId);
    if (!row.enabled) {
      throw new UnauthorizedException('IdP connector is disabled.');
    }
    const token = this.idp.openSecret(row, 'sealedScimToken');
    if (!token || !authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Invalid SCIM bearer token.');
    }
    const presented = authHeader.slice('Bearer '.length).trim();
    if (!constantTimeEquals(token, presented)) {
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
    if (!externalUserId) {
      throw new BadRequestException(
        'SCIM user payload requires id or externalId.',
      );
    }
    const upn =
      typeof payload.userName === 'string' && payload.userName.trim()
        ? payload.userName.trim()
        : null;
    const disabled = payload.active === false;
    const rawGroups = Array.isArray(payload.groups) ? payload.groups : [];
    const groups = rawGroups
      .map((g) => {
        if (!g || typeof g !== 'object') return '';
        const rec = g as Record<string, unknown>;
        return typeof rec.display === 'string'
          ? rec.display.trim()
          : typeof rec.value === 'string'
            ? rec.value.trim()
            : '';
      })
      .filter(Boolean);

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
      await this.db
        .update(idpIdentityLinks)
        .set({
          upn: upn ?? link.upn,
          groups,
          userDisabled: disabled,
          lastVerifiedAt: now,
          updatedAt: now,
        })
        .where(eq(idpIdentityLinks.id, link.id));

      if (disabled && !link.userDisabled) {
        await this.applyRevocation(
          connector,
          link.realmId,
          link.nodeId,
          'SCIM user deactivated',
        );
        triggeredActions++;
      }
    }
    return { updatedLinks: matched.length, triggeredActions };
  }

  async handleWebhook(
    connectorId: string,
    rawBody: Buffer,
    signatureHeader: string | undefined,
    body: unknown,
  ): Promise<{ handled: number; actions: string[] }> {
    this.idp.assertEnabled();
    const connector = await this.idp.getConnectorRow(connectorId);
    if (!connector.enabled) {
      throw new UnauthorizedException('IdP connector is disabled.');
    }
    const secret = this.idp.openSecret(connector, 'sealedWebhookSecret');
    if (
      !secret ||
      !verifyHmacWebhookSignature(rawBody, secret, signatureHeader)
    ) {
      throw new UnauthorizedException('Invalid webhook signature.');
    }

    const rawEvents = Array.isArray(body)
      ? body
      : body &&
          typeof body === 'object' &&
          Array.isArray((body as { events?: unknown[] }).events)
        ? (body as { events: unknown[] }).events
        : [body];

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
        for (const link of links) {
          await this.db
            .update(idpIdentityLinks)
            .set({ postureState: posture, lastVerifiedAt: now, updatedAt: now })
            .where(eq(idpIdentityLinks.id, link.id));

          if (
            posture === 'non_compliant' &&
            connector.autoQuarantineOnNonCompliant
          ) {
            await this.safeExecute(
              link.realmId,
              link.nodeId,
              'idp-posture-action',
              async () => {
                await this.realmControl.quarantine(
                  link.realmId,
                  link.nodeId,
                  {
                    reason: evt.reason ?? 'IdP device posture non-compliant',
                    notAfter: null,
                  },
                  WEBHOOK_ACTOR,
                );
                await this.realmControl.killFlows(
                  link.realmId,
                  link.nodeId,
                  {},
                  WEBHOOK_ACTOR,
                );
              },
            );
            actions.push(`quarantine+kill:${link.nodeId}`);
          }
        }
      } else if (evt.kind === 'user_disabled' || evt.kind === 'cae_revoked') {
        const links = await this.findTargetLinks(
          connector.id,
          evt.externalUserId,
          evt.externalDeviceId,
        );
        const now = new Date();
        for (const link of links) {
          await this.db
            .update(idpIdentityLinks)
            .set({ userDisabled: true, lastVerifiedAt: now, updatedAt: now })
            .where(eq(idpIdentityLinks.id, link.id));
          await this.applyRevocation(
            connector,
            link.realmId,
            link.nodeId,
            evt.reason ?? `IdP ${evt.kind}`,
          );
          actions.push(
            `${connector.autoBlockOnRevoke ? 'block' : 'quarantine'}+kill+rekey:${link.nodeId}`,
          );
        }
      } else if (
        evt.kind === 'pim_revoked' &&
        typeof evt.ticketId === 'string'
      ) {
        const grants = await this.db
          .select()
          .from(jitGrants)
          .where(
            and(
              eq(jitGrants.externalTicketId, evt.ticketId),
              eq(jitGrants.status, 'active'),
            ),
          );
        for (const g of grants) {
          await this.safeExecute(
            g.realmId,
            g.clientNodeId,
            'idp-pim-action',
            async () => {
              await this.jit.revoke(
                g.realmId,
                g.id,
                { reason: evt.reason ?? 'PIM elevation revoked' },
                WEBHOOK_ACTOR,
              );
            },
          );
          actions.push(`pim-revoke:${g.id}`);
        }
      }
    }

    return { handled: rawEvents.length, actions };
  }

  private async findTargetLinks(
    connectorId: string,
    externalUserId?: string,
    externalDeviceId?: string,
  ) {
    if (externalDeviceId) {
      return this.db
        .select()
        .from(idpIdentityLinks)
        .where(
          and(
            eq(idpIdentityLinks.connectorId, connectorId),
            eq(idpIdentityLinks.externalDeviceId, externalDeviceId),
          ),
        );
    }
    if (externalUserId) {
      return this.db
        .select()
        .from(idpIdentityLinks)
        .where(
          and(
            eq(idpIdentityLinks.connectorId, connectorId),
            eq(idpIdentityLinks.externalUserId, externalUserId),
          ),
        );
    }
    return [];
  }

  private async applyRevocation(
    connector: IdpConnectorRow,
    realmId: string,
    nodeId: string,
    reason: string,
  ): Promise<void> {
    await this.safeExecute(realmId, nodeId, 'idp-cae-action', async () => {
      if (connector.autoBlockOnRevoke) {
        await this.realmControl.block(
          realmId,
          nodeId,
          { reason, notAfter: null },
          WEBHOOK_ACTOR,
        );
      } else {
        await this.realmControl.quarantine(
          realmId,
          nodeId,
          { reason, notAfter: null },
          WEBHOOK_ACTOR,
        );
      }
      await this.realmControl.killFlows(realmId, nodeId, {}, WEBHOOK_ACTOR);
      await this.realmControl.rekey(realmId, nodeId, {}, WEBHOOK_ACTOR);
    });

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
  }

  private async safeExecute(
    realmId: string,
    nodeId: string | null,
    action: 'idp-posture-action' | 'idp-cae-action' | 'idp-pim-action',
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await fn();
      await this.events.record({
        actor: WEBHOOK_ACTOR,
        realmId,
        nodeId,
        action,
        outcome: 'done',
        details: {},
      });
    } catch (err) {
      const msg = scrubExternalError(err);
      this.logger.warn(`IdP automated ${action} failed for ${realmId}: ${msg}`);
      await this.events.record({
        actor: WEBHOOK_ACTOR,
        realmId,
        nodeId,
        action,
        outcome: 'failed',
        details: {},
        message: msg,
      });
    }
  }
}
