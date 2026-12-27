"use client"

import * as React from "react"
import { cn } from "cn"
import {
  AlertTriangleIcon,
  EyeIcon,
  Link2Icon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ConsequenceList } from "@/components/console/consequence-list"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataPanel, NoMatch, SearchRefreshToolbar } from "@/components/console/data-toolbar"
import { ProblemText } from "@/components/console/form-field"
import {
  Blocked,
  dataPanelBody,
  Loading,
  Page,
  PageHeader,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import {
  idpKeys,
  useIdpConnectors,
  useIdpLinks,
  useIdpMappings,
  useIdpMutations,
  useIdpRealmSettings,
  useIdpStatus,
  useSiemForwarders,
} from "@/hooks/use-idp"
import { useRefresh } from "@/hooks/use-refresh"
import { ftime, short } from "@/lib/guardian/format"
import {
  IDP_KIND_LABEL,
  isValidHttpsUrlClient,
  MAPPING_TARGET_LABEL,
  POSTURE_LABEL,
  SIEM_KIND_LABEL,
  type IdpCompilePreview,
  type IdpConnectorKind,
  type IdpConnectorView,
  type IdpFailMode,
  type IdpIdentityLinkView,
  type IdpMappingTargetKind,
  type IdpPolicyMappingView,
  type IdpPostureState,
  type SiemForwarderKind,
  type SiemForwarderView,
} from "@/lib/guardian/idp"
import { toneBadge } from "@/lib/guardian/tone"

export function ManageIntegrationsView() {
  const g = useConsole()
  const canRead = g.can.idpRead
  const canWrite = g.can.idpWrite

  const status = useIdpStatus(canRead)
  const featureEnabled = status.data?.enabled ?? false
  const canReadEnabled = canRead && featureEnabled
  const connectors = useIdpConnectors(canReadEnabled)
  const links = useIdpLinks(canReadEnabled)
  const mappings = useIdpMappings(canReadEnabled)
  const forwarders = useSiemForwarders(canReadEnabled)
  const mut = useIdpMutations()
  const refreshConnectors = useRefresh([idpKeys.connectors])
  const refreshLinks = useRefresh([idpKeys.links])
  const refreshMappings = useRefresh([idpKeys.mappings])
  const refreshForwarders = useRefresh([idpKeys.siem])

  const activeRealms = React.useMemo(
    () => g.realms.filter((r) => r.status === "active"),
    [g.realms],
  )
  const [selectedRealmId, setSelectedRealmId] = React.useState<string>("")
  const effectiveRealmId = activeRealms.some((r) => r.id === selectedRealmId)
    ? selectedRealmId
    : (activeRealms[0]?.id ?? "")
  const realmSettings = useIdpRealmSettings(effectiveRealmId || null, canReadEnabled)

  const writable = canWrite && featureEnabled

  // Dialog states
  const [connectorOpen, setConnectorOpen] = React.useState(false)
  const [linkOpen, setLinkOpen] = React.useState(false)
  const [mappingOpen, setMappingOpen] = React.useState(false)
  const [forwarderOpen, setForwarderOpen] = React.useState(false)
  const [preview, setPreview] = React.useState<IdpCompilePreview | null>(null)
  const [pendingDelete, setPendingDelete] = React.useState<
    | { kind: "connector"; id: string; name: string }
    | { kind: "link"; id: string; name: string }
    | { kind: "mapping"; id: string; name: string }
    | { kind: "forwarder"; id: string; name: string }
    | null
  >(null)
  const [shownDelete, forgetDelete] = useLatest(pendingDelete)
  const pendingDeleteRef = React.useRef(pendingDelete)
  React.useEffect(() => {
    pendingDeleteRef.current = pendingDelete
  }, [pendingDelete])
  const [deleteError, setDeleteError] = React.useState<{
    kind: "connector" | "link" | "mapping" | "forwarder"
    id: string
    message: string
  } | null>(null)
  const [formError, setFormError] = React.useState<string | null>(null)
  const [realmError, setRealmError] = React.useState<string | null>(null)

  const errMsg = (err: unknown, fallback: string) =>
    err instanceof Error && err.message ? err.message : fallback

  // Connector form
  const [connName, setConnName] = React.useState("")
  const [connKind, setConnKind] = React.useState<IdpConnectorKind>("entra")
  const [connIssuer, setConnIssuer] = React.useState("")
  const [connTenant, setConnTenant] = React.useState("")
  const [connClientId, setConnClientId] = React.useState("")
  const [connSecret, setConnSecret] = React.useState("")
  const [connWebhookSecret, setConnWebhookSecret] = React.useState("")
  const [connScimToken, setConnScimToken] = React.useState("")
  const [connFailMode, setConnFailMode] = React.useState<IdpFailMode>("fail-open-offline")
  const [connAutoQuarantine, setConnAutoQuarantine] = React.useState(true)
  const [connAutoBlock, setConnAutoBlock] = React.useState(false)
  const [connAutoRotate, setConnAutoRotate] = React.useState(false)

  // Identity link form
  const [linkConnectorId, setLinkConnectorId] = React.useState("")
  const [linkNodeId, setLinkNodeId] = React.useState("")
  const [linkUpn, setLinkUpn] = React.useState("")
  const [linkExternalUserId, setLinkExternalUserId] = React.useState("")
  const [linkDeviceId, setLinkDeviceId] = React.useState("")
  const [linkGroups, setLinkGroups] = React.useState("")
  const [linkPosture, setLinkPosture] = React.useState<IdpPostureState>("compliant")

  // Mapping form
  const [mapConnectorId, setMapConnectorId] = React.useState("")
  const [mapRealmId, setMapRealmId] = React.useState("")
  const [mapGroup, setMapGroup] = React.useState("")
  const [mapKind, setMapKind] = React.useState<IdpMappingTargetKind>("data-acl")
  const [mapTargetKey, setMapTargetKey] = React.useState("")
  const [mapAction, setMapAction] = React.useState<"allow" | "deny">("allow")
  const [mapOps, setMapOps] = React.useState("get,list")
  const [mapPriority, setMapPriority] = React.useState("100")

  // Realm settings form (draft overrides keyed by effectiveRealmId; no effect sync)
  type RealmDraft = {
    lifetime?: string
    requirePosture?: boolean
    workloadEnabled?: boolean
    issuer?: string
    audience?: string
    jwks?: string
    taints?: string
    role?: "member" | "gateway" | "observer"
  }
  const [rsDraftState, setRsDraftState] = React.useState<{
    realmId: string
    draft: RealmDraft
  } | null>(null)
  const rsDraft: RealmDraft =
    rsDraftState?.realmId === effectiveRealmId ? rsDraftState.draft : {}
  const updateRsDraft = (patch: RealmDraft) =>
    setRsDraftState((cur) => ({
      realmId: effectiveRealmId,
      draft: { ...(cur?.realmId === effectiveRealmId ? cur.draft : {}), ...patch },
    }))
  const rsData = realmSettings.data
  const rsLifetime =
    rsDraft.lifetime ?? (rsData?.credentialLifetimeHours ? String(rsData.credentialLifetimeHours) : "")
  const rsRequirePosture = rsDraft.requirePosture ?? rsData?.requireCompliantPostureOnRenew ?? false
  const rsWorkloadEnabled = rsDraft.workloadEnabled ?? rsData?.workloadIdentityEnabled ?? false
  const rsIssuer = rsDraft.issuer ?? rsData?.workloadIssuerUrl ?? ""
  const rsAudience = rsDraft.audience ?? rsData?.workloadAudience ?? ""
  const rsJwks = rsDraft.jwks ?? rsData?.workloadJwksUrl ?? ""
  const rsTaints = rsDraft.taints ?? (rsData ? rsData.workloadAllowedTaints.join(", ") : "")
  const rsRole = rsDraft.role ?? rsData?.workloadDefaultRole ?? "member"

  // SIEM form
  const [siemName, setSiemName] = React.useState("")
  const [siemKind, setSiemKind] = React.useState<SiemForwarderKind>("sentinel")
  const [siemUrl, setSiemUrl] = React.useState("")
  const [siemToken, setSiemToken] = React.useState("")
  const [siemEnrich, setSiemEnrich] = React.useState(true)

  // Table search & pagination state
  const [connQuery, setConnQuery] = React.useState("")
  const [linkQuery, setLinkQuery] = React.useState("")
  const [mapQuery, setMapQuery] = React.useState("")
  const [siemQuery, setSiemQuery] = React.useState("")

  const realmName = (id: string) => g.realms.find((r) => r.id === id)?.name ?? short(id)
  const nodeName = (id: string) => g.nodes.find((n) => n.id === id)?.name ?? short(id)
  const connectorName = (id: string) => connectors.data?.find((c) => c.id === id)?.name ?? short(id)

  const connNeedle = connQuery.trim().toLowerCase()
  const filteredConnectors = (connectors.data ?? []).filter(
    (c) =>
      !connNeedle ||
      `${c.name} ${IDP_KIND_LABEL[c.kind]} ${c.failMode}`.toLowerCase().includes(connNeedle),
  )
  const connPager = usePager(filteredConnectors, 20, connNeedle)

  const linkNeedle = linkQuery.trim().toLowerCase()
  const filteredLinks = (links.data ?? []).filter(
    (l) =>
      !linkNeedle ||
      `${nodeName(l.nodeId)} ${l.anchorId} ${l.upn ?? ""} ${l.externalUserId ?? ""} ${l.externalDeviceId ?? ""} ${l.groups.join(" ")} ${connectorName(l.connectorId)}`
        .toLowerCase()
        .includes(linkNeedle),
  )
  const linkPager = usePager(filteredLinks, 20, linkNeedle)

  const mapNeedle = mapQuery.trim().toLowerCase()
  const filteredMappings = (mappings.data ?? []).filter(
    (m) =>
      !mapNeedle ||
      `${m.groupName} ${connectorName(m.connectorId)} ${MAPPING_TARGET_LABEL[m.targetKind]} ${m.targetKey ?? ""} ${realmName(m.realmId)}`
        .toLowerCase()
        .includes(mapNeedle),
  )
  const mapPager = usePager(filteredMappings, 20, mapNeedle)

  const siemNeedle = siemQuery.trim().toLowerCase()
  const filteredForwarders = (forwarders.data ?? []).filter(
    (f) =>
      !siemNeedle ||
      `${f.name} ${SIEM_KIND_LABEL[f.kind]} ${f.endpointUrl}`.toLowerCase().includes(siemNeedle),
  )
  const siemPager = usePager(filteredForwarders, 20, siemNeedle)

  if (!canRead) {
    return (
      <Page>
        <PageHeader
          title="Integrations"
          description="Optional external IdP connectors, identity-to-node links, group policy compilers, workload JWT exchange, and SIEM export."
        />
        <RoleRequired title="Integrations restricted">
          External IdP connectors, group policy mappings, and SIEM forwarders are restricted to human administrators and auditors.
        </RoleRequired>
      </Page>
    )
  }

  const effectiveLinkConnectorId = connectors.data?.some((c) => c.id === linkConnectorId)
    ? linkConnectorId
    : (connectors.data?.[0]?.id ?? "")
  const effectiveLinkNodeId = g.nodes.some((n) => n.id === linkNodeId)
    ? linkNodeId
    : (g.nodes[0]?.id ?? "")
  const effectiveMapConnectorId = connectors.data?.some((c) => c.id === mapConnectorId)
    ? mapConnectorId
    : (connectors.data?.[0]?.id ?? "")
  const effectiveMapRealmId = activeRealms.some((r) => r.id === mapRealmId)
    ? mapRealmId
    : effectiveRealmId

  async function handleCreateConnector(e: React.FormEvent) {
    e.preventDefault()
    setFormError(null)
    if (connName.trim().length < 2) {
      return setFormError("Connector name must be at least 2 characters.")
    }
    if (connWebhookSecret && connWebhookSecret.length < 16) {
      return setFormError("Webhook HMAC secret must be at least 16 characters.")
    }
    if (connScimToken && connScimToken.length < 16) {
      return setFormError("SCIM bearer token must be at least 16 characters.")
    }
    if (connIssuer.trim() && !isValidHttpsUrlClient(connIssuer)) {
      return setFormError("Issuer URL must be a valid HTTPS URL without credentials or fragments.")
    }
    try {
      await mut.createConnector.mutateAsync({
        name: connName.trim(),
        kind: connKind,
        enabled: true,
        ...(connIssuer.trim() ? { issuerUrl: connIssuer.trim() } : {}),
        ...(connTenant.trim() ? { tenantId: connTenant.trim() } : {}),
        ...(connClientId.trim() ? { clientId: connClientId.trim() } : {}),
        ...(connSecret ? { clientSecret: connSecret } : {}),
        ...(connWebhookSecret ? { webhookSecret: connWebhookSecret } : {}),
        ...(connScimToken ? { scimToken: connScimToken } : {}),
        failMode: connFailMode,
        autoQuarantineOnNonCompliant: connAutoQuarantine,
        autoBlockOnRevoke: connAutoBlock,
        autoRotateKeysOnRevoke: connAutoRotate,
      })
      setConnectorOpen(false)
      setConnName("")
      setConnIssuer("")
      setConnTenant("")
      setConnClientId("")
      setConnSecret("")
      setConnWebhookSecret("")
      setConnScimToken("")
      g.flash("IdP connector added.")
    } catch (err) {
      setFormError(errMsg(err, "Failed to create connector."))
    }
  }

  async function handleSaveLink(e: React.FormEvent) {
    e.preventDefault()
    setFormError(null)
    const cid = effectiveLinkConnectorId
    const nid = effectiveLinkNodeId
    if (!cid || !nid) return setFormError("Select both a connector and a node.")
    try {
      await mut.upsertLink.mutateAsync({
        connectorId: cid,
        nodeId: nid,
        ...(linkUpn.trim() ? { upn: linkUpn.trim() } : {}),
        ...(linkExternalUserId.trim() ? { externalUserId: linkExternalUserId.trim() } : {}),
        ...(linkDeviceId.trim() ? { externalDeviceId: linkDeviceId.trim() } : {}),
        groups: linkGroups
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        postureState: linkPosture,
      })
      setLinkOpen(false)
      setLinkUpn("")
      setLinkExternalUserId("")
      setLinkDeviceId("")
      setLinkGroups("")
      g.flash("Identity link saved.")
    } catch (err) {
      setFormError(errMsg(err, "Failed to save identity link."))
    }
  }

  async function handleCreateMapping(e: React.FormEvent) {
    e.preventDefault()
    setFormError(null)
    const cid = effectiveMapConnectorId
    const rid = effectiveMapRealmId
    if (!cid || !rid || !mapGroup.trim()) {
      return setFormError("Connector, realm, and group name are required.")
    }
    const prio = mapPriority.trim() ? Number(mapPriority) : 100
    if (!Number.isInteger(prio) || prio < 0 || prio > 65535) {
      return setFormError("Priority must be an integer between 0 and 65535.")
    }
    const validOps = new Set(["get", "put", "delete", "list", "admin"])
    const parsedOps = mapOps
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    if (mapKind === "data-acl" && (parsedOps.length === 0 || parsedOps.some((o) => !validOps.has(o)))) {
      return setFormError("Ops must be a non-empty comma-separated list of get, put, delete, list, admin.")
    }
    const specTemplate =
      mapKind === "data-acl"
        ? {
            action: mapAction,
            ops: parsedOps,
            priority: prio,
            defaultDeny: true,
          }
        : {
            action: mapAction,
            priority: prio,
            defaultDeny: true,
          }
    try {
      await mut.createMapping.mutateAsync({
        connectorId: cid,
        realmId: rid,
        groupName: mapGroup.trim(),
        targetKind: mapKind,
        targetKey: mapKind === "data-acl" ? mapTargetKey.trim() : "",
        enabled: true,
        specTemplate,
      })
      setMappingOpen(false)
      setMapGroup("")
      setMapTargetKey("")
      g.flash("Policy mapping created.")
    } catch (err) {
      setFormError(errMsg(err, "Failed to create policy mapping."))
    }
  }

  async function handleSaveRealmSettings(e: React.FormEvent) {
    e.preventDefault()
    setRealmError(null)
    if (!effectiveRealmId) return
    if (rsIssuer.trim() && !isValidHttpsUrlClient(rsIssuer)) {
      return setRealmError("Workload issuer URL must be a valid HTTPS URL.")
    }
    if (rsJwks.trim() && !isValidHttpsUrlClient(rsJwks)) {
      return setRealmError("Workload JWKS URL must be a valid HTTPS URL.")
    }
    try {
      await mut.updateRealmSettings.mutateAsync({
        realmId: effectiveRealmId,
        body: {
          credentialLifetimeHours: rsLifetime.trim() ? Number(rsLifetime) : null,
          requireCompliantPostureOnRenew: rsRequirePosture,
          workloadIdentityEnabled: rsWorkloadEnabled,
          workloadIssuerUrl: rsIssuer.trim() || null,
          workloadAudience: rsAudience.trim() || null,
          workloadJwksUrl: rsJwks.trim() || null,
          workloadAllowedTaints: rsTaints
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          workloadDefaultRole: rsRole,
        },
      })
      setRsDraftState(null)
      g.flash("Realm integration settings updated.")
    } catch (err) {
      setRealmError(errMsg(err, "Failed to save realm settings."))
    }
  }

  async function handleCreateForwarder(e: React.FormEvent) {
    e.preventDefault()
    setFormError(null)
    if (siemName.trim().length < 2 || !isValidHttpsUrlClient(siemUrl)) {
      return setFormError("Forwarder name (min 2 chars) and valid HTTPS endpoint URL are required.")
    }
    try {
      await mut.createForwarder.mutateAsync({
        name: siemName.trim(),
        kind: siemKind,
        enabled: true,
        endpointUrl: siemUrl.trim(),
        ...(siemToken ? { authToken: siemToken } : {}),
        enrichIdentity: siemEnrich,
      })
      setForwarderOpen(false)
      setSiemName("")
      setSiemUrl("")
      setSiemToken("")
      g.flash("SIEM forwarder added.")
    } catch (err) {
      setFormError(errMsg(err, "Failed to create SIEM forwarder."))
    }
  }

  const anyError =
    status.error ||
    connectors.error ||
    links.error ||
    mappings.error ||
    realmSettings.error ||
    forwarders.error
  const realmFormWritable =
    writable && Boolean(effectiveRealmId) && !realmSettings.isLoading && !realmSettings.error

  const deletePending =
    mut.deleteConnector.isPending ||
    mut.deleteLink.isPending ||
    mut.deleteMapping.isPending ||
    mut.deleteForwarder.isPending

  const shownDeleteError =
    shownDelete &&
    deleteError &&
    deleteError.kind === shownDelete.kind &&
    deleteError.id === shownDelete.id
      ? deleteError.message
      : null

  async function confirmPendingDelete() {
    const target = pendingDelete
    if (!target || deletePending) return
    setDeleteError(null)
    try {
      if (target.kind === "connector") {
        await mut.deleteConnector.mutateAsync(target.id)
        g.flash(`Deleted ${target.name}.`)
      } else if (target.kind === "link") {
        await mut.deleteLink.mutateAsync(target.id)
        g.flash("Identity link removed.")
      } else if (target.kind === "mapping") {
        await mut.deleteMapping.mutateAsync(target.id)
        g.flash("Mapping deleted.")
      } else {
        await mut.deleteForwarder.mutateAsync(target.id)
        g.flash(`Deleted ${target.name}.`)
      }
      setPendingDelete((cur) =>
        cur?.kind === target.kind && cur.id === target.id ? null : cur,
      )
    } catch (err) {
      const msg = errMsg(err, "Delete failed.")
      const cur = pendingDeleteRef.current
      if (cur?.kind === target.kind && cur.id === target.id) {
        setDeleteError({ kind: target.kind, id: target.id, message: msg })
      }
    }
  }

  const renderConnectorActions = (c: IdpConnectorView) => {
    const syncingThis = mut.syncConnector.isPending && mut.syncConnector.variables === c.id
    const disabledReason = !c.enabled
      ? "Connector is disabled"
      : mut.syncConnector.isPending
        ? "Sync already in progress"
        : null
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <Blocked reason={disabledReason}>
          <Button
            size="sm"
            variant="outline"
            className="max-md:h-11"
            disabled={Boolean(disabledReason)}
            onClick={() =>
              void mut.syncConnector
                .mutateAsync(c.id)
                .then((r) =>
                  g.flash(
                    r.error
                      ? `Sync failed: ${r.error}`
                      : `Synced ${r.updatedLinks} identity link(s).`,
                  ),
                )
                .catch((err) => g.flash(errMsg(err, "Sync failed.")))
            }
          >
            {syncingThis ? (
              <>
                <Spinner data-icon="inline-start" aria-hidden /> Syncing…
              </>
            ) : (
              <>
                <RefreshCwIcon className="size-3.5" /> Sync
              </>
            )}
          </Button>
        </Blocked>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="max-md:size-11"
                aria-label={`Delete connector ${c.name}`}
                onClick={() => {
                  setDeleteError(null)
                  setPendingDelete({ kind: "connector", id: c.id, name: c.name })
                }}
              />
            }
          >
            <Trash2Icon className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>Delete connector</TooltipContent>
        </Tooltip>
      </div>
    )
  }

  const renderLinkActions = (l: IdpIdentityLinkView) => {
    const label = nodeName(l.nodeId)
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="max-md:size-11"
                aria-label={`Remove link for ${label}`}
                onClick={() => {
                  setDeleteError(null)
                  setPendingDelete({ kind: "link", id: l.id, name: label })
                }}
              />
            }
          >
            <Trash2Icon className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>Remove identity link</TooltipContent>
        </Tooltip>
      </div>
    )
  }

  const renderMappingActions = (m: IdpPolicyMappingView) => (
    <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
      <Button
        size="sm"
        variant="outline"
        className="max-md:h-11"
        onClick={() =>
          void mut.compileMapping
            .mutateAsync({ id: m.id, dryRun: true })
            .then((res) => setPreview(res))
            .catch((err) => g.flash(errMsg(err, "Preview failed.")))
        }
      >
        <EyeIcon className="size-3.5" /> Preview
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="max-md:h-11"
        onClick={() =>
          void mut.compileMapping
            .mutateAsync({ id: m.id, dryRun: false })
            .then((res) => g.flash(`Compiled ${res.ruleCount} AnchorID rule(s).`))
            .catch((err) => g.flash(errMsg(err, "Compile failed.")))
        }
      >
        <PlayIcon className="size-3.5" /> Compile
      </Button>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              className="max-md:size-11"
              aria-label={`Delete mapping ${m.groupName}`}
              onClick={() => {
                setDeleteError(null)
                setPendingDelete({ kind: "mapping", id: m.id, name: m.groupName })
              }}
            />
          }
        >
          <Trash2Icon className="size-3.5" />
        </TooltipTrigger>
        <TooltipContent>Delete mapping</TooltipContent>
      </Tooltip>
    </div>
  )

  const renderForwarderActions = (f: SiemForwarderView) => {
    const exportingThis = mut.exportForwarder.isPending && mut.exportForwarder.variables === f.id
    const disabledReason = !f.enabled
      ? "Forwarder is disabled"
      : mut.exportForwarder.isPending
        ? "Export already in progress"
        : null
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <Blocked reason={disabledReason}>
          <Button
            size="sm"
            variant="outline"
            className="max-md:h-11"
            disabled={Boolean(disabledReason)}
            onClick={() =>
              void mut.exportForwarder
                .mutateAsync(f.id)
                .then((r) =>
                  g.flash(r.error ? `Export failed: ${r.error}` : `Exported ${r.sent} event(s).`),
                )
                .catch((err) => g.flash(errMsg(err, "Export failed.")))
            }
          >
            {exportingThis ? (
              <>
                <Spinner data-icon="inline-start" aria-hidden /> Exporting…
              </>
            ) : (
              <>
                <SendIcon className="size-3.5" /> Export now
              </>
            )}
          </Button>
        </Blocked>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="max-md:size-11"
                aria-label={`Delete forwarder ${f.name}`}
                onClick={() => {
                  setDeleteError(null)
                  setPendingDelete({ kind: "forwarder", id: f.id, name: f.name })
                }}
              />
            }
          >
            <Trash2Icon className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>Delete forwarder</TooltipContent>
        </Tooltip>
      </div>
    )
  }

  return (
    <Page className="flex-1">
      <PageHeader
        title="Integrations"
        description="Optional external IdP connectors, identity-to-node links, group policy compilers, workload JWT exchange, and SIEM export. Zero PII leaves Postgres onto anchor's wire."
        status={
          <Badge variant="outline" className={toneBadge[featureEnabled ? "ok" : "muted"]}>
            <StatusDot tone={featureEnabled ? "ok" : "muted"} />
            {featureEnabled ? "Connectors enabled" : "Offline (disabled)"}
          </Badge>
        }
      />

      {anyError ? (
        <ReadError
          title="Could not load integrations"
          error={anyError}
          retry={
            status.error
              ? status
              : connectors.error
                ? connectors
                : links.error
                  ? links
                  : mappings.error
                    ? mappings
                    : realmSettings.error
                      ? realmSettings
                      : forwarders
          }
        />
      ) : null}

      {status.data && !featureEnabled ? (
        <Card className="border-border bg-muted/40 p-4 text-sm">
          <div className="flex items-start gap-3">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="space-y-1">
              <p className="font-medium">Air-gapped offline mode active</p>
              <p className="text-muted-foreground">
                <code className="font-mono text-xs">GUARDIAN_IDP_CONNECTORS=off</code> disables all
                external IdP, SCIM, webhook, workload JWT, and SIEM calls. Set{" "}
                <code className="font-mono text-xs">GUARDIAN_IDP_CONNECTORS=on</code> in{" "}
                <code className="font-mono text-xs">secrets/.env</code> (or Helm{" "}
                <code className="font-mono text-xs">overlay.idpConnectors=true</code>) to enable changes.
              </p>
            </div>
          </div>
        </Card>
      ) : null}

      {status.isLoading ? (
        <Loading label="Loading integrations" />
      ) : !featureEnabled ? null : (
        <Tabs defaultValue="connectors" className="flex min-h-0 flex-1 flex-col gap-4">
          <TabsList
            aria-label="Integrations sections"
            className="max-w-full justify-start gap-1 overflow-x-auto group-data-horizontal/tabs:h-auto"
          >
            <TabsTrigger value="connectors" className="h-8 flex-none px-2.5 after:hidden">Connectors</TabsTrigger>
            <TabsTrigger value="links" className="h-8 flex-none px-2.5 after:hidden">Identity links</TabsTrigger>
            <TabsTrigger value="mappings" className="h-8 flex-none px-2.5 after:hidden">Policy mappings</TabsTrigger>
            <TabsTrigger value="realm" className="h-8 flex-none px-2.5 after:hidden">Realm &amp; workload</TabsTrigger>
            <TabsTrigger value="siem" className="h-8 flex-none px-2.5 after:hidden">SIEM forwarders</TabsTrigger>
          </TabsList>

          {/* --- Connectors --- */}
          <TabsContent value="connectors" className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                Connect Microsoft Entra ID / Intune / PIM or generic OIDC / SCIM 2.0 providers. Secrets are sealed with AES-256-GCM at rest and never returned.
              </p>
              {writable ? (
                <Button size="sm" onClick={() => { setFormError(null); setConnectorOpen(true) }}>
                  <PlusIcon className="size-4" /> Add connector
                </Button>
              ) : null}
            </div>
            {(connectors.data?.length ?? 0) === 0 ? (
              <EmptyState icon={<ShieldCheckIcon className="size-5" />} title="No IdP connectors configured">
                Add an Entra ID or OIDC/SCIM connector to synchronize user/device posture and compile group-based access policies.
              </EmptyState>
            ) : (
              <DataPanel>
                <SearchRefreshToolbar
                  searchValue={connQuery}
                  onSearchChange={setConnQuery}
                  searchPlaceholder="Name, provider or mode"
                  searchLabel="Search connectors"
                  hasFilters={Boolean(connNeedle)}
                  onClearFilters={() => setConnQuery("")}
                  refresh={refreshConnectors}
                  refreshLabel="Refresh connectors"
                />
                <div className={cn("flex-1", dataPanelBody)}>
                <ul aria-label="IdP connectors" className="divide-y md:hidden">
                  {connPager.pageRows.map((c) => (
                    <li key={c.id} className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                          <span className="truncate">{c.name}</span>
                          <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                            <StatusDot tone={c.enabled ? "ok" : "muted"} />
                            {c.enabled ? "Enabled" : "Disabled"}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">{IDP_KIND_LABEL[c.kind]}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>{c.failMode}</span>
                        {c.autoQuarantineOnNonCompliant ? <Badge variant="outline">Auto-quarantine</Badge> : null}
                        {c.autoBlockOnRevoke ? <Badge variant="outline">Auto-block</Badge> : null}
                        {c.autoRotateKeysOnRevoke ? <Badge variant="outline">Key rotation alert</Badge> : null}
                        {c.hasClientSecret ? <Badge variant="secondary">Client</Badge> : null}
                        {c.hasWebhookSecret ? <Badge variant="secondary">HMAC</Badge> : null}
                        {c.hasScimToken ? <Badge variant="secondary">SCIM</Badge> : null}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Last sync: {c.lastSyncAt ? ftime(c.lastSyncAt) : "Never"}
                      </div>
                      {c.lastSyncError ? <ProblemText>{c.lastSyncError}</ProblemText> : null}
                      {writable ? renderConnectorActions(c) : null}
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Name</TableHead>
                      <TableHead className={tableHead}>Provider</TableHead>
                      <TableHead className={tableHead}>Automation</TableHead>
                      <TableHead className={tableHead}>Secrets</TableHead>
                      <TableHead className={tableHead}>Last sync</TableHead>
                      {writable ? <TableHead className={tableHead} /> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {connPager.pageRows.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap items-center gap-2 font-medium">
                            <span>{c.name}</span>
                            <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                              <StatusDot tone={c.enabled ? "ok" : "muted"} />
                              {c.enabled ? "Enabled" : "Disabled"}
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground">{c.failMode}</div>
                        </TableCell>
                        <TableCell className={tableCell}>{IDP_KIND_LABEL[c.kind]}</TableCell>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap gap-1">
                            {c.autoQuarantineOnNonCompliant ? <Badge variant="outline">Auto-quarantine</Badge> : null}
                            {c.autoBlockOnRevoke ? <Badge variant="outline">Auto-block</Badge> : null}
                            {c.autoRotateKeysOnRevoke ? <Badge variant="outline">Key rotation alert</Badge> : null}
                            {!c.autoQuarantineOnNonCompliant && !c.autoBlockOnRevoke && !c.autoRotateKeysOnRevoke ? (
                              <span className="text-xs text-muted-foreground">Manual</span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap gap-1">
                            {c.hasClientSecret ? <Badge variant="secondary">Client</Badge> : null}
                            {c.hasWebhookSecret ? <Badge variant="secondary">HMAC</Badge> : null}
                            {c.hasScimToken ? <Badge variant="secondary">SCIM</Badge> : null}
                          </div>
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div className="text-xs">
                            {c.lastSyncAt ? ftime(c.lastSyncAt) : "Never"}
                          </div>
                          {c.lastSyncError ? <ProblemText className="mt-1">{c.lastSyncError}</ProblemText> : null}
                        </TableCell>
                        {writable ? (
                          <TableCell className={tableCell}>{renderConnectorActions(c)}</TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {filteredConnectors.length === 0 && (
                  <NoMatch onClear={() => setConnQuery("")}>No connectors match.</NoMatch>
                )}
                </div>
                {filteredConnectors.length > 0 && <DataPager pager={connPager.pager} />}
              </DataPanel>
            )}
          </TabsContent>

          {/* --- Identity links --- */}
          <TabsContent value="links" className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                Links stay strictly in Postgres to map external users, devices, and groups to local node AnchorIDs.
              </p>
              {writable ? (
                <Button
                  size="sm"
                  disabled={(connectors.data?.length ?? 0) === 0}
                  onClick={() => { setFormError(null); setLinkOpen(true) }}
                >
                  <Link2Icon className="size-4" /> Link node
                </Button>
              ) : null}
            </div>
            {(links.data?.length ?? 0) === 0 ? (
              <EmptyState icon={<Link2Icon className="size-5" />} title="No identity links yet">
                Link a node to an IdP user or Intune device so posture drops and group mappings resolve cleanly.
              </EmptyState>
            ) : (
              <DataPanel>
                <SearchRefreshToolbar
                  searchValue={linkQuery}
                  onSearchChange={setLinkQuery}
                  searchPlaceholder="Node, AnchorID, identity or group"
                  searchLabel="Search identity links"
                  hasFilters={Boolean(linkNeedle)}
                  onClearFilters={() => setLinkQuery("")}
                  refresh={refreshLinks}
                  refreshLabel="Refresh identity links"
                />
                <div className={cn("flex-1", dataPanelBody)}>
                <ul aria-label="Identity links" className="divide-y md:hidden">
                  {linkPager.pageRows.map((l) => (
                    <li key={l.id} className="space-y-1.5 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium">{nodeName(l.nodeId)}</div>
                          <div className="font-mono text-xs text-muted-foreground">{short(l.anchorId)}</div>
                        </div>
                        <Badge
                          variant="outline"
                          className={
                            toneBadge[
                              l.userDisabled || l.postureState === "non_compliant"
                                ? "bad"
                                : l.postureState === "compliant"
                                  ? "ok"
                                  : "muted"
                            ]
                          }
                        >
                          {l.userDisabled ? "Disabled" : POSTURE_LABEL[l.postureState]}
                        </Badge>
                      </div>
                      <div className="text-xs">
                        {l.upn ?? l.externalUserId ?? "—"}
                        {l.externalDeviceId ? ` · Device: ${l.externalDeviceId}` : ""}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        <span>{connectorName(l.connectorId)}</span>
                        {l.groups.map((grp) => (
                          <Badge key={grp} variant="outline">{grp}</Badge>
                        ))}
                      </div>
                      {writable ? renderLinkActions(l) : null}
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Node / AnchorID</TableHead>
                      <TableHead className={tableHead}>Identity</TableHead>
                      <TableHead className={tableHead}>Groups</TableHead>
                      <TableHead className={tableHead}>Posture</TableHead>
                      <TableHead className={tableHead}>Connector</TableHead>
                      {writable ? <TableHead className={tableHead} /> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {linkPager.pageRows.map((l) => (
                      <TableRow key={l.id}>
                        <TableCell className={tableCell}>
                          <div className="font-medium">{nodeName(l.nodeId)}</div>
                          <div className="font-mono text-xs text-muted-foreground">{short(l.anchorId)}</div>
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div>{l.upn ?? l.externalUserId ?? "—"}</div>
                          {l.externalDeviceId ? (
                            <div className="text-xs text-muted-foreground">Device: {l.externalDeviceId}</div>
                          ) : null}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap gap-1">
                            {l.groups.length > 0 ? l.groups.map((grp) => <Badge key={grp} variant="outline">{grp}</Badge>) : <span className="text-xs text-muted-foreground">—</span>}
                          </div>
                        </TableCell>
                        <TableCell className={tableCell}>
                          <Badge
                            variant="outline"
                            className={
                              toneBadge[
                                l.userDisabled || l.postureState === "non_compliant"
                                  ? "bad"
                                  : l.postureState === "compliant"
                                    ? "ok"
                                    : "muted"
                              ]
                            }
                          >
                            {l.userDisabled ? "Disabled" : POSTURE_LABEL[l.postureState]}
                          </Badge>
                        </TableCell>
                        <TableCell className={tableCell}>{connectorName(l.connectorId)}</TableCell>
                        {writable ? (
                          <TableCell className={tableCell}>{renderLinkActions(l)}</TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {filteredLinks.length === 0 && (
                  <NoMatch onClear={() => setLinkQuery("")}>No identity links match.</NoMatch>
                )}
                </div>
                {filteredLinks.length > 0 && <DataPager pager={linkPager.pager} />}
              </DataPanel>
            )}
          </TabsContent>

          {/* --- Policy mappings --- */}
          <TabsContent value="mappings" className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                Compile IdP group rules into standard <code className="font-mono text-xs">PolicyRules</code> or <code className="font-mono text-xs">PolicyDataACL</code> entries referencing AnchorIDs only.
              </p>
              {writable ? (
                <Button
                  size="sm"
                  disabled={(connectors.data?.length ?? 0) === 0}
                  onClick={() => { setFormError(null); setMappingOpen(true) }}
                >
                  <PlusIcon className="size-4" /> New mapping
                </Button>
              ) : null}
            </div>
            {(mappings.data?.length ?? 0) === 0 ? (
              <EmptyState icon={<ShieldCheckIcon className="size-5" />} title="No group policy mappings">
                Create a mapping to translate IdP group membership into AnchorID-scoped network rules or data bucket ACLs.
              </EmptyState>
            ) : (
              <DataPanel>
                <SearchRefreshToolbar
                  searchValue={mapQuery}
                  onSearchChange={setMapQuery}
                  searchPlaceholder="Group, target, realm or connector"
                  searchLabel="Search policy mappings"
                  hasFilters={Boolean(mapNeedle)}
                  onClearFilters={() => setMapQuery("")}
                  refresh={refreshMappings}
                  refreshLabel="Refresh policy mappings"
                />
                <div className={cn("flex-1", dataPanelBody)}>
                <ul aria-label="Policy mappings" className="divide-y md:hidden">
                  {mapPager.pageRows.map((m) => (
                    <li key={m.id} className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium">{m.groupName}</div>
                          <div className="text-xs text-muted-foreground">
                            {connectorName(m.connectorId)} · {realmName(m.realmId)}
                          </div>
                        </div>
                        <Badge variant="outline">{MAPPING_TARGET_LABEL[m.targetKind]}</Badge>
                      </div>
                      {m.targetKey ? <div className="font-mono text-xs text-muted-foreground">{m.targetKey}</div> : null}
                      <div className="text-xs text-muted-foreground">
                        Last compiled: {m.lastCompiledAt ? `${ftime(m.lastCompiledAt)} (${m.lastCompiledCount} anchors)` : "Never"}
                      </div>
                      {writable ? renderMappingActions(m) : null}
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Group</TableHead>
                      <TableHead className={tableHead}>Target</TableHead>
                      <TableHead className={tableHead}>Realm</TableHead>
                      <TableHead className={tableHead}>Last compiled</TableHead>
                      {writable ? <TableHead className={tableHead} /> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {mapPager.pageRows.map((m) => (
                      <TableRow key={m.id}>
                        <TableCell className={tableCell}>
                          <div className="font-medium">{m.groupName}</div>
                          <div className="text-xs text-muted-foreground">{connectorName(m.connectorId)}</div>
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div>{MAPPING_TARGET_LABEL[m.targetKind]}</div>
                          {m.targetKey ? (
                            <div className="font-mono text-xs text-muted-foreground">{m.targetKey}</div>
                          ) : null}
                        </TableCell>
                        <TableCell className={tableCell}>{realmName(m.realmId)}</TableCell>
                        <TableCell className={tableCell}>
                          <div className="text-xs">
                            {m.lastCompiledAt ? `${ftime(m.lastCompiledAt)} (${m.lastCompiledCount} anchors)` : "Never"}
                          </div>
                        </TableCell>
                        {writable ? (
                          <TableCell className={tableCell}>{renderMappingActions(m)}</TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {filteredMappings.length === 0 && (
                  <NoMatch onClear={() => setMapQuery("")}>No policy mappings match.</NoMatch>
                )}
                </div>
                {filteredMappings.length > 0 && <DataPager pager={mapPager.pager} />}
              </DataPanel>
            )}
          </TabsContent>

          {/* --- Realm settings & Workload Identity --- */}
          <TabsContent value="realm" className="space-y-4">
            <Card className="p-5">
              <form onSubmit={handleSaveRealmSettings} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium">Per-realm renewal &amp; workload identity</h3>
                    <p className="text-xs text-muted-foreground">
                      Shorten node credential lifetimes, enforce compliant posture on renewal, or allow OIDC workload JWT commissioning.
                    </p>
                  </div>
                  <NativeSelect
                    aria-label="Select realm"
                    value={effectiveRealmId}
                    onChange={(e) => {
                      setSelectedRealmId(e.target.value)
                      setRsDraftState(null)
                      setRealmError(null)
                    }}
                  >
                    {activeRealms.map((r) => (
                      <NativeSelectOption key={r.id} value={r.id}>{r.name}</NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>

                {realmError ? <ProblemText>{realmError}</ProblemText> : null}

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="rs-lifetime">Credential lifetime cap (hours)</FieldLabel>
                    <Input
                      id="rs-lifetime"
                      type="number"
                      min={1}
                      max={2160}
                      placeholder="Default (90 days)"
                      value={rsLifetime}
                      onChange={(e) => updateRsDraft({ lifetime: e.target.value })}
                      disabled={!realmFormWritable}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="rs-role">Workload default role</FieldLabel>
                    <NativeSelect
                      id="rs-role"
                      value={rsRole}
                      onChange={(e) =>
                        updateRsDraft({ role: e.target.value as "member" | "gateway" | "observer" })
                      }
                      disabled={!realmFormWritable}
                    >
                      <NativeSelectOption value="member">member</NativeSelectOption>
                      <NativeSelectOption value="gateway">gateway</NativeSelectOption>
                      <NativeSelectOption value="observer">observer</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                </div>

                <div className="flex flex-wrap gap-6">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={rsRequirePosture}
                      onCheckedChange={(v) => updateRsDraft({ requirePosture: v === true })}
                      disabled={!realmFormWritable}
                    />
                    Require compliant posture on renew
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={rsWorkloadEnabled}
                      onCheckedChange={(v) => updateRsDraft({ workloadEnabled: v === true })}
                      disabled={!realmFormWritable}
                    />
                    Enable OIDC workload identity JWT exchange
                  </label>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="rs-issuer">Workload issuer URL</FieldLabel>
                    <Input
                      id="rs-issuer"
                      placeholder="https://token.actions.githubusercontent.com"
                      value={rsIssuer}
                      onChange={(e) => updateRsDraft({ issuer: e.target.value })}
                      disabled={!realmFormWritable}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="rs-audience">Workload audience</FieldLabel>
                    <Input
                      id="rs-audience"
                      placeholder="api://guardian"
                      value={rsAudience}
                      onChange={(e) => updateRsDraft({ audience: e.target.value })}
                      disabled={!realmFormWritable}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="rs-jwks">Workload JWKS URL</FieldLabel>
                    <Input
                      id="rs-jwks"
                      placeholder="https://token.actions.githubusercontent.com/.well-known/jwks"
                      value={rsJwks}
                      onChange={(e) => updateRsDraft({ jwks: e.target.value })}
                      disabled={!realmFormWritable}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="rs-taints">Allowed taints (comma-separated)</FieldLabel>
                    <Input
                      id="rs-taints"
                      placeholder="ci, workload"
                      value={rsTaints}
                      onChange={(e) => updateRsDraft({ taints: e.target.value })}
                      disabled={!realmFormWritable}
                    />
                  </Field>
                </div>

                {writable ? (
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      disabled={!realmFormWritable || mut.updateRealmSettings.isPending}
                    >
                      Save realm settings
                    </Button>
                  </div>
                ) : null}
              </form>
            </Card>
          </TabsContent>

          {/* --- SIEM forwarders --- */}
          <TabsContent value="siem" className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                Forward control and data audit batches to HTTPS webhooks, Microsoft Sentinel, or Splunk HEC with optional UPN &amp; PIM ticket enrichment.
              </p>
              {writable ? (
                <Button size="sm" onClick={() => { setFormError(null); setForwarderOpen(true) }}>
                  <PlusIcon className="size-4" /> Add forwarder
                </Button>
              ) : null}
            </div>
            {(forwarders.data?.length ?? 0) === 0 ? (
              <EmptyState icon={<SendIcon className="size-5" />} title="No SIEM forwarders configured">
                Add a webhook, Sentinel, or Splunk HEC destination to export enriched audit events.
              </EmptyState>
            ) : (
              <DataPanel>
                <SearchRefreshToolbar
                  searchValue={siemQuery}
                  onSearchChange={setSiemQuery}
                  searchPlaceholder="Name, kind or endpoint"
                  searchLabel="Search SIEM forwarders"
                  hasFilters={Boolean(siemNeedle)}
                  onClearFilters={() => setSiemQuery("")}
                  refresh={refreshForwarders}
                  refreshLabel="Refresh SIEM forwarders"
                />
                <div className={cn("flex-1", dataPanelBody)}>
                <ul aria-label="SIEM forwarders" className="divide-y md:hidden">
                  {siemPager.pageRows.map((f) => (
                    <li key={f.id} className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                          <span className="truncate">{f.name}</span>
                          <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                            <StatusDot tone={f.enabled ? "ok" : "muted"} />
                            {f.enabled ? "Enabled" : "Disabled"}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">{SIEM_KIND_LABEL[f.kind]}</span>
                      </div>
                      <div className="truncate font-mono text-xs text-muted-foreground">{f.endpointUrl}</div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {f.enrichIdentity ? <Badge variant="outline">Identity + PIM</Badge> : <span>AnchorID only</span>}
                        <span>Last export: {f.lastExportAt ? `${ftime(f.lastExportAt)} (${f.lastExportCount} events)` : "Never"}</span>
                      </div>
                      {f.lastExportError ? <ProblemText>{f.lastExportError}</ProblemText> : null}
                      {writable ? renderForwarderActions(f) : null}
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Name</TableHead>
                      <TableHead className={tableHead}>Kind</TableHead>
                      <TableHead className={tableHead}>Enrichment</TableHead>
                      <TableHead className={tableHead}>Last export</TableHead>
                      {writable ? <TableHead className={tableHead} /> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {siemPager.pageRows.map((f) => (
                      <TableRow key={f.id}>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap items-center gap-2 font-medium">
                            <span>{f.name}</span>
                            <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                              <StatusDot tone={f.enabled ? "ok" : "muted"} />
                              {f.enabled ? "Enabled" : "Disabled"}
                            </span>
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">{f.endpointUrl}</div>
                        </TableCell>
                        <TableCell className={tableCell}>{SIEM_KIND_LABEL[f.kind]}</TableCell>
                        <TableCell className={tableCell}>
                          {f.enrichIdentity ? <Badge variant="outline">Identity + PIM</Badge> : <span className="text-xs text-muted-foreground">AnchorID only</span>}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div className="text-xs">
                            {f.lastExportAt ? `${ftime(f.lastExportAt)} (${f.lastExportCount} events)` : "Never"}
                          </div>
                          {f.lastExportError ? <ProblemText className="mt-1">{f.lastExportError}</ProblemText> : null}
                        </TableCell>
                        {writable ? (
                          <TableCell className={tableCell}>{renderForwarderActions(f)}</TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {filteredForwarders.length === 0 && (
                  <NoMatch onClear={() => setSiemQuery("")}>No SIEM forwarders match.</NoMatch>
                )}
                </div>
                {filteredForwarders.length > 0 && <DataPager pager={siemPager.pager} />}
              </DataPanel>
            )}
          </TabsContent>
        </Tabs>
      )}

      {/* --- Dialog: Add Connector --- */}
      <Dialog
        open={connectorOpen}
        onOpenChange={(o) => {
          setConnectorOpen(o)
          if (!o) {
            setFormError(null)
            setConnSecret("")
            setConnWebhookSecret("")
            setConnScimToken("")
          }
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add IdP connector</DialogTitle>
            <DialogDescription>Configure an external Entra ID, OIDC, or SCIM 2.0 connector. Only public HTTPS URLs are accepted.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateConnector} className="space-y-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <Field>
              <FieldLabel htmlFor="conn-name">Name</FieldLabel>
              <Input id="conn-name" value={connName} onChange={(e) => setConnName(e.target.value)} placeholder="corp-entra" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="conn-kind">Provider</FieldLabel>
                <NativeSelect id="conn-kind" value={connKind} onChange={(e) => setConnKind(e.target.value as IdpConnectorKind)}>
                  <NativeSelectOption value="entra">Microsoft Entra ID / Intune</NativeSelectOption>
                  <NativeSelectOption value="oidc">Generic OIDC</NativeSelectOption>
                  <NativeSelectOption value="scim">Generic SCIM 2.0</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="conn-failmode">Offline behavior</FieldLabel>
                <NativeSelect id="conn-failmode" value={connFailMode} onChange={(e) => setConnFailMode(e.target.value as IdpFailMode)}>
                  <NativeSelectOption value="fail-open-offline">fail-open-offline</NativeSelectOption>
                  <NativeSelectOption value="fail-closed">fail-closed</NativeSelectOption>
                </NativeSelect>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="conn-issuer">Issuer URL</FieldLabel>
              <Input id="conn-issuer" value={connIssuer} onChange={(e) => setConnIssuer(e.target.value)} placeholder="https://login.microsoftonline.com/<tenant>/v2.0" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="conn-tenant">Tenant ID</FieldLabel>
                <Input id="conn-tenant" value={connTenant} onChange={(e) => setConnTenant(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="conn-client">Client ID</FieldLabel>
                <Input id="conn-client" value={connClientId} onChange={(e) => setConnClientId(e.target.value)} />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="conn-secret">Client secret</FieldLabel>
                <Input id="conn-secret" type="password" value={connSecret} onChange={(e) => setConnSecret(e.target.value)} autoComplete="off" />
              </Field>
              <Field>
                <FieldLabel htmlFor="conn-webhook">Webhook HMAC secret (min 16 chars)</FieldLabel>
                <Input id="conn-webhook" type="password" value={connWebhookSecret} onChange={(e) => setConnWebhookSecret(e.target.value)} autoComplete="off" />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="conn-scim">SCIM bearer token (min 16 chars)</FieldLabel>
              <Input id="conn-scim" type="password" value={connScimToken} onChange={(e) => setConnScimToken(e.target.value)} autoComplete="off" />
            </Field>
            <div className="flex flex-wrap gap-4 pt-1 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={connAutoQuarantine} onCheckedChange={(v) => setConnAutoQuarantine(v === true)} />
                Auto-quarantine non-compliant
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={connAutoBlock} onCheckedChange={(v) => setConnAutoBlock(v === true)} />
                Auto-block on revoke
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={connAutoRotate} onCheckedChange={(v) => setConnAutoRotate(v === true)} />
                Key rotation alert
              </label>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setFormError(null)
                  setConnSecret("")
                  setConnWebhookSecret("")
                  setConnScimToken("")
                  setConnectorOpen(false)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={mut.createConnector.isPending}>Add connector</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* --- Dialog: Link Node --- */}
      <Dialog
        open={linkOpen}
        onOpenChange={(o) => {
          setLinkOpen(o)
          if (!o) setFormError(null)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Link node identity</DialogTitle>
            <DialogDescription>Associate an overlay node with an external IdP user, device, and group set. Stored strictly in Postgres.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveLink} className="space-y-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="link-conn">Connector</FieldLabel>
                <NativeSelect id="link-conn" value={effectiveLinkConnectorId} onChange={(e) => setLinkConnectorId(e.target.value)}>
                  {connectors.data?.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="link-node">Node</FieldLabel>
                <NativeSelect id="link-node" value={effectiveLinkNodeId} onChange={(e) => setLinkNodeId(e.target.value)}>
                  {g.nodes.map((n) => <NativeSelectOption key={n.id} value={n.id}>{n.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="link-upn">UPN</FieldLabel>
                <Input id="link-upn" value={linkUpn} onChange={(e) => setLinkUpn(e.target.value)} placeholder="user@contoso.example" />
              </Field>
              <Field>
                <FieldLabel htmlFor="link-uid">External user ID</FieldLabel>
                <Input id="link-uid" value={linkExternalUserId} onChange={(e) => setLinkExternalUserId(e.target.value)} />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="link-dev">External device ID</FieldLabel>
                <Input id="link-dev" value={linkDeviceId} onChange={(e) => setLinkDeviceId(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="link-posture">Posture</FieldLabel>
                <NativeSelect id="link-posture" value={linkPosture} onChange={(e) => setLinkPosture(e.target.value as IdpPostureState)}>
                  <NativeSelectOption value="compliant">Compliant</NativeSelectOption>
                  <NativeSelectOption value="non_compliant">Non-compliant</NativeSelectOption>
                  <NativeSelectOption value="unknown">Unknown</NativeSelectOption>
                </NativeSelect>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="link-groups">Groups (comma-separated)</FieldLabel>
              <Input id="link-groups" value={linkGroups} onChange={(e) => setLinkGroups(e.target.value)} placeholder="finance-readers, secops-admins" />
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setFormError(null)
                  setLinkOpen(false)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={mut.upsertLink.isPending}>Save link</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* --- Dialog: New Policy Mapping --- */}
      <Dialog
        open={mappingOpen}
        onOpenChange={(o) => {
          setMappingOpen(o)
          if (!o) setFormError(null)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New policy mapping</DialogTitle>
            <DialogDescription>Translate an IdP group into AnchorID-scoped network rules or a data bucket ACL.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateMapping} className="space-y-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="map-conn">Connector</FieldLabel>
                <NativeSelect id="map-conn" value={effectiveMapConnectorId} onChange={(e) => setMapConnectorId(e.target.value)}>
                  {connectors.data?.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="map-realm">Realm</FieldLabel>
                <NativeSelect id="map-realm" value={effectiveMapRealmId} onChange={(e) => setMapRealmId(e.target.value)}>
                  {activeRealms.map((r) => <NativeSelectOption key={r.id} value={r.id}>{r.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="map-group">IdP group name</FieldLabel>
              <Input id="map-group" value={mapGroup} onChange={(e) => setMapGroup(e.target.value)} placeholder="finance-readers" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="map-kind">Target kind</FieldLabel>
                <NativeSelect
                  id="map-kind"
                  value={mapKind}
                  onChange={(e) => {
                    const next = e.target.value as IdpMappingTargetKind
                    setMapKind(next)
                    if (next === "network-rules") setMapTargetKey("")
                  }}
                >
                  <NativeSelectOption value="data-acl">Data bucket ACL</NativeSelectOption>
                  <NativeSelectOption value="network-rules">Network rules</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="map-key">Bucket name (data ACL only)</FieldLabel>
                <Input id="map-key" value={mapTargetKey} onChange={(e) => setMapTargetKey(e.target.value)} placeholder="finance-ledger" disabled={mapKind !== "data-acl"} />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="map-action">Action</FieldLabel>
                <NativeSelect id="map-action" value={mapAction} onChange={(e) => setMapAction(e.target.value as "allow" | "deny")}>
                  <NativeSelectOption value="allow">Allow</NativeSelectOption>
                  <NativeSelectOption value="deny">Deny</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="map-ops">Ops (data ACL)</FieldLabel>
                <Input id="map-ops" value={mapOps} onChange={(e) => setMapOps(e.target.value)} placeholder="get,list" disabled={mapKind !== "data-acl"} />
              </Field>
              <Field>
                <FieldLabel htmlFor="map-prio">Priority</FieldLabel>
                <Input id="map-prio" type="number" min={0} max={65535} value={mapPriority} onChange={(e) => setMapPriority(e.target.value)} />
              </Field>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setFormError(null)
                  setMappingOpen(false)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={mut.createMapping.isPending}>Create mapping</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* --- Dialog: Dry-run preview --- */}
      <Dialog open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Dry-run compile preview</DialogTitle>
            <DialogDescription>
              Group <strong>{preview?.groupName}</strong> resolves to {preview?.ruleCount ?? 0} compliant AnchorID(s) — zero UPNs or group names are published to anchor.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-60 space-y-1 overflow-y-auto overflow-x-auto rounded-md border bg-muted/30 p-3 font-mono text-xs break-all">
            {(preview?.matchedAnchorIds.length ?? 0) === 0 ? (
              <span className="text-muted-foreground">No compliant, active nodes matched this group.</span>
            ) : (
              preview?.matchedAnchorIds.map((id) => <div key={id}>{id}</div>)
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreview(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --- Dialog: Add SIEM Forwarder --- */}
      <Dialog
        open={forwarderOpen}
        onOpenChange={(o) => {
          setForwarderOpen(o)
          if (!o) {
            setFormError(null)
            setSiemToken("")
          }
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add SIEM forwarder</DialogTitle>
            <DialogDescription>Export control and data audit events over HTTPS with optional identity enrichment.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateForwarder} className="space-y-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="siem-name">Name</FieldLabel>
                <Input id="siem-name" value={siemName} onChange={(e) => setSiemName(e.target.value)} placeholder="sentinel-primary" />
              </Field>
              <Field>
                <FieldLabel htmlFor="siem-kind">Destination</FieldLabel>
                <NativeSelect id="siem-kind" value={siemKind} onChange={(e) => setSiemKind(e.target.value as SiemForwarderKind)}>
                  <NativeSelectOption value="sentinel">Microsoft Sentinel</NativeSelectOption>
                  <NativeSelectOption value="splunk">Splunk HEC</NativeSelectOption>
                  <NativeSelectOption value="webhook">HTTPS Webhook</NativeSelectOption>
                </NativeSelect>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="siem-url">HTTPS endpoint URL</FieldLabel>
              <Input id="siem-url" value={siemUrl} onChange={(e) => setSiemUrl(e.target.value)} placeholder="https://siem.example.com/ingest" />
            </Field>
            <Field>
              <FieldLabel htmlFor="siem-token">Auth / HEC token</FieldLabel>
              <Input id="siem-token" type="password" value={siemToken} onChange={(e) => setSiemToken(e.target.value)} autoComplete="off" />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={siemEnrich} onCheckedChange={(v) => setSiemEnrich(v === true)} />
              Enrich with UPN, device posture, and PIM ticket ID before egress
            </label>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setFormError(null)
                  setSiemToken("")
                  setForwarderOpen(false)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={mut.createForwarder.isPending}>Add forwarder</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {/* --- Dialog: Confirm Delete --- */}
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(o) => {
          if (!o && !deletePending) {
            setDeleteError(null)
            setPendingDelete(null)
          }
        }}
        onOpenChangeComplete={(o) => {
          if (!o) {
            forgetDelete()
            setDeleteError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {shownDelete?.kind === "connector"
                ? "Delete connector"
                : shownDelete?.kind === "link"
                  ? "Remove identity link"
                  : shownDelete?.kind === "mapping"
                    ? "Delete policy mapping"
                    : shownDelete?.kind === "forwarder"
                      ? "Delete SIEM forwarder"
                      : null}
            </DialogTitle>
            <DialogDescription>
              {shownDelete?.kind === "connector" ? (
                <>
                  This deletes <span className="font-medium text-foreground">{shownDelete.name}</span> and removes its synced identity links and policy mappings immediately.
                </>
              ) : shownDelete?.kind === "link" ? (
                <>
                  This removes the external identity link for{" "}
                  <span className="font-medium text-foreground">{shownDelete.name}</span> immediately.
                </>
              ) : shownDelete?.kind === "mapping" ? (
                <>
                  This deletes the policy mapping for{" "}
                  <span className="font-medium text-foreground">{shownDelete.name}</span>.
                </>
              ) : shownDelete?.kind === "forwarder" ? (
                <>
                  This deletes SIEM forwarder{" "}
                  <span className="font-medium text-foreground">{shownDelete.name}</span> and stops future audit exports to its endpoint.
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          {shownDelete?.kind === "mapping" ? (
            <ConsequenceList
              items={[
                {
                  key: "now",
                  when: "Now",
                  what: "Removes this mapping's compiled rules from its active target policy, and deletes the policy itself if no rules remain (unless paused or leaving a mixed default-deny policy empty).",
                },
                {
                  key: "kept",
                  when: "Kept",
                  what: "Rules owned by other mappings or authored manually stay on the target policy.",
                },
                {
                  key: "undo",
                  when: "Undo",
                  what: "Cannot be undone. Recreating the mapping requires entering its configuration again and recompiling.",
                },
              ]}
            />
          ) : null}
          {shownDeleteError ? <ProblemText>{shownDeleteError}</ProblemText> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deletePending}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => {
                if (deletePending) return
                setDeleteError(null)
                setPendingDelete(null)
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deletePending}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => void confirmPendingDelete()}
            >
              {deletePending && <Spinner data-icon="inline-start" aria-hidden />}
              {deletePending
                ? "Deleting…"
                : shownDelete?.kind === "link"
                  ? "Remove link"
                  : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}
