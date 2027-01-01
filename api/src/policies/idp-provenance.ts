import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';

import type { Database } from '../database/database.module';
import {
  idpConnectors,
  idpPolicyMappings,
  type IdpMappingTargetKind,
  type RealmPolicyRow,
} from '../database/schema';

export interface IdpPolicyProvenance {
  mappingId: string;
  groupName: string;
  connectorName: string;
}

const IDP_RULE_PREFIX_RE = /^idp-([0-9a-f]{8})-/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns the canonical rule ID prefix for an IdP policy mapping UUID. */
export function idpMappingRulePrefix(id: string): string {
  return `idp-${id.slice(0, 8).toLowerCase()}-`;
}

/**
 * Returns true when an updated policy spec no longer retains any rule owned by
 * `sourceIdpRuleId` (`idp-<8hex>-*`), meaning the stale column should be cleared.
 */
export function shouldClearSourceIdpRuleId(
  sourceIdpRuleId: string | null | undefined,
  nextSpec: unknown,
  specUpdated: boolean,
): boolean {
  if (!specUpdated || !sourceIdpRuleId) return false;
  const prefix = idpMappingRulePrefix(sourceIdpRuleId);
  if (
    typeof nextSpec !== 'object' ||
    nextSpec === null ||
    Array.isArray(nextSpec)
  ) {
    return true;
  }
  const rules = (nextSpec as { rules?: unknown }).rules;
  if (!Array.isArray(rules)) return true;
  return !rules.some(
    (r) =>
      typeof r === 'object' &&
      r !== null &&
      !Array.isArray(r) &&
      typeof (r as { id?: unknown }).id === 'string' &&
      (r as { id: string }).id.startsWith(prefix),
  );
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Extracts unique lowercase 8-char hex IdP mapping ID prefixes from
 * `spec.rules` entries whose `id` matches `idp-<8hex>-*`.
 */
export function extractIdpMappingPrefixes(spec: unknown): string[] {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    return [];
  }
  const rules = (spec as { rules?: unknown }).rules;
  if (!Array.isArray(rules)) return [];
  const seen = new Set<string>();
  for (const rule of rules) {
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
      continue;
    }
    const id = (rule as { id?: unknown }).id;
    if (typeof id !== 'string') continue;
    const match = IDP_RULE_PREFIX_RE.exec(id);
    if (match) {
      seen.add(match[1]);
    }
  }
  return [...seen];
}

interface ProvenanceCandidate {
  row: RealmPolicyRow;
  targetKind: IdpMappingTargetKind;
  exactId: string | null;
  prefixes: Set<string>;
}

/**
 * Resolves server-derived IdP policy mapping provenance for a batch of
 * `realm_policies` rows in at most ONE database query (0 queries when no
 * `rules` / `data-acl` row carries a valid `sourceIdpRuleId` or `idp-<8hex>-*`
 * rule prefix).
 */
export async function resolveIdpProvenance(
  db: Database,
  rows: readonly RealmPolicyRow[],
): Promise<Map<string, IdpPolicyProvenance[]>> {
  const candidates: ProvenanceCandidate[] = [];
  const realmIdSet = new Set<string>();
  const exactIdSet = new Set<string>();
  const prefixSet = new Set<string>();

  for (const row of rows) {
    if (row.kind !== 'rules' && row.kind !== 'data-acl') continue;
    const rawExact =
      typeof row.sourceIdpRuleId === 'string' ? row.sourceIdpRuleId.trim() : '';
    const exactId =
      rawExact && UUID_RE.test(rawExact) ? rawExact.toLowerCase() : null;
    const prefixes = extractIdpMappingPrefixes(row.spec);
    if (exactId === null && prefixes.length === 0) continue;

    candidates.push({
      row,
      targetKind: row.kind === 'data-acl' ? 'data-acl' : 'network-rules',
      exactId,
      prefixes: new Set(prefixes),
    });
    realmIdSet.add(row.realmId);
    if (exactId !== null) exactIdSet.add(exactId);
    for (const prefix of prefixes) prefixSet.add(prefix);
  }

  if (exactIdSet.size === 0 && prefixSet.size === 0) {
    return new Map();
  }

  const realmIds = [...realmIdSet];
  const exactIds = [...exactIdSet];
  const prefixes = [...prefixSet];
  const conditions: SQL[] = [];
  if (exactIds.length > 0) {
    conditions.push(inArray(idpPolicyMappings.id, exactIds));
  }
  if (prefixes.length > 0) {
    conditions.push(
      inArray(sql<string>`left(${idpPolicyMappings.id}::text, 8)`, prefixes),
    );
  }

  const found = await db
    .select({
      id: idpPolicyMappings.id,
      realmId: idpPolicyMappings.realmId,
      targetKind: idpPolicyMappings.targetKind,
      targetKey: idpPolicyMappings.targetKey,
      groupName: idpPolicyMappings.groupName,
      connectorName: idpConnectors.name,
    })
    .from(idpPolicyMappings)
    .innerJoin(
      idpConnectors,
      eq(idpPolicyMappings.connectorId, idpConnectors.id),
    )
    .where(
      and(inArray(idpPolicyMappings.realmId, realmIds), or(...conditions)),
    );

  const result = new Map<string, IdpPolicyProvenance[]>();
  for (const candidate of candidates) {
    const byId = new Map<string, IdpPolicyProvenance>();
    for (const entry of found) {
      if (
        entry.realmId !== candidate.row.realmId ||
        entry.targetKind !== candidate.targetKind ||
        entry.targetKey !== candidate.row.targetKey
      ) {
        continue;
      }
      const entryIdLower = entry.id.toLowerCase();
      const matched =
        (candidate.exactId !== null && entryIdLower === candidate.exactId) ||
        candidate.prefixes.has(entryIdLower.slice(0, 8));
      if (!matched || byId.has(entry.id)) continue;
      byId.set(entry.id, {
        mappingId: entry.id,
        groupName: entry.groupName,
        connectorName: entry.connectorName,
      });
    }
    if (byId.size === 0) continue;
    const sorted = [...byId.values()].sort(
      (a, b) =>
        compareStrings(a.groupName, b.groupName) ||
        compareStrings(a.connectorName, b.connectorName) ||
        compareStrings(a.mappingId, b.mappingId),
    );
    result.set(candidate.row.id, sorted);
  }
  return result;
}
