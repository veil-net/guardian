import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import { KeyedTurns } from '../common/turns';
import type { GuardianConfig } from '../config/guardian.config';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  idpConnectors,
  idpIdentityLinks,
  idpPolicyMappings,
  idpRealmSettings,
  nodes,
  realmPolicies,
  realms,
  type IdpConnectorRow,
  type IdpPolicyMappingRow,
} from '../database/schema';
import {
  DATA_OPS,
  type DataAclSpec,
  type DataOpKind,
} from '../data-nodes/data-nodes.dto';
import { DataNodesService } from '../data-nodes/data-nodes.service';
import { PoliciesService } from '../policies/policies.service';
import { ControlEventsService } from '../realm-control/control-events.service';
import { createIdpAdapter } from './idp.adapter';
import {
  toIdpConnectorView,
  toIdpIdentityLinkView,
  toIdpPolicyMappingView,
  toIdpRealmSettingsView,
  type CreateIdpConnectorDto,
  type CreateIdpPolicyMappingDto,
  type IdpConnectorView,
  type IdpIdentityLinkView,
  type IdpPolicyMappingView,
  type IdpRealmSettingsView,
  type UpdateIdpConnectorDto,
  type UpdateIdpPolicyMappingDto,
  type UpdateIdpRealmSettingsDto,
  type UpsertIdpIdentityLinkDto,
} from './idp.dto';
import { scrubExternalError, validateHttpsEndpointUrl } from './idp.url';

const SYSTEM_ACTOR: Actor = {
  subject: 'system:idp',
  username: 'system:idp',
  sourceAddr: null,
};

export interface IdpCompilePreview {
  mappingId: string;
  realmId: string;
  groupName: string;
  targetKind: 'network-rules' | 'data-acl';
  targetKey: string;
  matchedAnchorIds: string[];
  ruleCount: number;
}

@Injectable()
export class IdpService {
  private readonly logger = new Logger(IdpService.name);
  private readonly turns = new KeyedTurns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly config: ConfigService,
    private readonly sealer: SealService,
    private readonly policies: PoliciesService,
    private readonly dataNodes: DataNodesService,
    private readonly events: ControlEventsService,
  ) {}

  /** Whether `GUARDIAN_IDP_CONNECTORS=on`. */
  isEnabled(): boolean {
    return this.config.getOrThrow<GuardianConfig['idpConnectors']>(
      'guardian.idpConnectors',
    );
  }

  assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new ServiceUnavailableException(
        'External IdP connectors are disabled (set GUARDIAN_IDP_CONNECTORS=on to enable).',
      );
    }
  }

  status(): { enabled: boolean; connectorCount: number } {
    return { enabled: this.isEnabled(), connectorCount: 0 };
  }

  async getStatus(): Promise<{
    enabled: boolean;
    connectorCount: number;
    activeLinks: number;
    activeMappings: number;
  }> {
    const enabled = this.isEnabled();
    const [conns, links, maps] = await Promise.all([
      this.db.select({ id: idpConnectors.id }).from(idpConnectors),
      this.db.select({ id: idpIdentityLinks.id }).from(idpIdentityLinks),
      this.db
        .select({ id: idpPolicyMappings.id })
        .from(idpPolicyMappings)
        .where(eq(idpPolicyMappings.enabled, true)),
    ]);
    return {
      enabled,
      connectorCount: conns.length,
      activeLinks: links.length,
      activeMappings: maps.length,
    };
  }

  private validateUrls(input: {
    issuerUrl?: string | null;
    graphBaseUrl?: string | null;
    jwksUrl?: string | null;
  }): void {
    for (const [label, val] of [
      ['issuerUrl', input.issuerUrl],
      ['graphBaseUrl', input.graphBaseUrl],
      ['jwksUrl', input.jwksUrl],
    ] as const) {
      if (val !== undefined && val !== null && val.trim() !== '') {
        const err = validateHttpsEndpointUrl(val, label);
        if (err) throw new BadRequestException(err);
      }
    }
  }

  // --- Connectors -----------------------------------------------------------

  async listConnectors(): Promise<IdpConnectorView[]> {
    const rows = await this.db
      .select()
      .from(idpConnectors)
      .orderBy(idpConnectors.name);
    return rows.map(toIdpConnectorView);
  }

  async getConnectorRow(id: string): Promise<IdpConnectorRow> {
    const [row] = await this.db
      .select()
      .from(idpConnectors)
      .where(eq(idpConnectors.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('IdP connector not found.');
    return row;
  }

  async createConnector(
    dto: CreateIdpConnectorDto,
    actor: Actor,
  ): Promise<IdpConnectorView> {
    this.assertEnabled();
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Connector name is required.');
    this.validateUrls(dto);

    const [dup] = await this.db
      .select({ id: idpConnectors.id })
      .from(idpConnectors)
      .where(eq(idpConnectors.name, name))
      .limit(1);
    if (dup) {
      throw new ConflictException(`IdP connector "${name}" already exists.`);
    }

    const [inserted] = await this.db
      .insert(idpConnectors)
      .values({
        name,
        kind: dto.kind,
        enabled: dto.enabled ?? true,
        issuerUrl: dto.issuerUrl?.trim() || null,
        tenantId: dto.tenantId?.trim() || null,
        graphBaseUrl: dto.graphBaseUrl?.trim() || null,
        jwksUrl: dto.jwksUrl?.trim() || null,
        clientId: dto.clientId?.trim() || null,
        failMode: dto.failMode ?? 'fail-open-offline',
        autoQuarantineOnNonCompliant: dto.autoQuarantineOnNonCompliant ?? true,
        autoBlockOnRevoke: dto.autoBlockOnRevoke ?? false,
        autoRotateKeysOnRevoke: dto.autoRotateKeysOnRevoke ?? false,
        syncIntervalMinutes: dto.syncIntervalMinutes ?? 15,
        createdBySubject: actor.subject,
        createdByUsername: actor.username,
        updatedBySubject: actor.subject,
        updatedByUsername: actor.username,
      })
      .returning();

    const sealedPatch: Partial<typeof idpConnectors.$inferInsert> = {};
    if (dto.clientSecret) {
      sealedPatch.sealedClientSecret = this.sealer.seal(
        Buffer.from(dto.clientSecret, 'utf8'),
        sealedAt(idpConnectors.sealedClientSecret, inserted.id),
      );
    }
    if (dto.webhookSecret) {
      sealedPatch.sealedWebhookSecret = this.sealer.seal(
        Buffer.from(dto.webhookSecret, 'utf8'),
        sealedAt(idpConnectors.sealedWebhookSecret, inserted.id),
      );
    }
    if (dto.scimToken) {
      sealedPatch.sealedScimToken = this.sealer.seal(
        Buffer.from(dto.scimToken, 'utf8'),
        sealedAt(idpConnectors.sealedScimToken, inserted.id),
      );
    }
    let finalRow = inserted;
    if (Object.keys(sealedPatch).length > 0) {
      const [updated] = await this.db
        .update(idpConnectors)
        .set(sealedPatch)
        .where(eq(idpConnectors.id, inserted.id))
        .returning();
      finalRow = updated ?? inserted;
    }

    return toIdpConnectorView(finalRow);
  }

  async updateConnector(
    id: string,
    dto: UpdateIdpConnectorDto,
    actor: Actor,
  ): Promise<IdpConnectorView> {
    this.assertEnabled();
    const existing = await this.getConnectorRow(id);
    this.validateUrls(dto);

    const patch: Partial<typeof idpConnectors.$inferInsert> = {
      updatedBySubject: actor.subject,
      updatedByUsername: actor.username,
      updatedAt: new Date(),
    };
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name)
        throw new BadRequestException('Connector name cannot be empty.');
      if (name !== existing.name) {
        const [dup] = await this.db
          .select({ id: idpConnectors.id })
          .from(idpConnectors)
          .where(eq(idpConnectors.name, name))
          .limit(1);
        if (dup) {
          throw new ConflictException(
            `IdP connector "${name}" already exists.`,
          );
        }
      }
      patch.name = name;
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.issuerUrl !== undefined)
      patch.issuerUrl = dto.issuerUrl?.trim() || null;
    if (dto.tenantId !== undefined)
      patch.tenantId = dto.tenantId?.trim() || null;
    if (dto.graphBaseUrl !== undefined) {
      patch.graphBaseUrl = dto.graphBaseUrl?.trim() || null;
    }
    if (dto.jwksUrl !== undefined) patch.jwksUrl = dto.jwksUrl?.trim() || null;
    if (dto.clientId !== undefined)
      patch.clientId = dto.clientId?.trim() || null;
    if (dto.failMode !== undefined) patch.failMode = dto.failMode;
    if (dto.autoQuarantineOnNonCompliant !== undefined) {
      patch.autoQuarantineOnNonCompliant = dto.autoQuarantineOnNonCompliant;
    }
    if (dto.autoBlockOnRevoke !== undefined) {
      patch.autoBlockOnRevoke = dto.autoBlockOnRevoke;
    }
    if (dto.autoRotateKeysOnRevoke !== undefined) {
      patch.autoRotateKeysOnRevoke = dto.autoRotateKeysOnRevoke;
    }
    if (dto.syncIntervalMinutes !== undefined) {
      patch.syncIntervalMinutes = dto.syncIntervalMinutes;
    }
    if (dto.clientSecret !== undefined) {
      patch.sealedClientSecret = dto.clientSecret
        ? this.sealer.seal(
            Buffer.from(dto.clientSecret, 'utf8'),
            sealedAt(idpConnectors.sealedClientSecret, existing.id),
          )
        : null;
    }
    if (dto.webhookSecret !== undefined) {
      patch.sealedWebhookSecret = dto.webhookSecret
        ? this.sealer.seal(
            Buffer.from(dto.webhookSecret, 'utf8'),
            sealedAt(idpConnectors.sealedWebhookSecret, existing.id),
          )
        : null;
    }
    if (dto.scimToken !== undefined) {
      patch.sealedScimToken = dto.scimToken
        ? this.sealer.seal(
            Buffer.from(dto.scimToken, 'utf8'),
            sealedAt(idpConnectors.sealedScimToken, existing.id),
          )
        : null;
    }

    const [updated] = await this.db
      .update(idpConnectors)
      .set(patch)
      .where(eq(idpConnectors.id, existing.id))
      .returning();
    return toIdpConnectorView(updated ?? existing);
  }

  async deleteConnector(id: string): Promise<{ id: string; deleted: true }> {
    this.assertEnabled();
    const existing = await this.getConnectorRow(id);
    await this.db
      .delete(idpConnectors)
      .where(eq(idpConnectors.id, existing.id));
    return { id: existing.id, deleted: true };
  }

  openSecret(
    row: IdpConnectorRow,
    field: 'sealedClientSecret' | 'sealedWebhookSecret' | 'sealedScimToken',
  ): string | null {
    const sealed = row[field];
    if (!sealed) return null;
    return this.sealer
      .open(sealed, sealedAt(idpConnectors[field], row.id))
      .toString('utf8');
  }

  /** Triggers an asynchronous/on-demand sync for one connector. */
  async syncConnector(
    id: string,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<{
    connector: IdpConnectorView;
    updatedLinks: number;
    error: string | null;
  }> {
    this.assertEnabled();
    return this.turns.run(`sync:${id}`, async () => {
      const row = await this.getConnectorRow(id);
      if (!row.enabled) {
        throw new ConflictException('IdP connector is disabled.');
      }
      const adapter = createIdpAdapter(row.kind);
      const clientSecret = this.openSecret(row, 'sealedClientSecret');
      const result = await adapter.syncIdentities({
        issuerUrl: row.issuerUrl,
        tenantId: row.tenantId,
        graphBaseUrl: row.graphBaseUrl,
        clientId: row.clientId,
        clientSecret,
        syncCursor: row.syncCursor,
      });

      let updatedLinks = 0;
      const now = new Date();
      for (const ident of result.identities) {
        if (!ident.externalUserId && !ident.externalDeviceId) continue;
        const matchConds = [eq(idpIdentityLinks.connectorId, row.id)];
        if (ident.externalUserId) {
          matchConds.push(
            eq(idpIdentityLinks.externalUserId, ident.externalUserId),
          );
        } else if (ident.externalDeviceId) {
          matchConds.push(
            eq(idpIdentityLinks.externalDeviceId, ident.externalDeviceId),
          );
        }
        const matched = await this.db
          .select()
          .from(idpIdentityLinks)
          .where(and(...matchConds));
        for (const link of matched) {
          await this.db
            .update(idpIdentityLinks)
            .set({
              upn: ident.upn ?? link.upn,
              externalDeviceId: ident.externalDeviceId ?? link.externalDeviceId,
              groups: ident.groups,
              postureState: ident.postureState,
              userDisabled: ident.userDisabled,
              lastVerifiedAt: now,
              updatedAt: now,
            })
            .where(eq(idpIdentityLinks.id, link.id));
          updatedLinks++;
        }
      }

      const status =
        result.error && !result.degraded
          ? 'error'
          : result.degraded
            ? 'degraded'
            : 'ok';
      const [updated] = await this.db
        .update(idpConnectors)
        .set({
          syncCursor: result.nextCursor,
          lastSyncAt: now,
          lastSyncStatus: status,
          lastSyncError: result.error ? scrubExternalError(result.error) : null,
          updatedAt: now,
        })
        .where(eq(idpConnectors.id, row.id))
        .returning();

      const realmIds = await this.affectedRealmIds(row.id);
      for (const realmId of realmIds) {
        await this.events.record({
          actor,
          realmId,
          nodeId: null,
          action: 'idp-synced',
          outcome: status === 'error' ? 'failed' : 'done',
          details: {
            connectorId: row.id,
            connectorKind: row.kind,
            updatedLinks,
            status,
          },
          message: result.error,
        });
      }

      return {
        connector: toIdpConnectorView(updated ?? row),
        updatedLinks,
        error: result.error,
      };
    });
  }

  private async affectedRealmIds(connectorId: string): Promise<string[]> {
    const [links, maps] = await Promise.all([
      this.db
        .select({ realmId: idpIdentityLinks.realmId })
        .from(idpIdentityLinks)
        .where(eq(idpIdentityLinks.connectorId, connectorId)),
      this.db
        .select({ realmId: idpPolicyMappings.realmId })
        .from(idpPolicyMappings)
        .where(eq(idpPolicyMappings.connectorId, connectorId)),
    ]);
    return [...new Set([...links, ...maps].map((r) => r.realmId))];
  }

  // --- Identity links -------------------------------------------------------

  async listIdentityLinks(filters?: {
    connectorId?: string;
    realmId?: string;
  }): Promise<IdpIdentityLinkView[]> {
    const conds: SQL[] = [];
    if (filters?.connectorId) {
      conds.push(eq(idpIdentityLinks.connectorId, filters.connectorId));
    }
    if (filters?.realmId) {
      conds.push(eq(idpIdentityLinks.realmId, filters.realmId));
    }
    const rows =
      conds.length > 0
        ? await this.db
            .select()
            .from(idpIdentityLinks)
            .where(and(...conds))
            .orderBy(desc(idpIdentityLinks.updatedAt))
        : await this.db
            .select()
            .from(idpIdentityLinks)
            .orderBy(desc(idpIdentityLinks.updatedAt));
    return rows.map(toIdpIdentityLinkView);
  }

  async upsertIdentityLink(
    dto: UpsertIdpIdentityLinkDto,
  ): Promise<IdpIdentityLinkView> {
    this.assertEnabled();
    await this.getConnectorRow(dto.connectorId);
    const [node] = await this.db
      .select()
      .from(nodes)
      .where(eq(nodes.id, dto.nodeId))
      .limit(1);
    if (!node) throw new NotFoundException('Node not found.');

    const now = new Date();
    const groups = [
      ...new Set((dto.groups ?? []).map((g) => g.trim()).filter(Boolean)),
    ];
    const [row] = await this.db
      .insert(idpIdentityLinks)
      .values({
        connectorId: dto.connectorId,
        realmId: node.realmId,
        nodeId: node.id,
        anchorId: node.anchorId,
        externalUserId: dto.externalUserId?.trim() || null,
        upn: dto.upn?.trim() || null,
        externalDeviceId: dto.externalDeviceId?.trim() || null,
        groups,
        postureState: dto.postureState ?? 'unknown',
        userDisabled: dto.userDisabled ?? false,
        lastVerifiedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [idpIdentityLinks.connectorId, idpIdentityLinks.nodeId],
        set: {
          anchorId: node.anchorId,
          realmId: node.realmId,
          ...(dto.externalUserId !== undefined
            ? { externalUserId: dto.externalUserId?.trim() || null }
            : {}),
          ...(dto.upn !== undefined ? { upn: dto.upn?.trim() || null } : {}),
          ...(dto.externalDeviceId !== undefined
            ? { externalDeviceId: dto.externalDeviceId?.trim() || null }
            : {}),
          ...(dto.groups !== undefined ? { groups } : {}),
          ...(dto.postureState !== undefined
            ? { postureState: dto.postureState }
            : {}),
          ...(dto.userDisabled !== undefined
            ? { userDisabled: dto.userDisabled }
            : {}),
          lastVerifiedAt: now,
          updatedAt: now,
        },
      })
      .returning();

    return toIdpIdentityLinkView(row);
  }

  async deleteIdentityLink(id: string): Promise<{ id: string; deleted: true }> {
    this.assertEnabled();
    const [deleted] = await this.db
      .delete(idpIdentityLinks)
      .where(eq(idpIdentityLinks.id, id))
      .returning({ id: idpIdentityLinks.id });
    if (!deleted) throw new NotFoundException('Identity link not found.');
    return { id: deleted.id, deleted: true };
  }

  // --- Group -> Policy / ACL mappings & compiler ----------------------------

  async listMappings(filters?: {
    connectorId?: string;
    realmId?: string;
  }): Promise<IdpPolicyMappingView[]> {
    const conds: SQL[] = [];
    if (filters?.connectorId) {
      conds.push(eq(idpPolicyMappings.connectorId, filters.connectorId));
    }
    if (filters?.realmId) {
      conds.push(eq(idpPolicyMappings.realmId, filters.realmId));
    }
    const rows =
      conds.length > 0
        ? await this.db
            .select()
            .from(idpPolicyMappings)
            .where(and(...conds))
            .orderBy(idpPolicyMappings.groupName)
        : await this.db
            .select()
            .from(idpPolicyMappings)
            .orderBy(idpPolicyMappings.groupName);
    return rows.map(toIdpPolicyMappingView);
  }

  async createMapping(
    dto: CreateIdpPolicyMappingDto,
    actor: Actor,
  ): Promise<IdpPolicyMappingView> {
    this.assertEnabled();
    await this.getConnectorRow(dto.connectorId);
    const [realm] = await this.db
      .select({ id: realms.id })
      .from(realms)
      .where(eq(realms.id, dto.realmId))
      .limit(1);
    if (!realm) throw new NotFoundException('Realm not found.');

    const groupName = dto.groupName.trim();
    const targetKey = (dto.targetKey ?? '').trim();
    if (!groupName) throw new BadRequestException('groupName is required.');

    const [dup] = await this.db
      .select({ id: idpPolicyMappings.id })
      .from(idpPolicyMappings)
      .where(
        and(
          eq(idpPolicyMappings.connectorId, dto.connectorId),
          eq(idpPolicyMappings.realmId, dto.realmId),
          eq(idpPolicyMappings.groupName, groupName),
          eq(idpPolicyMappings.targetKind, dto.targetKind),
          eq(idpPolicyMappings.targetKey, targetKey),
        ),
      )
      .limit(1);
    if (dup) {
      throw new ConflictException(
        'A policy mapping for this connector, realm, group, and target already exists.',
      );
    }

    const [inserted] = await this.db
      .insert(idpPolicyMappings)
      .values({
        connectorId: dto.connectorId,
        realmId: dto.realmId,
        groupName,
        targetKind: dto.targetKind,
        targetKey,
        enabled: dto.enabled ?? true,
        specTemplate: dto.specTemplate,
        createdBySubject: actor.subject,
        createdByUsername: actor.username,
        updatedBySubject: actor.subject,
        updatedByUsername: actor.username,
      })
      .returning();
    return toIdpPolicyMappingView(inserted);
  }

  async updateMapping(
    id: string,
    dto: UpdateIdpPolicyMappingDto,
    actor: Actor,
  ): Promise<IdpPolicyMappingView> {
    this.assertEnabled();
    const [existing] = await this.db
      .select()
      .from(idpPolicyMappings)
      .where(eq(idpPolicyMappings.id, id))
      .limit(1);
    if (!existing) throw new NotFoundException('Policy mapping not found.');
    const [updated] = await this.db
      .update(idpPolicyMappings)
      .set({
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
        ...(dto.specTemplate !== undefined
          ? { specTemplate: dto.specTemplate }
          : {}),
        updatedBySubject: actor.subject,
        updatedByUsername: actor.username,
        updatedAt: new Date(),
      })
      .where(eq(idpPolicyMappings.id, id))
      .returning();
    return toIdpPolicyMappingView(updated ?? existing);
  }

  async deleteMapping(id: string): Promise<{ id: string; deleted: true }> {
    this.assertEnabled();
    const [deleted] = await this.db
      .delete(idpPolicyMappings)
      .where(eq(idpPolicyMappings.id, id))
      .returning({ id: idpPolicyMappings.id });
    if (!deleted) throw new NotFoundException('Policy mapping not found.');
    return { id: deleted.id, deleted: true };
  }

  private async resolveMappingAnchors(
    mapping: IdpPolicyMappingRow,
  ): Promise<string[]> {
    const links = await this.db
      .select()
      .from(idpIdentityLinks)
      .where(
        and(
          eq(idpIdentityLinks.connectorId, mapping.connectorId),
          eq(idpIdentityLinks.realmId, mapping.realmId),
          eq(idpIdentityLinks.userDisabled, false),
        ),
      );
    const matched = new Set<string>();
    const targetGroup = mapping.groupName.toLowerCase();
    for (const l of links) {
      if (l.postureState === 'non_compliant') continue;
      if (
        Array.isArray(l.groups) &&
        l.groups.some((g) => g.toLowerCase() === targetGroup)
      ) {
        matched.add(l.anchorId);
      }
    }
    return [...matched].sort();
  }

  /**
   * Compiles an IdP group mapping into a dry-run preview or publishes standard
   * `PolicyRules` / `PolicyDataACL` targeting resolved `AnchorID`s only (zero
   * PII leaves Postgres onto `anchor`'s wire).
   */
  async compileMapping(
    id: string,
    actor: Actor,
    dryRun: boolean,
  ): Promise<IdpCompilePreview> {
    this.assertEnabled();
    const [mapping] = await this.db
      .select()
      .from(idpPolicyMappings)
      .where(eq(idpPolicyMappings.id, id))
      .limit(1);
    if (!mapping) throw new NotFoundException('Policy mapping not found.');

    const matchedAnchorIds = await this.resolveMappingAnchors(mapping);
    const tmpl = mapping.specTemplate;

    if (dryRun) {
      return {
        mappingId: mapping.id,
        realmId: mapping.realmId,
        groupName: mapping.groupName,
        targetKind: mapping.targetKind,
        targetKey: mapping.targetKey,
        matchedAnchorIds,
        ruleCount: matchedAnchorIds.length,
      };
    }

    const baseId = `idp-${mapping.id.slice(0, 8)}`;
    const rulePrefix = `${baseId}-`;
    const now = new Date();

    if (mapping.targetKind === 'data-acl') {
      const parsedOps: DataOpKind[] = Array.isArray(tmpl.ops)
        ? tmpl.ops.filter(
            (o): o is DataOpKind =>
              typeof o === 'string' &&
              (DATA_OPS as readonly string[]).includes(o),
          )
        : ['get', 'list'];
      const ops: DataOpKind[] =
        parsedOps.length > 0 ? parsedOps : ['get', 'list'];
      const action: 'allow' | 'deny' =
        tmpl.action === 'deny' ? 'deny' : 'allow';
      const priority =
        typeof tmpl.priority === 'number' && Number.isInteger(tmpl.priority)
          ? tmpl.priority
          : 100;
      const keyPrefix =
        typeof tmpl.keyPrefix === 'string' ? tmpl.keyPrefix : '';

      const compiledRules: DataAclSpec['rules'] = matchedAnchorIds.map(
        (anchorId, i) => ({
          id: `${rulePrefix}${i + 1}`,
          action,
          peerKind: 'id',
          peerId: anchorId,
          ...(keyPrefix ? { keyPrefix } : {}),
          ops,
          priority,
        }),
      );

      const [existing] = await this.db
        .select()
        .from(realmPolicies)
        .where(
          and(
            eq(realmPolicies.realmId, mapping.realmId),
            eq(realmPolicies.kind, 'data-acl'),
            eq(realmPolicies.targetKey, mapping.targetKey),
            inArray(realmPolicies.status, ['active', 'paused']),
          ),
        )
        .limit(1);

      if (existing) {
        const existingSpec = existing.spec as unknown as DataAclSpec;
        const retainedRules = Array.isArray(existingSpec.rules)
          ? existingSpec.rules.filter(
              (r) => typeof r.id !== 'string' || !r.id.startsWith(rulePrefix),
            )
          : [];
        const mergedSpec: DataAclSpec = {
          ...existingSpec,
          id: existingSpec.id || baseId,
          bucket: mapping.targetKey,
          rules: [...retainedRules, ...compiledRules],
        };
        await this.dataNodes.updateAcl(
          mapping.realmId,
          existing.id,
          { spec: mergedSpec },
          actor,
          true,
        );
      } else {
        const spec: DataAclSpec = {
          id: baseId,
          bucket: mapping.targetKey,
          defaultDeny: tmpl.defaultDeny !== false,
          rules: compiledRules,
          residencyTaints: [],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: tmpl.requireJitDekWrap === true,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        };
        const created = await this.dataNodes.createAcl(
          mapping.realmId,
          { name: `IdP mapped ${mapping.targetKey || 'default'} ACL`, spec },
          actor,
          true,
        );
        await this.db
          .update(realmPolicies)
          .set({ sourceIdpRuleId: mapping.id })
          .where(eq(realmPolicies.id, created.id));
      }
    } else {
      const action: 'allow' | 'deny' =
        tmpl.action === 'deny' ? 'deny' : 'allow';
      const dstPrefix =
        typeof tmpl.dstPrefix === 'string' && tmpl.dstPrefix.trim()
          ? tmpl.dstPrefix.trim()
          : typeof tmpl.dstCidr === 'string' && tmpl.dstCidr.trim()
            ? tmpl.dstCidr.trim()
            : '';
      const dstKind: 'prefix' | 'any' = dstPrefix ? 'prefix' : 'any';
      const proto =
        typeof tmpl.proto === 'number' && Number.isInteger(tmpl.proto)
          ? tmpl.proto
          : 6;
      const portMin =
        typeof tmpl.portMin === 'number' && Number.isInteger(tmpl.portMin)
          ? tmpl.portMin
          : typeof tmpl.portStart === 'number' &&
              Number.isInteger(tmpl.portStart)
            ? tmpl.portStart
            : 0;
      const portMax =
        typeof tmpl.portMax === 'number' && Number.isInteger(tmpl.portMax)
          ? tmpl.portMax
          : typeof tmpl.portEnd === 'number' && Number.isInteger(tmpl.portEnd)
            ? tmpl.portEnd
            : portMin;
      const priority =
        typeof tmpl.priority === 'number' && Number.isInteger(tmpl.priority)
          ? tmpl.priority
          : 100;

      const compiledRules = matchedAnchorIds.map((anchorId, i) => ({
        id: `${rulePrefix}${i + 1}`,
        action,
        peerKind: 'id' as const,
        peerId: anchorId,
        dstKind,
        ...(dstKind === 'prefix' ? { dstPrefix } : {}),
        proto,
        portMin,
        portMax,
        priority,
      }));

      const [existing] = await this.db
        .select()
        .from(realmPolicies)
        .where(
          and(
            eq(realmPolicies.realmId, mapping.realmId),
            eq(realmPolicies.kind, 'rules'),
            eq(realmPolicies.targetKey, ''),
            inArray(realmPolicies.status, ['active', 'paused']),
          ),
        )
        .limit(1);

      if (existing) {
        const existingRules = Array.isArray(existing.spec.rules)
          ? (existing.spec.rules as Array<Record<string, unknown>>)
          : [];
        const retainedRules = existingRules.filter(
          (r) => typeof r.id !== 'string' || !r.id.startsWith(rulePrefix),
        );
        const mergedSpec = {
          ...existing.spec,
          rules: [...retainedRules, ...compiledRules],
        };
        await this.policies.update(
          mapping.realmId,
          existing.id,
          { spec: mergedSpec },
          actor,
          true,
          false,
        );
      } else {
        const spec = {
          defaultDeny: tmpl.defaultDeny !== false,
          rules: compiledRules,
        };
        const created = await this.policies.create(
          mapping.realmId,
          {
            kind: 'rules',
            name: `IdP rules (${baseId})`,
            spec,
          },
          actor,
          true,
          false,
        );
        await this.db
          .update(realmPolicies)
          .set({ sourceIdpRuleId: mapping.id })
          .where(eq(realmPolicies.id, created.id));
      }
    }

    await this.db
      .update(idpPolicyMappings)
      .set({
        lastCompiledAt: now,
        lastCompiledCount: matchedAnchorIds.length,
        updatedAt: now,
      })
      .where(eq(idpPolicyMappings.id, mapping.id));

    await this.events.record({
      actor,
      realmId: mapping.realmId,
      nodeId: null,
      action: 'idp-policy-compiled',
      outcome: 'done',
      details: {
        mappingId: mapping.id,
        targetKind: mapping.targetKind,
        targetKey: mapping.targetKey,
        matchedCount: matchedAnchorIds.length,
      },
    });

    return {
      mappingId: mapping.id,
      realmId: mapping.realmId,
      groupName: mapping.groupName,
      targetKind: mapping.targetKind,
      targetKey: mapping.targetKey,
      matchedAnchorIds,
      ruleCount: matchedAnchorIds.length,
    };
  }

  // --- Per-realm renewal & workload identity settings -----------------------

  async getRealmSettings(realmId: string): Promise<IdpRealmSettingsView> {
    const [row] = await this.db
      .select()
      .from(idpRealmSettings)
      .where(eq(idpRealmSettings.realmId, realmId))
      .limit(1);
    return toIdpRealmSettingsView(realmId, row ?? null);
  }

  async updateRealmSettings(
    realmId: string,
    dto: UpdateIdpRealmSettingsDto,
    actor: Actor,
  ): Promise<IdpRealmSettingsView> {
    this.assertEnabled();
    const [realm] = await this.db
      .select({ id: realms.id })
      .from(realms)
      .where(eq(realms.id, realmId))
      .limit(1);
    if (!realm) throw new NotFoundException('Realm not found.');

    for (const [label, val] of [
      ['workloadIssuerUrl', dto.workloadIssuerUrl],
      ['workloadJwksUrl', dto.workloadJwksUrl],
    ] as const) {
      if (val !== undefined && val !== null && val.trim() !== '') {
        const err = validateHttpsEndpointUrl(val, label);
        if (err) throw new BadRequestException(err);
      }
    }

    const now = new Date();
    const [existing] = await this.db
      .select()
      .from(idpRealmSettings)
      .where(eq(idpRealmSettings.realmId, realmId))
      .limit(1);

    const values = {
      realmId,
      credentialLifetimeHours:
        dto.credentialLifetimeHours !== undefined
          ? dto.credentialLifetimeHours
          : (existing?.credentialLifetimeHours ?? null),
      requireCompliantPostureOnRenew:
        dto.requireCompliantPostureOnRenew ??
        existing?.requireCompliantPostureOnRenew ??
        false,
      workloadIdentityEnabled:
        dto.workloadIdentityEnabled ??
        existing?.workloadIdentityEnabled ??
        false,
      workloadIssuerUrl:
        dto.workloadIssuerUrl !== undefined
          ? dto.workloadIssuerUrl?.trim() || null
          : (existing?.workloadIssuerUrl ?? null),
      workloadAudience:
        dto.workloadAudience !== undefined
          ? dto.workloadAudience?.trim() || null
          : (existing?.workloadAudience ?? null),
      workloadJwksUrl:
        dto.workloadJwksUrl !== undefined
          ? dto.workloadJwksUrl?.trim() || null
          : (existing?.workloadJwksUrl ?? null),
      workloadAllowedTaints:
        dto.workloadAllowedTaints !== undefined
          ? [
              ...new Set(
                dto.workloadAllowedTaints.map((t) => t.trim()).filter(Boolean),
              ),
            ]
          : (existing?.workloadAllowedTaints ?? []),
      workloadDefaultRole:
        dto.workloadDefaultRole ?? existing?.workloadDefaultRole ?? 'member',
      updatedBySubject: actor.subject,
      updatedByUsername: actor.username,
      updatedAt: now,
    };

    const [saved] = await this.db
      .insert(idpRealmSettings)
      .values(values)
      .onConflictDoUpdate({
        target: idpRealmSettings.realmId,
        set: values,
      })
      .returning();

    this.logger.log(
      `Updated IdP realm settings for ${realmId} by ${actor.username ?? actor.subject}`,
    );
    return toIdpRealmSettingsView(realmId, saved);
  }
}
