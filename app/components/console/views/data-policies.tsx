"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { PlayIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DataFreezeWizard, DataPolicyWizard } from "@/components/console/data/wizards"
import { IdpPolicyMappingsPanel, IdpProvenanceBadge } from "@/components/console/idp/policy-mappings-panel"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Callout,
  FactList,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError } from "@/components/console/states"
import {
  ActiveFreezesPanel,
  dataRealmLabel,
  dataRealmLabelWithAnchor,
  LiftFreezeDialog,
  RemoveAclDialog,
  ResidencyChips,
  ResidencyMatchSummary,
  SimulateAccessDialog,
} from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import {
  dataKeys,
  useDataAcls,
  useDataBuckets,
  useDataCluster,
  useDataFreezes,
} from "@/hooks/use-data"
import { useRefresh } from "@/hooks/use-refresh"
import {
  policyGrantsBridgeAdmin,
  realmAnchorPath,
  sortDataAclRules,
  summarizeDataAclRule,
  type ApiDataAcl,
  type ApiDataFreeze,
} from "@/lib/guardian/data"
import { fdate } from "@/lib/guardian/format"
import { evaluateBucketResidency, isIdpRuleId } from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
})

const hrefOf = (p: { realm: string }) =>
  p.realm && p.realm !== ALL_REALMS
    ? `/data/policies?realm=${encodeURIComponent(p.realm)}`
    : "/data/policies"

export function DataPoliciesView() {
  const g = useConsole()
  const router = useRouter()
  React.useEffect(() => {
    if (g.isUserOnly && g.caps.data) router.replace("/data/audit")
  }, [g.isUserOnly, g.caps.data, router])
  return (
    <RequireCapability capability="data">
      {g.isUserOnly ? null : (
        <RequireCredential>
          <DataPolicies />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function DataPolicies() {
  const g = useConsole()
  const [, , scope] = useScopedParams(parse, hrefOf)
  const fallbackRealm = useFallbackRealm()
  const realmId = scope !== ALL_REALMS ? scope : fallbackRealm
  const canOperate = g.can.dataWrite && Boolean(realmId) && g.canOperateRealm(realmId)

  const cluster = useDataCluster("all", g.can.dataRead && Boolean(realmId))
  const buckets = useDataBuckets(realmId, g.can.dataRead && Boolean(realmId))
  const acls = useDataAcls(realmId, g.can.dataRead && Boolean(realmId))
  const freezes = useDataFreezes(realmId, g.can.dataRead && Boolean(realmId))

  const [simulateOpen, setSimulateOpen] = React.useState(false)
  const [policyTarget, setPolicyTarget] = React.useState<{ bucketName: string; existing: ApiDataAcl | null } | null>(null)
  const [freezeTarget, setFreezeTarget] = React.useState<{ initialBucket?: string } | null>(null)
  const [lifting, setLifting] = React.useState<ApiDataFreeze | null>(null)
  const [removingAcl, setRemovingAcl] = React.useState<ApiDataAcl | null>(null)
  const [overrideQuery, setOverrideQuery] = React.useState("")

  const clusterNodes = React.useMemo(() => cluster.data?.nodes ?? [], [cluster.data?.nodes])
  const clusterReady = !cluster.isPending && !cluster.error
  const bucketList = React.useMemo(() => buckets.data ?? [], [buckets.data])
  const aclList = React.useMemo(() => acls.data ?? [], [acls.data])
  const freezeList = freezes.data ?? []
  const defaultAcl = aclList.find((a) => a.bucket === "" && a.status === "active") ?? null
  const overrideAcls = aclList.filter((a) => a.bucket !== "" && a.status === "active")

  const defaultResidencyEval = React.useMemo(
    () =>
      defaultAcl && clusterReady
        ? evaluateBucketResidency(clusterNodes, g.realms, {
            residencyRealms: defaultAcl.spec.residencyRealms,
            residencyTaints: defaultAcl.spec.residencyTaints,
            taintsRedacted: defaultAcl.taintsRedacted,
          })
        : null,
    [clusterNodes, clusterReady, defaultAcl, g.realms]
  )

  const oq = overrideQuery.trim().toLowerCase()
  const filteredOverrides = overrideAcls.filter(
    (a) => !oq || a.bucket.toLowerCase().includes(oq) || a.name.toLowerCase().includes(oq)
  )
  const { pageRows: overrideRows, pager: overridePager } = usePager(
    filteredOverrides,
    10,
    `${realmId}|overrides|${oq}`
  )

  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)
  const realmWithAnchor = dataRealmLabelWithAnchor(g.realms, g.realmLabel, realmId)
  const realmPath = realmAnchorPath(g.realms, realmId)
  const realmNameByAnchor = React.useMemo(
    () =>
      new Map(
        g.realms
          .filter((r) => Boolean(r.anchorRealmId))
          .map((r) => [r.anchorRealmId, r.name])
      ),
    [g.realms]
  )
  const nodeNameByAnchor = React.useMemo(
    () => new Map(g.nodes.map((n) => [n.anchor, n.name])),
    [g.nodes]
  )
  const refresh = useRefresh(
    realmId ? [dataKeys.cluster("all"), dataKeys.buckets(realmId), dataKeys.acls(realmId), dataKeys.freezes(realmId)] : []
  )

  return (
    <Page className="flex-1">
      <PageHeader
        title="Policies & holds"
        description={
          realmId
            ? `Default access policies, bucket overrides, residency rules, and WORM holds in ${realmLabel(realmId)}.`
            : "Select a realm to manage Data ACL policies and holds."
        }
        scope={<RealmScope place="page" />}
      >
        {g.can.dataRead && realmId && (
          <Button variant="outline" onClick={() => setSimulateOpen(true)}>
            <PlayIcon data-icon="inline-start" aria-hidden />
            Test access
          </Button>
        )}
        {canOperate && !acls.isPending && !acls.error && (
          <Button onClick={() => setPolicyTarget({ bucketName: "", existing: defaultAcl })}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            {defaultAcl ? "Edit default policy" : "Configure default policy"}
          </Button>
        )}
      </PageHeader>

      {!realmId ? (
        <EmptyState title="No realm available">
          Create or request access to a realm to manage Data ACL policies and holds.
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader
              title="Realm default access policy"
              meta={`Fallback PolicyDataACL for any bucket in ${realmWithAnchor} without its own override.`}
              action={
                canOperate && !acls.isPending && !acls.error && (
                  <div className="flex items-center gap-2">
                    {defaultAcl && (
                      <Button variant="outline" size="sm" onClick={() => setRemovingAcl(defaultAcl)}>
                        Remove
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => setPolicyTarget({ bucketName: "", existing: defaultAcl })}>
                      {defaultAcl ? "Edit policy" : "Configure"}
                    </Button>
                  </div>
                )
              }
            />
            {acls.error ? (
              <div className="p-4">
                <ReadError
                  title="Could not load realm default policy"
                  error={acls.error}
                  retry={acls}
                />
              </div>
            ) : acls.isPending ? (
              <div className="p-6">
                <Loading label="Loading realm default policy" />
              </div>
            ) : defaultAcl ? (
              <div className="flex flex-col gap-3 px-4 py-4">
                <FactList
                  ruled
                  facts={[
                    {
                      k: "Posture",
                      v: defaultAcl.spec.defaultDeny ? "Default deny" : "Default allow",
                      tone: defaultAcl.spec.defaultDeny ? "ok" : "warn",
                    },
                    { k: "Rules", v: `${defaultAcl.spec.rules.length} ordered` },
                    { k: "Expiry", v: defaultAcl.notAfter ? fdate(defaultAcl.notAfter) : "No expiry" },
                    { k: "Reached", v: `${defaultAcl.reached} storage node${defaultAcl.reached === 1 ? "" : "s"}` },
                    ...(defaultAcl.taintsRedacted ? [{ k: "Compartments", v: "Redacted (read-only view)" }] : []),
                  ]}
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">Residency</span>
                    <ResidencyChips
                      realms={g.realms}
                      residencyRealms={defaultAcl.spec.residencyRealms}
                      residencyTaints={defaultAcl.spec.residencyTaints}
                      taintsRedacted={defaultAcl.taintsRedacted}
                    />
                    {(defaultAcl.idpProvenance?.length > 0 || defaultAcl.spec.rules.some((r) => isIdpRuleId(r.id))) && (
                      <IdpProvenanceBadge
                        provenance={defaultAcl.idpProvenance}
                        hasIdpRules={defaultAcl.spec.rules.some((r) => isIdpRuleId(r.id))}
                      />
                    )}
                  </div>
                  {defaultResidencyEval ? (
                    <ResidencyMatchSummary evaluation={defaultResidencyEval} />
                  ) : cluster.error ? (
                    <span className="text-xs text-muted-foreground">Cluster unavailable</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">Loading…</span>
                  )}
                </div>
                {defaultResidencyEval && !defaultResidencyEval.redacted && defaultResidencyEval.warningTone !== "ok" && defaultResidencyEval.warningText && (
                  <Callout tone={defaultResidencyEval.warningTone} className="text-xs">
                    {defaultResidencyEval.warningText}
                  </Callout>
                )}
                {defaultAcl.spec.rules.length > 0 && (
                  <ul aria-label="Realm default policy rules" className="flex flex-col gap-1 border-t pt-3 font-mono text-xs text-muted-foreground">
                    {sortDataAclRules(defaultAcl.spec.rules).map((r, i) => (
                      <li key={`${r.id}-${i}`} className="flex items-center gap-2">
                        <StatusDot tone={r.action === "allow" ? "ok" : "bad"} />
                        <span>{summarizeDataAclRule(r, realmNameByAnchor, nodeNameByAnchor)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {!policyGrantsBridgeAdmin(defaultAcl.spec, realmPath) && (
                  <Callout tone="warn" className="text-xs">
                    <b className="font-semibold">Missing admin grant:</b> no effective realm-wide <code className="font-mono">admin</code> allow rule covers {realmLabel(realmId)}. Bucket creation and S3 bridge admin calls may return <code className="font-mono">403 AccessDenied</code>.
                  </Callout>
                )}
              </div>
            ) : (
              <div className="flex items-start gap-2.5 px-4 py-4 text-xs/relaxed">
                <StatusDot tone="warn" className="mt-1.5" />
                <span className="text-muted-foreground">
                  No realm default policy configured. Buckets without an explicit ACL allow every verified node in {realmWithAnchor}.
                </span>
              </div>
            )}
          </Card>

          <Card className="gap-0 py-0">
            <PanelHeader
              title="Bucket policy overrides"
              meta={
                acls.isPending || acls.error
                  ? `Active overrides in ${realmLabel(realmId)}.`
                  : `${overrideAcls.length} active override${overrideAcls.length === 1 ? "" : "s"} in ${realmLabel(realmId)}.`
              }
            />
            <DataToolbar>
              <TableSearch
                value={overrideQuery}
                onChange={setOverrideQuery}
                placeholder="Filter by bucket or policy name"
                label="Search bucket policy overrides"
              />
              {oq && (
                <Button variant="ghost" size="sm" onClick={() => setOverrideQuery("")}>
                  Clear filters
                </Button>
              )}
              <TableRefresh refresh={refresh} label="Refresh bucket policies" />
            </DataToolbar>
            {acls.error ? (
              <div className="p-4">
                <ReadError
                  title="Could not load bucket policy overrides"
                  error={acls.error}
                  retry={acls}
                />
              </div>
            ) : acls.isPending ? (
              <div className="p-6">
                <Loading label="Loading bucket policy overrides" />
              </div>
            ) : overrideAcls.length === 0 ? (
              <EmptyState title="No bucket-specific policies">
                Select any bucket to configure a guided override policy.
              </EmptyState>
            ) : filteredOverrides.length === 0 ? (
              <NoMatch onClear={() => setOverrideQuery("")}>No bucket policies match.</NoMatch>
            ) : (
              <>
                <ul aria-label="Bucket policy overrides" className="divide-y md:hidden">
                  {overrideRows.map((a) => {
                    const ev = clusterReady
                      ? evaluateBucketResidency(clusterNodes, g.realms, {
                          residencyRealms: a.spec.residencyRealms,
                          residencyTaints: a.spec.residencyTaints,
                          taintsRedacted: a.taintsRedacted,
                        })
                      : null
                    return (
                      <li key={a.id} className="space-y-2 px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 truncate font-medium">{a.bucket}</span>
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <StatusDot tone={a.spec.defaultDeny ? "ok" : "warn"} />
                            <span>{a.spec.defaultDeny ? "Default deny" : "Default allow"}</span>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="font-mono tabular-nums">{a.spec.rules.length} rule{a.spec.rules.length === 1 ? "" : "s"}</span>
                          <span>· {a.notAfter ? fdate(a.notAfter) : "No expiry"}</span>
                          {(a.idpProvenance?.length > 0 || a.spec.rules.some((r) => isIdpRuleId(r.id))) && (
                            <IdpProvenanceBadge
                              provenance={a.idpProvenance}
                              hasIdpRules={a.spec.rules.some((r) => isIdpRuleId(r.id))}
                              compact
                            />
                          )}
                          {a.spec.requireJitDekWrap && <Badge variant="secondary" className={softBadge}>JIT DEK</Badge>}
                          {(a.spec.canaryBucket || a.spec.canaryPrefixes.length > 0) && (
                            <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <ResidencyChips
                            realms={g.realms}
                            residencyRealms={a.spec.residencyRealms}
                            residencyTaints={a.spec.residencyTaints}
                            taintsRedacted={a.taintsRedacted}
                          />
                          {ev ? (
                            <ResidencyMatchSummary evaluation={ev} />
                          ) : cluster.error ? (
                            <span className="text-xs text-muted-foreground">Cluster unavailable</span>
                          ) : (
                            <span className="text-xs text-muted-foreground">Loading…</span>
                          )}
                        </div>
                        {canOperate && (
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-11"
                              onClick={() => setPolicyTarget({ bucketName: a.bucket, existing: a })}
                            >
                              Edit policy
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-11"
                              onClick={() => setRemovingAcl(a)}
                            >
                              <Trash2Icon data-icon="inline-start" aria-hidden />
                              Remove
                            </Button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Bucket</TableHead>
                      <TableHead className={tableHead}>Posture</TableHead>
                      <TableHead className={tableHead}>Residency</TableHead>
                      <TableHead className={tableHead}>Placement</TableHead>
                      <TableHead className={tableHead}>Protections</TableHead>
                      <TableHead className={tableHead}>Expiry</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableRows animateKey={`${realmId}|overrides|${overridePager.page}|${overridePager.size}`}>
                    {overrideRows.map((a) => {
                      const ev = clusterReady
                        ? evaluateBucketResidency(clusterNodes, g.realms, {
                            residencyRealms: a.spec.residencyRealms,
                            residencyTaints: a.spec.residencyTaints,
                            taintsRedacted: a.taintsRedacted,
                          })
                        : null
                      return (
                        <TableRow key={a.id}>
                          <TableCell className={tableCell}>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium">{a.bucket}</span>
                              {(a.idpProvenance?.length > 0 || a.spec.rules.some((r) => isIdpRuleId(r.id))) && (
                                <IdpProvenanceBadge
                                  provenance={a.idpProvenance}
                                  hasIdpRules={a.spec.rules.some((r) => isIdpRuleId(r.id))}
                                  compact
                                />
                              )}
                            </div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {a.spec.rules.length} rule{a.spec.rules.length === 1 ? "" : "s"}
                            </div>
                          </TableCell>
                          <TableCell className={tableCell}>
                            <span className="inline-flex items-center gap-2">
                              <StatusDot tone={a.spec.defaultDeny ? "ok" : "warn"} />
                              <span>{a.spec.defaultDeny ? "Default deny" : "Default allow"}</span>
                            </span>
                          </TableCell>
                          <TableCell className={tableCell}>
                            <ResidencyChips
                              realms={g.realms}
                              residencyRealms={a.spec.residencyRealms}
                              residencyTaints={a.spec.residencyTaints}
                              taintsRedacted={a.taintsRedacted}
                            />
                          </TableCell>
                          <TableCell className={tableCell}>
                            {ev ? (
                              <ResidencyMatchSummary evaluation={ev} />
                            ) : cluster.error ? (
                              <span className="text-xs text-muted-foreground">Cluster unavailable</span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Loading…</span>
                            )}
                          </TableCell>
                          <TableCell className={tableCell}>
                            <div className="flex flex-wrap gap-1.5">
                              {a.spec.requireJitDekWrap && <Badge variant="secondary" className={softBadge}>JIT DEK</Badge>}
                              {(a.spec.canaryBucket || a.spec.canaryPrefixes.length > 0) && (
                                <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>
                              )}
                              {!a.spec.requireJitDekWrap && !a.spec.canaryBucket && a.spec.canaryPrefixes.length === 0 && (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className={tableCell}>{a.notAfter ? fdate(a.notAfter) : "No expiry"}</TableCell>
                          <TableCell className={cn(tableCell, "text-right")}>
                            {canOperate && (
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setPolicyTarget({ bucketName: a.bucket, existing: a })}
                                >
                                  Edit policy
                                </Button>
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={`Remove policy for ${a.bucket}`}
                                        onClick={() => setRemovingAcl(a)}
                                      />
                                    }
                                  >
                                    <Trash2Icon aria-hidden />
                                  </TooltipTrigger>
                                  <TooltipContent>Remove policy</TooltipContent>
                                </Tooltip>
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableRows>
                </Table>
                <DataPager pager={overridePager} />
              </>
            )}
          </Card>

          <ActiveFreezesPanel
            realmId={realmId}
            freezes={freezeList}
            pending={freezes.isPending}
            error={freezes.error}
            refetchAll={() => freezes.refetch()}
            refresh={refresh}
            realmLabel={realmLabel}
            onLift={setLifting}
            onApplyFreeze={canOperate ? () => setFreezeTarget({}) : undefined}
            title="Holds and suspect freezes"
            meta="Includes realm-wide suspect freezes and whole-bucket WORM locks."
          />

          <IdpPolicyMappingsPanel key={realmId} realmId={realmId} targetKind="data-acl" />
        </div>
      )}

      {policyTarget && realmId && (
        <DataPolicyWizard
          realmId={realmId}
          bucketName={policyTarget.bucketName}
          existing={policyTarget.existing}
          onClose={() => setPolicyTarget(null)}
        />
      )}

      {freezeTarget && realmId && (
        <DataFreezeWizard
          realmId={realmId}
          buckets={bucketList}
          initialBucket={freezeTarget.initialBucket}
          canDecoy={g.can.dataDecoy}
          onClose={() => setFreezeTarget(null)}
        />
      )}

      {simulateOpen && realmId && (
        <SimulateAccessDialog
          realmId={realmId}
          buckets={bucketList}
          initialBucket={bucketList[0]?.name ?? ""}
          canOperate={canOperate}
          onClose={() => setSimulateOpen(false)}
        />
      )}

      {lifting && <LiftFreezeDialog key={lifting.id} freeze={lifting} onClose={() => setLifting(null)} />}

      {removingAcl && realmId && (
        <RemoveAclDialog
          key={removingAcl.id}
          realmId={realmId}
          acl={removingAcl}
          onClose={() => setRemovingAcl(null)}
        />
      )}
    </Page>
  )
}
