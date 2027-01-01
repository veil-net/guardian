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
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import { KeyedTurns } from '../common/turns';
import type { GuardianConfig } from '../config/guardian.config';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  idpConnectors,
  idpIdentityLinks,
  idpPolicyMappings,
  idpRealmSettings,
  nodes,
  realmPolicies,
  realms,
  type IdpConnectorKind,
  type IdpConnectorRow,
  type IdpPolicyMappingRow,
} from '../database/schema';
import {
  DATA_OPS,
  validateBucketName,
  validateKeyPrefix,
  type DataAclSpec,
  type DataOpKind,
} from '../data-nodes/data-nodes.dto';
import { DataNodesService } from '../data-nodes/data-nodes.service';
import { PoliciesService } from '../policies/policies.service';
import { ControlEventsService } from '../realm-control/control-events.service';
import { isValidCidr } from '../realm-control/realm-control.dto';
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
import {
  normalizeGraphBaseUrl,
  scrubExternalError,
  validateHttpsEndpointUrl,
} from './idp.url';

const SYSTEM_ACTOR: Actor = {
  subject: 'system:idp',
  username: 'system:idp',
  sourceAddr: null,
};

const MAX_POLICY_OPTIMISTIC_RETRIES = 3;

type PolicyRulePlan<R> =
  { action: 'noop' } | { action: 'delete' } | { action: 'update'; rules: R[] };

function isAllIdpOwned(
  sourceIdpRuleId: string | null,
  mappingId: string,
  origRules: readonly { id?: unknown }[],
): boolean {
  return (
    sourceIdpRuleId === mappingId ||
    (origRules.length > 0 &&
      origRules.every(
        (r) => typeof r.id === 'string' && r.id.startsWith('idp-'),
      ))
  );
}

/** Pure planner for removing a mapping's prefixed rules from an existing policy. */
export function planMappingRuleRemoval<R extends { id?: unknown }>(input: {
  origRules: readonly R[];
  rulePrefix: string;
  defaultDeny: boolean;
  sourceIdpRuleId: string | null;
  mappingId: string;
  policyLabel: string;
}): PolicyRulePlan<R> {
  const retained = input.origRules.filter(
    (r) => typeof r.id !== 'string' || !r.id.startsWith(input.rulePrefix),
  );
  if (retained.length === input.origRules.length) {
    return { action: 'noop' };
  }
  if (retained.length === 0 && input.defaultDeny) {
    if (
      !isAllIdpOwned(input.sourceIdpRuleId, input.mappingId, input.origRules)
    ) {
      throw new ConflictException(
        `Cannot delete mapping: target default-deny ${input.policyLabel} would be left empty.`,
      );
    }
    return { action: 'delete' };
  }
  if (retained.length === 0 && input.sourceIdpRuleId === input.mappingId) {
    return { action: 'delete' };
  }
  return { action: 'update', rules: retained };
}

/** Pure planner for merging newly compiled mapping rules into an existing policy. */
export function planMappingRuleMerge<R extends { id?: unknown }>(input: {
  origRules: readonly R[];
  compiledRules: readonly R[];
  rulePrefix: string;
  defaultDeny: boolean;
  sourceIdpRuleId: string | null;
  mappingId: string;
  policyLabel: string;
}): PolicyRulePlan<R> {
  const retained = input.origRules.filter(
    (r) => typeof r.id !== 'string' || !r.id.startsWith(input.rulePrefix),
  );
  if (
    retained.length === input.origRules.length &&
    input.compiledRules.length === 0
  ) {
    return { action: 'noop' };
  }
  const merged = [...retained, ...input.compiledRules];
  if (merged.length === 0 && input.defaultDeny) {
    if (
      !isAllIdpOwned(input.sourceIdpRuleId, input.mappingId, input.origRules)
    ) {
      throw new ConflictException(
        `Cannot compile mapping: target default-deny ${input.policyLabel} would be left empty.`,
      );
    }
    return { action: 'delete' };
  }
  return { action: 'update', rules: merged };
}

function mappingPolicyKind(
  targetKind: 'network-rules' | 'data-acl',
): 'data-acl' | 'rules' {
  return targetKind === 'data-acl' ? 'data-acl' : 'rules';
}

function mappingLockKey(
  realmId: string,
  targetKind: 'network-rules' | 'data-acl',
  targetKey: string,
): string {
  return `${realmId}:${mappingPolicyKind(targetKind)}:${targetKey}`;
}

export interface IdpCompilePreview {
  mappingId: string;
  realmId: string;
  groupName: string;
  targetKind: 'network-rules' | 'data-acl';
  targetKey: string;
  matchedAnchorIds: string[];
  ruleCount: number;
}

export interface IdpSyncTransition {
  realmId: string;
  nodeId: string;
  kind: 'user_disabled' | 'non_compliant';
}

function validateMappingTemplate(
  targetKind: 'network-rules' | 'data-acl',
  tmpl: Record<string, unknown>,
): {
  action: 'allow' | 'deny';
  priority: number;
  ops?: DataOpKind[];
  keyPrefix?: string;
  dstPrefix?: string;
  proto?: number;
  portMin?: number;
  portMax?: number;
  defaultDeny: boolean;
  requireJitDekWrap: boolean;
} {
  if (!tmpl || typeof tmpl !== 'object' || Array.isArray(tmpl)) {
    throw new BadRequestException('specTemplate must be an object.');
  }
  if (tmpl.action !== 'allow' && tmpl.action !== 'deny') {
    throw new BadRequestException(
      'specTemplate.action must be explicitly "allow" or "deny".',
    );
  }
  const priority = tmpl.priority === undefined ? 100 : tmpl.priority;
  if (
    typeof priority !== 'number' ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > 65_535
  ) {
    throw new BadRequestException(
      'specTemplate.priority must be an integer 0..65535.',
    );
  }
  if (tmpl.defaultDeny !== undefined && typeof tmpl.defaultDeny !== 'boolean') {
    throw new BadRequestException('specTemplate.defaultDeny must be boolean.');
  }
  const defaultDeny = tmpl.defaultDeny !== false;

  if (targetKind === 'data-acl') {
    if (!Array.isArray(tmpl.ops) || tmpl.ops.length === 0) {
      throw new BadRequestException(
        'specTemplate.ops must be a non-empty array of data operations.',
      );
    }
    const invalidOp: unknown = tmpl.ops.find(
      (o) =>
        typeof o !== 'string' || !(DATA_OPS as readonly string[]).includes(o),
    );
    if (invalidOp !== undefined) {
      const label =
        typeof invalidOp === 'string' ? invalidOp : typeof invalidOp;
      throw new BadRequestException(
        `Invalid data operation "${label}" in specTemplate.ops.`,
      );
    }
    if (tmpl.keyPrefix !== undefined && typeof tmpl.keyPrefix !== 'string') {
      throw new BadRequestException('specTemplate.keyPrefix must be a string.');
    }
    const keyPrefix =
      typeof tmpl.keyPrefix === 'string' ? tmpl.keyPrefix.trim() : '';
    if (keyPrefix) {
      const err = validateKeyPrefix(keyPrefix, false);
      if (err) throw new BadRequestException(err);
    }
    if (
      tmpl.requireJitDekWrap !== undefined &&
      typeof tmpl.requireJitDekWrap !== 'boolean'
    ) {
      throw new BadRequestException(
        'specTemplate.requireJitDekWrap must be boolean.',
      );
    }
    return {
      action: tmpl.action,
      priority,
      ops: [...new Set(tmpl.ops as DataOpKind[])],
      keyPrefix,
      defaultDeny,
      requireJitDekWrap: tmpl.requireJitDekWrap === true,
    };
  }

  if (tmpl.dstCidr !== undefined) {
    throw new BadRequestException(
      'specTemplate.dstCidr is not supported; use dstPrefix.',
    );
  }
  if (tmpl.dstPrefix !== undefined && typeof tmpl.dstPrefix !== 'string') {
    throw new BadRequestException('specTemplate.dstPrefix must be a string.');
  }
  const rawDst =
    typeof tmpl.dstPrefix === 'string' ? tmpl.dstPrefix.trim() : '';
  if (rawDst && !isValidCidr(rawDst)) {
    throw new BadRequestException(
      'specTemplate.dstPrefix must be a valid CIDR.',
    );
  }
  const proto = tmpl.proto === undefined ? 6 : tmpl.proto;
  if (
    typeof proto !== 'number' ||
    !Number.isInteger(proto) ||
    proto < 0 ||
    proto > 255
  ) {
    throw new BadRequestException('specTemplate.proto must be 0..255.');
  }
  const portMin =
    tmpl.portMin !== undefined
      ? tmpl.portMin
      : tmpl.portStart !== undefined
        ? tmpl.portStart
        : 0;
  const portMax =
    tmpl.portMax !== undefined
      ? tmpl.portMax
      : tmpl.portEnd !== undefined
        ? tmpl.portEnd
        : portMin;
  if (
    typeof portMin !== 'number' ||
    typeof portMax !== 'number' ||
    !Number.isInteger(portMin) ||
    !Number.isInteger(portMax) ||
    !(
      (portMin === 0 && portMax === 0) ||
      (portMin >= 1 && portMax >= portMin && portMax <= 65_535)
    )
  ) {
    throw new BadRequestException(
      'specTemplate.portMin/portMax must be 0..0 or 1..65535.',
    );
  }
  return {
    action: tmpl.action,
    priority,
    dstPrefix: rawDst,
    proto,
    portMin,
    portMax,
    defaultDeny,
    requireJitDekWrap: false,
  };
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

  async getStatus(): Promise<{
    enabled: boolean;
    connectorCount: number;
    activeLinks: number;
    activeMappings: number;
  }> {
    if (!this.isEnabled()) {
      return {
        enabled: false,
        connectorCount: 0,
        activeLinks: 0,
        activeMappings: 0,
      };
    }
    const [[conns], [links], [maps]] = await Promise.all([
      this.db.select({ n: count() }).from(idpConnectors),
      this.db.select({ n: count() }).from(idpIdentityLinks),
      this.db
        .select({ n: count() })
        .from(idpPolicyMappings)
        .where(eq(idpPolicyMappings.enabled, true)),
    ]);
    return {
      enabled: true,
      connectorCount: Number(conns?.n ?? 0),
      activeLinks: Number(links?.n ?? 0),
      activeMappings: Number(maps?.n ?? 0),
    };
  }

  private validateUrls(
    kind: IdpConnectorKind,
    input: {
      issuerUrl?: string | null;
      graphBaseUrl?: string | null;
      jwksUrl?: string | null;
    },
  ): void {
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
    if (
      kind === 'entra' &&
      input.graphBaseUrl !== undefined &&
      input.graphBaseUrl !== null &&
      input.graphBaseUrl.trim() !== ''
    ) {
      if (!normalizeGraphBaseUrl(input.graphBaseUrl)) {
        throw new BadRequestException(
          'Entra graphBaseUrl must be an allowlisted Microsoft Graph origin.',
        );
      }
    }
    if (
      kind === 'oidc' &&
      input.issuerUrl !== undefined &&
      input.issuerUrl !== null &&
      input.issuerUrl.trim() !== ''
    ) {
      const wellKnown = `${input.issuerUrl.trim().replace(/\/+$/, '')}/.well-known/openid-configuration`;
      if (wellKnown.length > 512) {
        throw new BadRequestException(
          'OIDC issuerUrl discovery endpoint exceeds 512 characters.',
        );
      }
    }
  }

  // --- Connectors -----------------------------------------------------------

  async listConnectors(): Promise<IdpConnectorView[]> {
    this.assertEnabled();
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
    this.validateUrls(dto.kind, dto);

    try {
      const id = randomUUID();
      const [saved] = await this.db
        .insert(idpConnectors)
        .values({
          id,
          name,
          kind: dto.kind,
          enabled: dto.enabled ?? true,
          issuerUrl: dto.issuerUrl?.trim() || null,
          tenantId: dto.tenantId?.trim() || null,
          graphBaseUrl: dto.graphBaseUrl?.trim() || null,
          jwksUrl: dto.jwksUrl?.trim() || null,
          clientId: dto.clientId?.trim() || null,
          sealedClientSecret: dto.clientSecret
            ? this.sealer.seal(
                Buffer.from(dto.clientSecret, 'utf8'),
                sealedAt(idpConnectors.sealedClientSecret, id),
              )
            : null,
          sealedWebhookSecret: dto.webhookSecret
            ? this.sealer.seal(
                Buffer.from(dto.webhookSecret, 'utf8'),
                sealedAt(idpConnectors.sealedWebhookSecret, id),
              )
            : null,
          sealedScimToken: dto.scimToken
            ? this.sealer.seal(
                Buffer.from(dto.scimToken, 'utf8'),
                sealedAt(idpConnectors.sealedScimToken, id),
              )
            : null,
          failMode: dto.failMode ?? 'fail-open-offline',
          autoQuarantineOnNonCompliant:
            dto.autoQuarantineOnNonCompliant ?? true,
          autoBlockOnRevoke: dto.autoBlockOnRevoke ?? false,
          autoRotateKeysOnRevoke: dto.autoRotateKeysOnRevoke ?? false,
          syncIntervalMinutes: dto.syncIntervalMinutes ?? 15,
          createdBySubject: actor.subject,
          createdByUsername: actor.username,
          updatedBySubject: actor.subject,
          updatedByUsername: actor.username,
        })
        .returning();
      return toIdpConnectorView(saved);
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new ConflictException(`IdP connector "${name}" already exists.`);
      }
      throw err;
    }
  }

  async updateConnector(
    id: string,
    dto: UpdateIdpConnectorDto,
    actor: Actor,
  ): Promise<IdpConnectorView> {
    this.assertEnabled();
    const existing = await this.getConnectorRow(id);
    this.validateUrls(existing.kind, dto);

    const patch: Partial<typeof idpConnectors.$inferInsert> = {
      updatedBySubject: actor.subject,
      updatedByUsername: actor.username,
      updatedAt: new Date(),
    };
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) {
        throw new BadRequestException('Connector name cannot be empty.');
      }
      patch.name = name;
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.issuerUrl !== undefined) {
      patch.issuerUrl = dto.issuerUrl?.trim() || null;
    }
    if (dto.tenantId !== undefined) {
      patch.tenantId = dto.tenantId?.trim() || null;
    }
    if (dto.graphBaseUrl !== undefined) {
      patch.graphBaseUrl = dto.graphBaseUrl?.trim() || null;
    }
    if (dto.jwksUrl !== undefined) patch.jwksUrl = dto.jwksUrl?.trim() || null;
    if (dto.clientId !== undefined) {
      patch.clientId = dto.clientId?.trim() || null;
    }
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

    try {
      const [updated] = await this.db
        .update(idpConnectors)
        .set(patch)
        .where(eq(idpConnectors.id, existing.id))
        .returning();
      return toIdpConnectorView(updated ?? existing);
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new ConflictException(
          `IdP connector "${patch.name ?? existing.name}" already exists.`,
        );
      }
      throw err;
    }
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

  /** Triggers an on-demand sync for one connector and returns revocation/posture transitions. */
  async syncConnector(
    id: string,
    actor: Actor = SYSTEM_ACTOR,
    enforce?: (
      transition: IdpSyncTransition,
      connector: IdpConnectorRow,
    ) => Promise<boolean>,
  ): Promise<{
    connector: IdpConnectorView;
    updatedLinks: number;
    error: string | null;
    transitions: IdpSyncTransition[];
    connectorRow: IdpConnectorRow;
  }> {
    this.assertEnabled();
    return this.turns.run(`sync:${id}`, async () => {
      const row = await this.getConnectorRow(id);
      if (!row.enabled) {
        throw new ConflictException('IdP connector is disabled.');
      }
      const adapter = createIdpAdapter(row.kind);
      let clientSecret: string | null = null;
      let secretErr: string | null = null;
      try {
        clientSecret = this.openSecret(row, 'sealedClientSecret');
      } catch (err) {
        secretErr = `Failed to unseal client secret: ${scrubExternalError(err)}`;
      }
      const result = secretErr
        ? {
            identities: [],
            nextCursor: row.syncCursor,
            degraded: false,
            error: secretErr,
          }
        : await adapter.syncIdentities({
            issuerUrl: row.issuerUrl,
            tenantId: row.tenantId,
            graphBaseUrl: row.graphBaseUrl,
            clientId: row.clientId,
            clientSecret,
            syncCursor: row.syncCursor,
          });

      let updatedLinks = 0;
      let enforcementFailed = false;
      const enforcementErrors: string[] = [];
      const attemptedLinkIds = new Set<string>();
      const transitions: IdpSyncTransition[] = [];
      const now = new Date();
      const dispatchTransition = async (
        link: { realmId: string; nodeId: string },
        kind: IdpSyncTransition['kind'],
      ): Promise<boolean> => {
        const tr: IdpSyncTransition = {
          realmId: link.realmId,
          nodeId: link.nodeId,
          kind,
        };
        transitions.push(tr);
        if (!enforce) return false;
        let ok = false;
        try {
          ok = await enforce(tr, row);
        } catch (err) {
          const msg = scrubExternalError(err);
          enforcementErrors.push(`${tr.nodeId}: ${msg}`);
          this.logger.warn(
            `IdP sync enforcement failed for ${tr.nodeId} (${tr.kind}): ${msg}`,
          );
        }
        if (!ok) enforcementFailed = true;
        return !ok;
      };
      const staleRevClear = sql<boolean>`CASE WHEN ${idpIdentityLinks.userDisabled} THEN ${idpIdentityLinks.revocationEnforcementPending} ELSE false END`;
      const stalePostureClear = sql<boolean>`CASE WHEN ${idpIdentityLinks.postureState} = 'non_compliant' THEN ${idpIdentityLinks.postureEnforcementPending} ELSE false END`;
      const mirrorPostureClearAfterRev = sql<boolean>`CASE WHEN ${idpIdentityLinks.userDisabled} THEN false ELSE ${idpIdentityLinks.postureEnforcementPending} END`;
      const mirrorPostureClearFromSnapshot = sql<boolean>`CASE WHEN ${idpIdentityLinks.userDisabled} AND NOT ${idpIdentityLinks.revocationEnforcementPending} THEN false ELSE ${idpIdentityLinks.postureEnforcementPending} END`;
      const mirrorPostureSetFromSnapshot = sql<boolean>`CASE WHEN ${idpIdentityLinks.userDisabled} AND NOT ${idpIdentityLinks.revocationEnforcementPending} THEN false ELSE true END`;
      const mirrorPostureSetAfterRev = sql<boolean>`CASE WHEN ${idpIdentityLinks.userDisabled} THEN false WHEN ${idpIdentityLinks.postureState} = 'non_compliant' THEN ${idpIdentityLinks.postureEnforcementPending} ELSE true END`;
      const postureFailGuard = sql<boolean>`CASE WHEN ${idpIdentityLinks.postureState} = 'non_compliant' THEN true ELSE false END`;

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
          attemptedLinkIds.add(link.id);
          const nextPosture = result.degraded
            ? link.postureState
            : ident.postureState;
          const nextDeviceId = result.degraded
            ? link.externalDeviceId
            : (ident.externalDeviceId ?? link.externalDeviceId);
          const nextGroups =
            ident.groups !== undefined
              ? [...new Set(ident.groups)]
              : link.groups;
          const nextDisabled = ident.userDisabled ?? link.userDisabled;

          let nextRevocationPending = nextDisabled
            ? link.revocationEnforcementPending
            : false;
          let nextPosturePending =
            nextPosture === 'non_compliant' && row.autoQuarantineOnNonCompliant
              ? link.postureEnforcementPending
              : false;

          const revDispatched =
            nextDisabled &&
            (!link.userDisabled || link.revocationEnforcementPending);
          if (revDispatched) {
            nextRevocationPending = await dispatchTransition(
              link,
              'user_disabled',
            );
          }

          const postureTransitionNeeded =
            nextPosture === 'non_compliant' &&
            row.autoQuarantineOnNonCompliant &&
            (link.postureState !== 'non_compliant' ||
              link.postureEnforcementPending);
          const postureDispatched = postureTransitionNeeded && !nextDisabled;
          if (postureTransitionNeeded) {
            nextPosturePending = nextDisabled
              ? nextRevocationPending
              : await dispatchTransition(link, 'non_compliant');
          }

          const settingDisabledTrue =
            ident.userDisabled === true && !link.userDisabled;

          const revPatch: {
            userDisabled?: boolean;
            revocationEnforcementPending?:
              boolean | SQL<boolean> | typeof idpIdentityLinks.userDisabled;
          } =
            ident.userDisabled !== undefined &&
            ident.userDisabled !== link.userDisabled
              ? {
                  userDisabled: nextDisabled,
                  revocationEnforcementPending: nextRevocationPending,
                }
              : revDispatched
                ? {
                    revocationEnforcementPending: nextRevocationPending
                      ? idpIdentityLinks.userDisabled
                      : false,
                  }
                : link.revocationEnforcementPending && !nextDisabled
                  ? { revocationEnforcementPending: staleRevClear }
                  : {};

          const posturePatch: {
            postureState?: typeof nextPosture;
            postureEnforcementPending?: boolean | SQL<boolean>;
          } =
            !result.degraded && ident.postureState !== link.postureState
              ? {
                  postureState: nextPosture,
                  postureEnforcementPending:
                    nextPosture === 'non_compliant' &&
                    row.autoQuarantineOnNonCompliant &&
                    nextDisabled &&
                    !revDispatched
                      ? mirrorPostureSetFromSnapshot
                      : nextPosture === 'non_compliant' &&
                          row.autoQuarantineOnNonCompliant &&
                          nextDisabled &&
                          revDispatched &&
                          !nextRevocationPending
                        ? settingDisabledTrue
                          ? false
                          : mirrorPostureSetAfterRev
                        : nextPosturePending,
                }
              : postureDispatched
                ? {
                    postureEnforcementPending: nextPosturePending
                      ? postureFailGuard
                      : false,
                  }
                : link.postureEnforcementPending && !nextPosturePending
                  ? {
                      postureEnforcementPending:
                        nextPosture === 'non_compliant' &&
                        row.autoQuarantineOnNonCompliant &&
                        nextDisabled
                          ? revDispatched
                            ? settingDisabledTrue
                              ? false
                              : mirrorPostureClearAfterRev
                            : mirrorPostureClearFromSnapshot
                          : !row.autoQuarantineOnNonCompliant
                            ? false
                            : stalePostureClear,
                    }
                  : {};

          await this.db
            .update(idpIdentityLinks)
            .set({
              upn: ident.upn ?? link.upn,
              externalDeviceId: nextDeviceId,
              groups: nextGroups,
              ...revPatch,
              ...posturePatch,
              lastVerifiedAt: now,
              updatedAt: now,
            })
            .where(eq(idpIdentityLinks.id, link.id));
          updatedLinks++;
        }
      }

      // Retry any links left pending by earlier webhook/SCIM/upsert/sync passes
      // even when this sync delta contains no matching identities (e.g. SCIM or
      // empty delta).
      const pendingLinks = await this.db
        .select()
        .from(idpIdentityLinks)
        .where(
          and(
            eq(idpIdentityLinks.connectorId, row.id),
            or(
              eq(idpIdentityLinks.revocationEnforcementPending, true),
              eq(idpIdentityLinks.postureEnforcementPending, true),
            ),
          ),
        );
      for (const link of pendingLinks) {
        if (attemptedLinkIds.has(link.id)) continue;
        let nextRevocationPending = link.revocationEnforcementPending;
        let nextPosturePending = link.postureEnforcementPending;
        const revDispatched =
          link.revocationEnforcementPending && link.userDisabled;
        const postureDispatched =
          link.postureEnforcementPending &&
          link.postureState === 'non_compliant' &&
          row.autoQuarantineOnNonCompliant &&
          !link.userDisabled;

        if (link.revocationEnforcementPending) {
          nextRevocationPending = link.userDisabled
            ? await dispatchTransition(link, 'user_disabled')
            : false;
        }

        if (link.postureEnforcementPending) {
          nextPosturePending =
            link.postureState === 'non_compliant' &&
            row.autoQuarantineOnNonCompliant
              ? link.userDisabled
                ? nextRevocationPending
                : await dispatchTransition(link, 'non_compliant')
              : false;
        }

        const revChanged =
          nextRevocationPending !== link.revocationEnforcementPending;
        const postureChanged =
          nextPosturePending !== link.postureEnforcementPending;
        if (revChanged || postureChanged) {
          await this.db
            .update(idpIdentityLinks)
            .set({
              ...(revChanged
                ? {
                    revocationEnforcementPending: revDispatched
                      ? false
                      : staleRevClear,
                  }
                : {}),
              ...(postureChanged
                ? {
                    postureEnforcementPending: postureDispatched
                      ? false
                      : link.postureState === 'non_compliant' &&
                          row.autoQuarantineOnNonCompliant &&
                          link.userDisabled
                        ? revDispatched
                          ? mirrorPostureClearAfterRev
                          : mirrorPostureClearFromSnapshot
                        : !row.autoQuarantineOnNonCompliant
                          ? false
                          : stalePostureClear,
                  }
                : {}),
              updatedAt: now,
            })
            .where(eq(idpIdentityLinks.id, link.id));
          updatedLinks++;
        }
      }

      const syncError =
        result.error ??
        (enforcementErrors.length > 0
          ? `One or more revocation or posture enforcement actions failed; will retry on next sync (${enforcementErrors.join('; ')}).`
          : enforcementFailed
            ? 'One or more revocation or posture enforcement actions failed; will retry on next sync.'
            : null);
      const status =
        result.error && !result.degraded
          ? 'error'
          : result.degraded || enforcementFailed
            ? 'degraded'
            : 'ok';
      const [updated] = await this.db
        .update(idpConnectors)
        .set({
          syncCursor: enforcementFailed ? row.syncCursor : result.nextCursor,
          lastSyncAt: now,
          lastSyncStatus: status,
          lastSyncError: syncError ? scrubExternalError(syncError) : null,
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
          message: syncError,
        });
      }

      return {
        connector: toIdpConnectorView(updated ?? row),
        updatedLinks,
        error: syncError,
        transitions,
        connectorRow: updated ?? row,
      };
    });
  }

  async affectedRealmIds(connectorId: string): Promise<string[]> {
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
    this.assertEnabled();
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
    const connector = await this.getConnectorRow(dto.connectorId);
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
    const insertPosture = dto.postureState ?? 'unknown';
    const insertDisabled = dto.userDisabled ?? false;
    // Compute pending flags atomically in onConflictDoUpdate against the
    // row-locked target tuple: set true on transition into disabled or
    // non_compliant (when autoQuarantineOnNonCompliant is enabled), preserve
    // the existing flag when the state is unchanged, and clear on recovery.
    const nextRevocationPending =
      dto.userDisabled === undefined
        ? undefined
        : dto.userDisabled
          ? sql<boolean>`CASE WHEN ${idpIdentityLinks.userDisabled} THEN ${idpIdentityLinks.revocationEnforcementPending} ELSE true END`
          : false;
    const nextPosturePending =
      dto.postureState === undefined
        ? undefined
        : dto.postureState === 'non_compliant'
          ? connector.autoQuarantineOnNonCompliant
            ? sql<boolean>`CASE WHEN ${idpIdentityLinks.postureState} = 'non_compliant' THEN ${idpIdentityLinks.postureEnforcementPending} ELSE true END`
            : false
          : false;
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
        postureState: insertPosture,
        userDisabled: insertDisabled,
        revocationEnforcementPending: insertDisabled,
        postureEnforcementPending:
          insertPosture === 'non_compliant' &&
          connector.autoQuarantineOnNonCompliant,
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
            ? {
                postureState: dto.postureState,
                postureEnforcementPending: nextPosturePending,
              }
            : {}),
          ...(dto.userDisabled !== undefined
            ? {
                userDisabled: dto.userDisabled,
                revocationEnforcementPending: nextRevocationPending,
              }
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
    this.assertEnabled();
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

    const groupName = dto.groupName.trim().toLowerCase();
    const targetKey = (dto.targetKey ?? '').trim();
    if (!groupName) throw new BadRequestException('groupName is required.');
    if (dto.targetKind === 'network-rules' && targetKey !== '') {
      throw new BadRequestException(
        'targetKey must be empty for realm-wide network-rules mappings.',
      );
    }
    if (dto.targetKind === 'data-acl' && targetKey !== '') {
      const bucketErr = validateBucketName(targetKey);
      if (bucketErr) throw new BadRequestException(bucketErr);
    }
    validateMappingTemplate(dto.targetKind, dto.specTemplate);

    try {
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
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new ConflictException(
          'A policy mapping for this connector, realm, group, and target already exists.',
        );
      }
      throw err;
    }
  }

  private async withOptimisticPolicyRetry<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        const isConcurrentConflict =
          err instanceof ConflictException &&
          (err.message.includes('changed concurrently') ||
            err.message.includes('published concurrently') ||
            err.message.includes('already exists'));
        if (attempt >= MAX_POLICY_OPTIMISTIC_RETRIES || !isConcurrentConflict) {
          throw err;
        }
      }
    }
  }

  async updateMapping(
    id: string,
    dto: UpdateIdpPolicyMappingDto,
    actor: Actor,
  ): Promise<IdpPolicyMappingView> {
    this.assertEnabled();
    const [peek] = await this.db
      .select()
      .from(idpPolicyMappings)
      .where(eq(idpPolicyMappings.id, id))
      .limit(1);
    if (!peek) throw new NotFoundException('Policy mapping not found.');
    const lockKey = mappingLockKey(
      peek.realmId,
      peek.targetKind,
      peek.targetKey,
    );
    return this.turns.run(lockKey, async () => {
      const [existing] = await this.db
        .select()
        .from(idpPolicyMappings)
        .where(eq(idpPolicyMappings.id, id))
        .limit(1);
      if (!existing) throw new NotFoundException('Policy mapping not found.');
      if (dto.specTemplate !== undefined) {
        validateMappingTemplate(existing.targetKind, dto.specTemplate);
      }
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
    });
  }

  async deleteMapping(
    id: string,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<{ id: string; deleted: true }> {
    this.assertEnabled();
    const [mapping] = await this.db
      .select()
      .from(idpPolicyMappings)
      .where(eq(idpPolicyMappings.id, id))
      .limit(1);
    if (!mapping) throw new NotFoundException('Policy mapping not found.');

    const rulePrefix = `idp-${mapping.id.slice(0, 8).toLowerCase()}-`;
    const policyKind = mappingPolicyKind(mapping.targetKind);
    const lockKey = mappingLockKey(
      mapping.realmId,
      mapping.targetKind,
      mapping.targetKey,
    );
    return this.turns.run(lockKey, async () => {
      const { existing, clearPointer } = await this.withOptimisticPolicyRetry(
        async () => {
          const [current] = await this.db
            .select()
            .from(realmPolicies)
            .where(
              and(
                eq(realmPolicies.realmId, mapping.realmId),
                eq(realmPolicies.kind, policyKind),
                eq(realmPolicies.targetKey, mapping.targetKey),
                inArray(realmPolicies.status, ['active', 'paused']),
              ),
            )
            .limit(1);
          if (!current) {
            return { existing: undefined, clearPointer: false };
          }
          if (current.status === 'paused') {
            throw new ConflictException(
              'Cannot delete mapping while its target policy is paused; resume or remove the policy first.',
            );
          }
          const expectedUpdatedAt =
            current.updatedAt instanceof Date ? current.updatedAt : undefined;
          let planAction: 'noop' | 'update' | 'delete';
          if (mapping.targetKind === 'data-acl') {
            const spec = current.spec as unknown as DataAclSpec;
            const orig = Array.isArray(spec.rules) ? spec.rules : [];
            const plan = planMappingRuleRemoval({
              origRules: orig,
              rulePrefix,
              defaultDeny: spec.defaultDeny !== false,
              sourceIdpRuleId: current.sourceIdpRuleId,
              mappingId: mapping.id,
              policyLabel: 'data ACL',
            });
            planAction = plan.action;
            if (plan.action === 'delete') {
              await this.dataNodes.deleteAcl(
                mapping.realmId,
                current.id,
                actor,
                expectedUpdatedAt,
              );
            } else if (plan.action === 'update') {
              await this.dataNodes.updateAcl(
                mapping.realmId,
                current.id,
                { spec: { ...spec, rules: plan.rules } },
                actor,
                true,
                expectedUpdatedAt,
              );
            }
          } else {
            const orig = Array.isArray(current.spec.rules)
              ? (current.spec.rules as Array<Record<string, unknown>>)
              : [];
            const plan = planMappingRuleRemoval({
              origRules: orig,
              rulePrefix,
              defaultDeny: current.spec.defaultDeny !== false,
              sourceIdpRuleId: current.sourceIdpRuleId,
              mappingId: mapping.id,
              policyLabel: 'network rules policy',
            });
            planAction = plan.action;
            if (plan.action === 'delete') {
              await this.policies.remove(
                mapping.realmId,
                current.id,
                actor,
                true,
                expectedUpdatedAt,
              );
            } else if (plan.action === 'update') {
              await this.policies.update(
                mapping.realmId,
                current.id,
                { spec: { ...current.spec, rules: plan.rules } },
                actor,
                true,
                false,
                expectedUpdatedAt,
              );
            }
          }
          // updateAcl / policies.update clear sourceIdpRuleId atomically inside
          // their own UPDATE; only clear here on noop when a stale pointer exists.
          return { existing: current, clearPointer: planAction === 'noop' };
        },
      );

      if (existing && clearPointer && existing.sourceIdpRuleId === mapping.id) {
        await this.db
          .update(realmPolicies)
          .set({ sourceIdpRuleId: null })
          .where(
            and(
              eq(realmPolicies.id, existing.id),
              eq(realmPolicies.sourceIdpRuleId, mapping.id),
            ),
          );
      }

      const [deleted] = await this.db
        .delete(idpPolicyMappings)
        .where(eq(idpPolicyMappings.id, id))
        .returning({ id: idpPolicyMappings.id });
      if (!deleted) throw new NotFoundException('Policy mapping not found.');
      return { id: deleted.id, deleted: true };
    });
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
    const [peek] = await this.db
      .select()
      .from(idpPolicyMappings)
      .where(eq(idpPolicyMappings.id, id))
      .limit(1);
    if (!peek) throw new NotFoundException('Policy mapping not found.');

    if (dryRun) {
      validateMappingTemplate(peek.targetKind, peek.specTemplate);
      const matchedAnchorIds = await this.resolveMappingAnchors(peek);
      return {
        mappingId: peek.id,
        realmId: peek.realmId,
        groupName: peek.groupName,
        targetKind: peek.targetKind,
        targetKey: peek.targetKey,
        matchedAnchorIds,
        ruleCount: matchedAnchorIds.length,
      };
    }

    const lockKey = mappingLockKey(
      peek.realmId,
      peek.targetKind,
      peek.targetKey,
    );
    return this.turns.run(lockKey, async () => {
      const [mapping] = await this.db
        .select()
        .from(idpPolicyMappings)
        .where(eq(idpPolicyMappings.id, id))
        .limit(1);
      if (!mapping) throw new NotFoundException('Policy mapping not found.');
      if (!mapping.enabled) {
        throw new ConflictException(
          'Cannot compile a disabled policy mapping; enable it first.',
        );
      }
      const validated = validateMappingTemplate(
        mapping.targetKind,
        mapping.specTemplate,
      );
      const matchedAnchorIds = await this.resolveMappingAnchors(mapping);
      const baseId = `idp-${mapping.id.slice(0, 8).toLowerCase()}`;
      const rulePrefix = `${baseId}-`;
      const now = new Date();

      if (mapping.targetKind === 'data-acl') {
        const compiledRules: DataAclSpec['rules'] = matchedAnchorIds.map(
          (anchorId, i) => ({
            id: `${rulePrefix}${i + 1}`,
            action: validated.action,
            peerKind: 'id',
            peerId: anchorId,
            ...(validated.keyPrefix ? { keyPrefix: validated.keyPrefix } : {}),
            ops: validated.ops ?? ['get', 'list'],
            priority: validated.priority,
          }),
        );

        await this.withOptimisticPolicyRetry(async () => {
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
            if (existing.status === 'paused') {
              throw new ConflictException(
                'Target data ACL is paused; resume it before compiling.',
              );
            }
            const existingSpec = existing.spec as unknown as DataAclSpec;
            const origRules = Array.isArray(existingSpec.rules)
              ? existingSpec.rules
              : [];
            const plan = planMappingRuleMerge({
              origRules,
              compiledRules,
              rulePrefix,
              defaultDeny: existingSpec.defaultDeny !== false,
              sourceIdpRuleId: existing.sourceIdpRuleId,
              mappingId: mapping.id,
              policyLabel: 'data ACL',
            });
            const expectedUpdatedAt =
              existing.updatedAt instanceof Date
                ? existing.updatedAt
                : undefined;
            if (plan.action === 'noop') {
              if (existing.sourceIdpRuleId === mapping.id) {
                await this.db
                  .update(realmPolicies)
                  .set({ sourceIdpRuleId: null })
                  .where(
                    and(
                      eq(realmPolicies.id, existing.id),
                      eq(realmPolicies.sourceIdpRuleId, mapping.id),
                    ),
                  );
              }
              return;
            }
            if (plan.action === 'delete') {
              await this.dataNodes.deleteAcl(
                mapping.realmId,
                existing.id,
                actor,
                expectedUpdatedAt,
              );
            } else {
              const mergedSpec: DataAclSpec = {
                ...existingSpec,
                id: existingSpec.id || baseId,
                bucket: mapping.targetKey,
                rules: plan.rules,
              };
              await this.dataNodes.updateAcl(
                mapping.realmId,
                existing.id,
                { spec: mergedSpec },
                actor,
                true,
                expectedUpdatedAt,
              );
            }
          } else if (compiledRules.length === 0) {
            // Do not create an empty defaultDeny=true ACL that could cause an outage.
          } else {
            const spec: DataAclSpec = {
              id: baseId,
              bucket: mapping.targetKey,
              defaultDeny: validated.defaultDeny,
              rules: compiledRules,
              residencyTaints: [],
              residencyRealms: [],
              canaryBucket: false,
              canaryPrefixes: [],
              requireJitDekWrap: validated.requireJitDekWrap,
              opsPerSec: 0,
              maxConcurrentStreams: 0,
            };
            await this.dataNodes.createAcl(
              mapping.realmId,
              {
                name: `IdP mapped ${mapping.targetKey || 'default'} ACL`,
                spec,
              },
              actor,
              true,
              false,
              mapping.id,
            );
          }
        });
      } else {
        const dstPrefix = validated.dstPrefix ?? '';
        const dstKind: 'prefix' | 'any' = dstPrefix ? 'prefix' : 'any';
        const compiledRules = matchedAnchorIds.map((anchorId, i) => ({
          id: `${rulePrefix}${i + 1}`,
          action: validated.action,
          peerKind: 'id' as const,
          peerId: anchorId,
          dstKind,
          ...(dstKind === 'prefix' ? { dstPrefix } : {}),
          proto: validated.proto ?? 6,
          portMin: validated.portMin ?? 0,
          portMax: validated.portMax ?? 0,
          priority: validated.priority,
        }));

        await this.withOptimisticPolicyRetry(async () => {
          const [existing] = await this.db
            .select()
            .from(realmPolicies)
            .where(
              and(
                eq(realmPolicies.realmId, mapping.realmId),
                eq(realmPolicies.kind, 'rules'),
                eq(realmPolicies.targetKey, mapping.targetKey),
                inArray(realmPolicies.status, ['active', 'paused']),
              ),
            )
            .limit(1);

          if (existing) {
            if (existing.status === 'paused') {
              throw new ConflictException(
                'Target network rules policy is paused; resume it before compiling.',
              );
            }
            const existingRules = Array.isArray(existing.spec.rules)
              ? (existing.spec.rules as Array<Record<string, unknown>>)
              : [];
            const plan = planMappingRuleMerge({
              origRules: existingRules,
              compiledRules,
              rulePrefix,
              defaultDeny: existing.spec.defaultDeny !== false,
              sourceIdpRuleId: existing.sourceIdpRuleId,
              mappingId: mapping.id,
              policyLabel: 'network rules policy',
            });
            const expectedUpdatedAt =
              existing.updatedAt instanceof Date
                ? existing.updatedAt
                : undefined;
            if (plan.action === 'noop') {
              if (existing.sourceIdpRuleId === mapping.id) {
                await this.db
                  .update(realmPolicies)
                  .set({ sourceIdpRuleId: null })
                  .where(
                    and(
                      eq(realmPolicies.id, existing.id),
                      eq(realmPolicies.sourceIdpRuleId, mapping.id),
                    ),
                  );
              }
              return;
            }
            if (plan.action === 'delete') {
              await this.policies.remove(
                mapping.realmId,
                existing.id,
                actor,
                true,
                expectedUpdatedAt,
              );
            } else {
              const mergedSpec = {
                ...existing.spec,
                rules: plan.rules,
              };
              await this.policies.update(
                mapping.realmId,
                existing.id,
                { spec: mergedSpec },
                actor,
                true,
                false,
                expectedUpdatedAt,
              );
            }
          } else if (compiledRules.length === 0) {
            // Do not create an empty defaultDeny=true ruleset that could cause an outage.
          } else {
            const spec = {
              defaultDeny: validated.defaultDeny,
              rules: compiledRules,
            };
            await this.policies.create(
              mapping.realmId,
              {
                kind: 'rules',
                name: `IdP rules (${baseId})`,
                spec,
              },
              actor,
              true,
              false,
              true,
              false,
              mapping.id,
            );
          }
        });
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
    });
  }

  // --- Per-realm renewal & workload identity settings -----------------------

  async getRealmSettings(realmId: string): Promise<IdpRealmSettingsView> {
    this.assertEnabled();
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
