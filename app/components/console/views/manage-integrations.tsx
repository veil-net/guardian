"use client"

import * as React from "react"
import { cn } from "cn"
import {
  AlertTriangleIcon,
  EyeIcon,
  Link2Icon,
  PencilIcon,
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
import { PendingButton } from "@/components/console/pending-button"
import {
  IdpCompilePreviewDialog,
  IdpMappingDialog,
  idpMappingDeleteConsequences,
} from "@/components/console/idp/policy-mappings-panel"
import {
  Blocked,
  dataPanelBody,
  Loading,
  Page,
  PageHeader,
  ReasonTooltip,
  scrollDialog,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useLatest, useMountedRef } from "@/hooks/use-latest"
import {
  idpFilterKey,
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
  type IdpConnectorKind,
  type IdpConnectorView,
  type IdpFailMode,
  type IdpIdentityLinkView,
  type IdpPolicyMappingView,
  type IdpPostureState,
  type SiemForwarderKind,
  type SiemForwarderView,
} from "@/lib/guardian/idp"
import { toneBadge } from "@/lib/guardian/tone"

export function ManageIntegrationsView() {
  const g = useConsole()
  const mounted = useMountedRef()
  const canRead = g.can.idpRead
  const canWrite = g.can.idpWrite

  // Controlled active tab so inactive tabs do not fire redundant requests on load.
  const [activeTab, setActiveTab] = React.useState<"connectors" | "links" | "mappings" | "realm" | "siem">("connectors")

  // Server-side filters for links and mappings
  const [linkConnectorFilter, setLinkConnectorFilter] = React.useState("")
  const [linkRealmFilter, setLinkRealmFilter] = React.useState("")
  const [mapConnectorFilter, setMapConnectorFilter] = React.useState("")
  const [mapRealmFilter, setMapRealmFilter] = React.useState("")

  const status = useIdpStatus(canRead)
  const featureEnabled = status.data?.enabled ?? false
  const canReadEnabled = canRead && featureEnabled
  const connectors = useIdpConnectors(canReadEnabled)

  const activeRealms = React.useMemo(
    () => g.realms.filter((r) => r.status === "active"),
    [g.realms],
  )

  const effectiveLinkConnectorFilter = connectors.data?.some((c) => c.id === linkConnectorFilter)
    ? linkConnectorFilter
    : ""
  const effectiveLinkRealmFilter = activeRealms.some((r) => r.id === linkRealmFilter)
    ? linkRealmFilter
    : ""
  const effectiveMapConnectorFilter = connectors.data?.some((c) => c.id === mapConnectorFilter)
    ? mapConnectorFilter
    : ""
  const effectiveMapRealmFilter = activeRealms.some((r) => r.id === mapRealmFilter)
    ? mapRealmFilter
    : ""

  const linkFilters = React.useMemo(
    () => ({
      ...(effectiveLinkConnectorFilter ? { connectorId: effectiveLinkConnectorFilter } : {}),
      ...(effectiveLinkRealmFilter ? { realmId: effectiveLinkRealmFilter } : {}),
    }),
    [effectiveLinkConnectorFilter, effectiveLinkRealmFilter],
  )
  const mapFilters = React.useMemo(
    () => ({
      ...(effectiveMapConnectorFilter ? { connectorId: effectiveMapConnectorFilter } : {}),
      ...(effectiveMapRealmFilter ? { realmId: effectiveMapRealmFilter } : {}),
    }),
    [effectiveMapConnectorFilter, effectiveMapRealmFilter],
  )

  const links = useIdpLinks(canReadEnabled && activeTab === "links", linkFilters)
  const mappings = useIdpMappings(canReadEnabled && activeTab === "mappings", mapFilters)
  const forwarders = useSiemForwarders(canReadEnabled && activeTab === "siem")
  const mut = useIdpMutations()
  const refreshConnectors = useRefresh([idpKeys.connectors])
  const refreshLinks = useRefresh([idpFilterKey(idpKeys.links, linkFilters)])
  const refreshMappings = useRefresh([idpFilterKey(idpKeys.mappings, mapFilters)])
  const refreshForwarders = useRefresh([idpKeys.siem])

  const [selectedRealmId, setSelectedRealmId] = React.useState<string>("")
  const effectiveRealmId = activeRealms.some((r) => r.id === selectedRealmId)
    ? selectedRealmId
    : (activeRealms[0]?.id ?? "")
  const realmSettings = useIdpRealmSettings(
    effectiveRealmId || null,
    canReadEnabled && activeTab === "realm",
  )

  const writable = canWrite && featureEnabled

  // Dialog states
  const [connectorOpen, setConnectorOpen] = React.useState(false)
  const [editingConnector, setEditingConnector] = React.useState<IdpConnectorView | null>(null)
  const [linkOpen, setLinkOpen] = React.useState(false)
  const [editingLink, setEditingLink] = React.useState<IdpIdentityLinkView | null>(null)
  const [mappingOpen, setMappingOpen] = React.useState(false)
  const [editingMapping, setEditingMapping] = React.useState<IdpPolicyMappingView | null>(null)
  const [previewMapping, setPreviewMapping] = React.useState<IdpPolicyMappingView | null>(null)
  const [forwarderOpen, setForwarderOpen] = React.useState(false)
  const [editingForwarder, setEditingForwarder] = React.useState<SiemForwarderView | null>(null)
  const previewLinks = useIdpLinks(
    writable && Boolean(previewMapping),
    previewMapping
      ? { connectorId: previewMapping.connectorId, realmId: previewMapping.realmId }
      : undefined,
  )
  const editingConnectorIdRef = React.useRef<string | null>(null)
  const connectorOpenSeqRef = React.useRef(0)
  const editingLinkIdRef = React.useRef<string | null>(null)
  const editingForwarderIdRef = React.useRef<string | null>(null)
  const forwarderOpenSeqRef = React.useRef(0)
  React.useEffect(() => {
    editingConnectorIdRef.current = editingConnector?.id ?? null
  }, [editingConnector])
  React.useEffect(() => {
    editingLinkIdRef.current = editingLink?.id ?? null
  }, [editingLink])
  React.useEffect(() => {
    editingForwarderIdRef.current = editingForwarder?.id ?? null
  }, [editingForwarder])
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
  const deleteInFlightRef = React.useRef(false)
  const saveConnectorInFlightRef = React.useRef(false)
  const saveLinkInFlightRef = React.useRef(false)
  const saveRealmSettingsInFlightRef = React.useRef(false)
  const saveForwarderInFlightRef = React.useRef(false)
  const syncInFlightRef = React.useRef(false)
  const compileInFlightRef = React.useRef(false)
  const exportInFlightRef = React.useRef(false)
  const [deleteError, setDeleteError] = React.useState<{
    kind: "connector" | "link" | "mapping" | "forwarder"
    id: string
    message: string
  } | null>(null)
  const [formError, setFormError] = React.useState<string | null>(null)
  const [realmError, setRealmError] = React.useState<{ realmId: string; message: string } | null>(null)

  const errMsg = (err: unknown, fallback: string) =>
    err instanceof Error && err.message ? err.message : fallback

  // Connector form
  const [connName, setConnName] = React.useState("")
  const [connKind, setConnKind] = React.useState<IdpConnectorKind>("entra")
  const [connEnabled, setConnEnabled] = React.useState(true)
  const [connIssuer, setConnIssuer] = React.useState("")
  const [connTenant, setConnTenant] = React.useState("")
  const [connGraphBaseUrl, setConnGraphBaseUrl] = React.useState("")
  const [connJwksUrl, setConnJwksUrl] = React.useState("")
  const [connClientId, setConnClientId] = React.useState("")
  const [connSecret, setConnSecret] = React.useState("")
  const [connWebhookSecret, setConnWebhookSecret] = React.useState("")
  const [connScimToken, setConnScimToken] = React.useState("")
  const [connFailMode, setConnFailMode] = React.useState<IdpFailMode>("fail-open-offline")
  const [connAutoQuarantine, setConnAutoQuarantine] = React.useState(true)
  const [connAutoBlock, setConnAutoBlock] = React.useState(false)
  const [connAutoRotate, setConnAutoRotate] = React.useState(false)
  const [connSyncInterval, setConnSyncInterval] = React.useState("15")

  // Identity link form
  const [linkConnectorId, setLinkConnectorId] = React.useState("")
  const [linkNodeId, setLinkNodeId] = React.useState("")
  const [linkUpn, setLinkUpn] = React.useState("")
  const [linkExternalUserId, setLinkExternalUserId] = React.useState("")
  const [linkDeviceId, setLinkDeviceId] = React.useState("")
  const [linkGroups, setLinkGroups] = React.useState("")
  const [linkPosture, setLinkPosture] = React.useState<IdpPostureState>("compliant")
  const [linkUserDisabled, setLinkUserDisabled] = React.useState(false)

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
  const [siemEnabled, setSiemEnabled] = React.useState(true)
  const [siemUrl, setSiemUrl] = React.useState("")
  const [siemToken, setSiemToken] = React.useState("")
  const [siemEnrich, setSiemEnrich] = React.useState(true)
  const [siemEventTypes, setSiemEventTypes] = React.useState<string[]>(["control_event", "data_op"])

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
  const hasLinkFilters = Boolean(linkNeedle || effectiveLinkConnectorFilter || effectiveLinkRealmFilter)
  const filteredLinks = (links.data ?? []).filter(
    (l) =>
      !linkNeedle ||
      `${nodeName(l.nodeId)} ${l.anchorId} ${l.upn ?? ""} ${l.externalUserId ?? ""} ${l.externalDeviceId ?? ""} ${l.groups.join(" ")} ${connectorName(l.connectorId)}`
        .toLowerCase()
        .includes(linkNeedle),
  )
  const linkPager = usePager(filteredLinks, 20, `${linkNeedle}:${effectiveLinkConnectorFilter}:${effectiveLinkRealmFilter}`)

  const mapNeedle = mapQuery.trim().toLowerCase()
  const hasMapFilters = Boolean(mapNeedle || effectiveMapConnectorFilter || effectiveMapRealmFilter)
  const filteredMappings = (mappings.data ?? []).filter(
    (m) =>
      !mapNeedle ||
      `${m.groupName} ${connectorName(m.connectorId)} ${MAPPING_TARGET_LABEL[m.targetKind]} ${m.targetKey ?? ""} ${realmName(m.realmId)}`
        .toLowerCase()
        .includes(mapNeedle),
  )
  const mapPager = usePager(filteredMappings, 20, `${mapNeedle}:${effectiveMapConnectorFilter}:${effectiveMapRealmFilter}`)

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

  function clearConnectorSecrets() {
    setConnSecret("")
    setConnWebhookSecret("")
    setConnScimToken("")
  }

  function closeConnectorDialog() {
    connectorOpenSeqRef.current += 1
    editingConnectorIdRef.current = null
    setConnectorOpen(false)
    setEditingConnector(null)
    setFormError(null)
    clearConnectorSecrets()
  }

  function openCreateConnector() {
    connectorOpenSeqRef.current += 1
    editingConnectorIdRef.current = null
    setEditingConnector(null)
    setConnName("")
    setConnKind("entra")
    setConnEnabled(true)
    setConnIssuer("")
    setConnTenant("")
    setConnGraphBaseUrl("")
    setConnJwksUrl("")
    setConnClientId("")
    clearConnectorSecrets()
    setConnFailMode("fail-open-offline")
    setConnAutoQuarantine(true)
    setConnAutoBlock(false)
    setConnAutoRotate(false)
    setConnSyncInterval("15")
    setFormError(null)
    setConnectorOpen(true)
  }

  function openEditConnector(c: IdpConnectorView) {
    connectorOpenSeqRef.current += 1
    editingConnectorIdRef.current = c.id
    setEditingConnector(c)
    setConnName(c.name)
    setConnKind(c.kind)
    setConnEnabled(c.enabled)
    setConnIssuer(c.issuerUrl ?? "")
    setConnTenant(c.tenantId ?? "")
    setConnGraphBaseUrl(c.graphBaseUrl ?? "")
    setConnJwksUrl(c.jwksUrl ?? "")
    setConnClientId(c.clientId ?? "")
    clearConnectorSecrets()
    setConnFailMode(c.failMode)
    setConnAutoQuarantine(c.autoQuarantineOnNonCompliant)
    setConnAutoBlock(c.autoBlockOnRevoke)
    setConnAutoRotate(c.autoRotateKeysOnRevoke)
    setConnSyncInterval(String(c.syncIntervalMinutes))
    setFormError(null)
    setConnectorOpen(true)
  }

  function openCreateLink() {
    setEditingLink(null)
    setLinkConnectorId(connectors.data?.[0]?.id ?? "")
    setLinkNodeId(g.nodes[0]?.id ?? "")
    setLinkUpn("")
    setLinkExternalUserId("")
    setLinkDeviceId("")
    setLinkGroups("")
    setLinkPosture("compliant")
    setLinkUserDisabled(false)
    setFormError(null)
    setLinkOpen(true)
  }

  function openEditLink(l: IdpIdentityLinkView) {
    setEditingLink(l)
    setLinkConnectorId(l.connectorId)
    setLinkNodeId(l.nodeId)
    setLinkUpn(l.upn ?? "")
    setLinkExternalUserId(l.externalUserId ?? "")
    setLinkDeviceId(l.externalDeviceId ?? "")
    setLinkGroups(l.groups.join(", "))
    setLinkPosture(l.postureState)
    setLinkUserDisabled(l.userDisabled)
    setFormError(null)
    setLinkOpen(true)
  }

  function clearForwarderSecrets() {
    setSiemToken("")
  }

  function closeForwarderDialog() {
    forwarderOpenSeqRef.current += 1
    editingForwarderIdRef.current = null
    setForwarderOpen(false)
    setEditingForwarder(null)
    setFormError(null)
    clearForwarderSecrets()
  }

  function openCreateForwarder() {
    forwarderOpenSeqRef.current += 1
    editingForwarderIdRef.current = null
    setEditingForwarder(null)
    setSiemName("")
    setSiemKind("sentinel")
    setSiemEnabled(true)
    setSiemUrl("")
    clearForwarderSecrets()
    setSiemEnrich(true)
    setSiemEventTypes(["control_event", "data_op"])
    setFormError(null)
    setForwarderOpen(true)
  }

  function openEditForwarder(f: SiemForwarderView) {
    forwarderOpenSeqRef.current += 1
    editingForwarderIdRef.current = f.id
    setEditingForwarder(f)
    setSiemName(f.name)
    setSiemKind(f.kind)
    setSiemEnabled(f.enabled)
    setSiemUrl(f.endpointUrl)
    clearForwarderSecrets()
    setSiemEnrich(f.enrichIdentity)
    setSiemEventTypes(f.eventTypes.length > 0 ? [...f.eventTypes] : ["control_event", "data_op"])
    setFormError(null)
    setForwarderOpen(true)
  }

  async function handleSaveConnector(e: React.FormEvent) {
    e.preventDefault()
    if (
      saveConnectorInFlightRef.current ||
      mut.createConnector.isPending ||
      mut.updateConnector.isPending
    ) {
      return
    }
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
    if (connGraphBaseUrl.trim() && !isValidHttpsUrlClient(connGraphBaseUrl)) {
      return setFormError("Graph base URL must be a valid HTTPS URL without credentials or fragments.")
    }
    if (connJwksUrl.trim() && !isValidHttpsUrlClient(connJwksUrl)) {
      return setFormError("JWKS URL must be a valid HTTPS URL without credentials or fragments.")
    }
    const interval = connSyncInterval.trim() ? Number(connSyncInterval) : 15
    if (!Number.isInteger(interval) || interval < 5 || interval > 1440) {
      return setFormError("Sync interval must be an integer between 5 and 1440 minutes.")
    }
    const submitSeq = connectorOpenSeqRef.current
    const targetId = editingConnector?.id ?? null
    saveConnectorInFlightRef.current = true
    try {
      if (targetId !== null) {
        await mut.updateConnector.mutateAsync({
          id: targetId,
          body: {
            name: connName.trim(),
            enabled: connEnabled,
            issuerUrl: connIssuer.trim(),
            tenantId: connTenant.trim(),
            graphBaseUrl: connGraphBaseUrl.trim(),
            jwksUrl: connJwksUrl.trim(),
            clientId: connClientId.trim(),
            ...(connSecret ? { clientSecret: connSecret } : {}),
            ...(connWebhookSecret ? { webhookSecret: connWebhookSecret } : {}),
            ...(connScimToken ? { scimToken: connScimToken } : {}),
            failMode: connFailMode,
            autoQuarantineOnNonCompliant: connAutoQuarantine,
            autoBlockOnRevoke: connAutoBlock,
            autoRotateKeysOnRevoke: connAutoRotate,
            syncIntervalMinutes: interval,
          },
        })
        if (!mounted.current) return
        if (connectorOpenSeqRef.current === submitSeq && editingConnectorIdRef.current === targetId) {
          closeConnectorDialog()
        }
        g.flash("IdP connector updated.")
      } else {
        await mut.createConnector.mutateAsync({
          name: connName.trim(),
          kind: connKind,
          enabled: connEnabled,
          ...(connIssuer.trim() ? { issuerUrl: connIssuer.trim() } : {}),
          ...(connTenant.trim() ? { tenantId: connTenant.trim() } : {}),
          ...(connGraphBaseUrl.trim() ? { graphBaseUrl: connGraphBaseUrl.trim() } : {}),
          ...(connJwksUrl.trim() ? { jwksUrl: connJwksUrl.trim() } : {}),
          ...(connClientId.trim() ? { clientId: connClientId.trim() } : {}),
          ...(connSecret ? { clientSecret: connSecret } : {}),
          ...(connWebhookSecret ? { webhookSecret: connWebhookSecret } : {}),
          ...(connScimToken ? { scimToken: connScimToken } : {}),
          failMode: connFailMode,
          autoQuarantineOnNonCompliant: connAutoQuarantine,
          autoBlockOnRevoke: connAutoBlock,
          autoRotateKeysOnRevoke: connAutoRotate,
          syncIntervalMinutes: interval,
        })
        if (!mounted.current) return
        if (connectorOpenSeqRef.current === submitSeq && editingConnectorIdRef.current === null) {
          closeConnectorDialog()
        }
        g.flash("IdP connector added.")
      }
    } catch (err) {
      if (mounted.current && connectorOpenSeqRef.current === submitSeq && editingConnectorIdRef.current === targetId) {
        setFormError(
          errMsg(
            err,
            targetId !== null ? "Failed to update connector." : "Failed to create connector.",
          ),
        )
      }
    } finally {
      saveConnectorInFlightRef.current = false
      mut.createConnector.reset()
      mut.updateConnector.reset()
    }
  }

  async function handleSaveLink(e: React.FormEvent) {
    e.preventDefault()
    if (saveLinkInFlightRef.current || mut.upsertLink.isPending) return
    setFormError(null)
    const targetId = editingLink?.id ?? null
    const cid = editingLink ? editingLink.connectorId : effectiveLinkConnectorId
    const nid = editingLink ? editingLink.nodeId : effectiveLinkNodeId
    if (!cid || !nid) return setFormError("Select both a connector and a node.")
    saveLinkInFlightRef.current = true
    try {
      await mut.upsertLink.mutateAsync({
        connectorId: cid,
        nodeId: nid,
        ...(editingLink ? { upn: linkUpn.trim() } : linkUpn.trim() ? { upn: linkUpn.trim() } : {}),
        ...(editingLink
          ? { externalUserId: linkExternalUserId.trim() }
          : linkExternalUserId.trim()
            ? { externalUserId: linkExternalUserId.trim() }
            : {}),
        ...(editingLink
          ? { externalDeviceId: linkDeviceId.trim() }
          : linkDeviceId.trim()
            ? { externalDeviceId: linkDeviceId.trim() }
            : {}),
        groups: linkGroups
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        postureState: linkPosture,
        userDisabled: linkUserDisabled,
      })
      if (!mounted.current) return
      if (editingLinkIdRef.current === targetId) {
        setLinkOpen(false)
        setEditingLink(null)
        setLinkUpn("")
        setLinkExternalUserId("")
        setLinkDeviceId("")
        setLinkGroups("")
        setLinkUserDisabled(false)
      }
      g.flash(targetId ? "Identity link updated." : "Identity link saved.")
    } catch (err) {
      if (mounted.current && editingLinkIdRef.current === targetId) {
        setFormError(errMsg(err, "Failed to save identity link."))
      }
    } finally {
      saveLinkInFlightRef.current = false
    }
  }

  async function handleSaveRealmSettings(e: React.FormEvent) {
    e.preventDefault()
    if (saveRealmSettingsInFlightRef.current || mut.updateRealmSettings.isPending) return
    setRealmError(null)
    if (!effectiveRealmId) return
    if (rsIssuer.trim() && !isValidHttpsUrlClient(rsIssuer)) {
      return setRealmError({
        realmId: effectiveRealmId,
        message: "Workload issuer URL must be a valid HTTPS URL.",
      })
    }
    if (rsJwks.trim() && !isValidHttpsUrlClient(rsJwks)) {
      return setRealmError({
        realmId: effectiveRealmId,
        message: "Workload JWKS URL must be a valid HTTPS URL.",
      })
    }
    const targetRealmId = effectiveRealmId
    saveRealmSettingsInFlightRef.current = true
    try {
      await mut.updateRealmSettings.mutateAsync({
        realmId: targetRealmId,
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
      if (!mounted.current) return
      setRsDraftState((cur) => (cur?.realmId === targetRealmId ? null : cur))
      g.flash("Realm integration settings updated.")
    } catch (err) {
      if (mounted.current) {
        setRealmError({
          realmId: targetRealmId,
          message: errMsg(err, "Failed to save realm settings."),
        })
      }
    } finally {
      saveRealmSettingsInFlightRef.current = false
    }
  }

  async function handleSaveForwarder(e: React.FormEvent) {
    e.preventDefault()
    if (
      saveForwarderInFlightRef.current ||
      mut.createForwarder.isPending ||
      mut.updateForwarder.isPending
    ) {
      return
    }
    setFormError(null)
    if (siemName.trim().length < 2 || !isValidHttpsUrlClient(siemUrl)) {
      return setFormError("Forwarder name (min 2 chars) and valid HTTPS endpoint URL are required.")
    }
    if (siemEventTypes.length === 0) {
      return setFormError("Select at least one event type to export.")
    }
    const submitSeq = forwarderOpenSeqRef.current
    const targetId = editingForwarder?.id ?? null
    saveForwarderInFlightRef.current = true
    try {
      if (targetId !== null) {
        await mut.updateForwarder.mutateAsync({
          id: targetId,
          body: {
            name: siemName.trim(),
            enabled: siemEnabled,
            endpointUrl: siemUrl.trim(),
            ...(siemToken ? { authToken: siemToken } : {}),
            enrichIdentity: siemEnrich,
            eventTypes: [...siemEventTypes],
          },
        })
        if (!mounted.current) return
        if (forwarderOpenSeqRef.current === submitSeq && editingForwarderIdRef.current === targetId) {
          closeForwarderDialog()
        }
        g.flash("SIEM forwarder updated.")
      } else {
        await mut.createForwarder.mutateAsync({
          name: siemName.trim(),
          kind: siemKind,
          enabled: siemEnabled,
          endpointUrl: siemUrl.trim(),
          ...(siemToken ? { authToken: siemToken } : {}),
          enrichIdentity: siemEnrich,
          eventTypes: [...siemEventTypes],
        })
        if (!mounted.current) return
        if (forwarderOpenSeqRef.current === submitSeq && editingForwarderIdRef.current === null) {
          closeForwarderDialog()
        }
        g.flash("SIEM forwarder added.")
      }
    } catch (err) {
      if (mounted.current && forwarderOpenSeqRef.current === submitSeq && editingForwarderIdRef.current === targetId) {
        setFormError(
          errMsg(
            err,
            targetId !== null ? "Failed to update SIEM forwarder." : "Failed to create SIEM forwarder.",
          ),
        )
      }
    } finally {
      saveForwarderInFlightRef.current = false
      mut.createForwarder.reset()
      mut.updateForwarder.reset()
    }
  }

  const activeTabQuery =
    activeTab === "links"
      ? links
      : activeTab === "mappings"
        ? mappings
        : activeTab === "realm"
          ? realmSettings
          : activeTab === "siem"
            ? forwarders
            : connectors
  const activeError = status.error
    ? { error: status.error, retry: status }
    : activeTabQuery.error
      ? { error: activeTabQuery.error, retry: activeTabQuery }
      : connectors.error
        ? { error: connectors.error, retry: connectors }
        : null
  const realmFormWritable =
    writable &&
    Boolean(effectiveRealmId) &&
    !realmSettings.isLoading &&
    !realmSettings.error &&
    !mut.updateRealmSettings.isPending

  const savingConnector = mut.createConnector.isPending || mut.updateConnector.isPending
  const savingForwarder = mut.createForwarder.isPending || mut.updateForwarder.isPending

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
    if (!target || deletePending || deleteInFlightRef.current) return
    deleteInFlightRef.current = true
    setDeleteError(null)
    try {
      if (target.kind === "connector") {
        await mut.deleteConnector.mutateAsync(target.id)
        if (!mounted.current) return
        g.flash(`Deleted ${target.name}.`)
      } else if (target.kind === "link") {
        await mut.deleteLink.mutateAsync(target.id)
        if (!mounted.current) return
        g.flash("Identity link removed.")
      } else if (target.kind === "mapping") {
        await mut.deleteMapping.mutateAsync(target.id)
        if (!mounted.current) return
        g.flash("Mapping deleted.")
      } else {
        await mut.deleteForwarder.mutateAsync(target.id)
        if (!mounted.current) return
        g.flash(`Deleted ${target.name}.`)
      }
      setPendingDelete((cur) =>
        cur?.kind === target.kind && cur.id === target.id ? null : cur,
      )
    } catch (err) {
      if (!mounted.current) return
      const msg = errMsg(err, "Delete failed.")
      const cur = pendingDeleteRef.current
      if (cur?.kind === target.kind && cur.id === target.id) {
        setDeleteError({ kind: target.kind, id: target.id, message: msg })
      }
    } finally {
      deleteInFlightRef.current = false
    }
  }

  const renderDeleteButton = (
    target: { kind: "connector" | "link" | "mapping" | "forwarder"; id: string; name: string },
    ariaLabel: string,
    tooltip: string,
  ) => (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            className="max-md:size-11"
            aria-label={ariaLabel}
            onClick={() => {
              setDeleteError(null)
              setPendingDelete(target)
            }}
          />
        }
      >
        <Trash2Icon className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )

  const renderEnabledStatus = (enabled: boolean) => (
    <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
      <StatusDot tone={enabled ? "ok" : "muted"} />
      {enabled ? "Enabled" : "Disabled"}
    </span>
  )

  const renderConnectorActions = (c: IdpConnectorView) => {
    const syncingThis = mut.syncConnector.isPending && mut.syncConnector.variables === c.id
    const disabledReason = !c.enabled
      ? "Connector is disabled"
      : mut.syncConnector.isPending
        ? "Sync already in progress"
        : null
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <ReasonTooltip reason={disabledReason}>
          <PendingButton
            size="sm"
            variant="outline"
            className="max-md:h-11 data-disabled:opacity-50"
            pending={syncingThis}
            pendingLabel="Syncing…"
            disabled={Boolean(disabledReason)}
            focusableWhenDisabled
            onClick={() => {
              if (!c.enabled || mut.syncConnector.isPending || syncInFlightRef.current) return
              syncInFlightRef.current = true
              mut.syncConnector.mutate(c.id, {
                onSuccess: (r) => {
                  if (mounted.current) {
                    g.flash(
                      r.error
                        ? `Sync failed: ${r.error}`
                        : `Synced ${r.updatedLinks} identity link(s).`,
                    )
                  }
                },
                onError: (err) => {
                  if (mounted.current) g.flash(errMsg(err, "Sync failed."))
                },
                onSettled: () => {
                  syncInFlightRef.current = false
                },
              })
            }}
          >
            <RefreshCwIcon data-icon="inline-start" className="size-3.5" /> Sync
          </PendingButton>
        </ReasonTooltip>
        <Button
          size="sm"
          variant="outline"
          className="max-md:h-11"
          aria-label={`Edit connector ${c.name}`}
          onClick={() => openEditConnector(c)}
        >
          <PencilIcon data-icon="inline-start" className="size-3.5" /> Edit
        </Button>
        {renderDeleteButton({ kind: "connector", id: c.id, name: c.name }, `Delete connector ${c.name}`, "Delete connector")}
      </div>
    )
  }

  const renderLinkActions = (l: IdpIdentityLinkView) => {
    const label = nodeName(l.nodeId)
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <Button
          size="sm"
          variant="outline"
          className="max-md:h-11"
          aria-label={`Edit link for ${label}`}
          onClick={() => openEditLink(l)}
        >
          <PencilIcon data-icon="inline-start" className="size-3.5" /> Edit
        </Button>
        {renderDeleteButton({ kind: "link", id: l.id, name: label }, `Remove link for ${label}`, "Remove identity link")}
      </div>
    )
  }

  const renderMappingActions = (m: IdpPolicyMappingView) => {
    const compilingThis =
      mut.compileMapping.isPending &&
      mut.compileMapping.variables?.dryRun === false &&
      mut.compileMapping.variables?.id === m.id
    const compileDisabledReason = !m.enabled
      ? "Mapping is disabled"
      : mut.compileMapping.isPending
        ? "Compile already in progress"
        : null
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <Button
          size="sm"
          variant="outline"
          className="max-md:h-11"
          onClick={() => setPreviewMapping(m)}
        >
          <EyeIcon data-icon="inline-start" className="size-3.5" /> Preview
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="max-md:h-11"
          aria-label={`Edit mapping ${m.groupName}`}
          onClick={() => {
            setEditingMapping(m)
            setMappingOpen(true)
          }}
        >
          <PencilIcon data-icon="inline-start" className="size-3.5" /> Edit
        </Button>
        <ReasonTooltip reason={compileDisabledReason}>
          <PendingButton
            size="sm"
            variant="outline"
            className="max-md:h-11 data-disabled:opacity-50"
            pending={compilingThis}
            pendingLabel="Compiling…"
            disabled={Boolean(compileDisabledReason)}
            focusableWhenDisabled
            onClick={() => {
              if (!m.enabled || mut.compileMapping.isPending || compileInFlightRef.current) return
              compileInFlightRef.current = true
              mut.compileMapping.mutate(
                { id: m.id, dryRun: false },
                {
                  onSuccess: (res) => {
                    if (mounted.current) g.flash(`Compiled ${res.ruleCount} AnchorID rule(s).`)
                  },
                  onError: (err) => {
                    if (mounted.current) g.flash(errMsg(err, "Compile failed."))
                  },
                  onSettled: () => {
                    compileInFlightRef.current = false
                  },
                },
              )
            }}
          >
            <PlayIcon data-icon="inline-start" className="size-3.5" /> Compile
          </PendingButton>
        </ReasonTooltip>
        {renderDeleteButton({ kind: "mapping", id: m.id, name: m.groupName }, `Delete mapping ${m.groupName}`, "Delete mapping")}
      </div>
    )
  }

  const renderForwarderActions = (f: SiemForwarderView) => {
    const exportingThis = mut.exportForwarder.isPending && mut.exportForwarder.variables === f.id
    const disabledReason = !f.enabled
      ? "Forwarder is disabled"
      : mut.exportForwarder.isPending
        ? "Export already in progress"
        : null
    return (
      <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:justify-end md:gap-1">
        <ReasonTooltip reason={disabledReason}>
          <PendingButton
            size="sm"
            variant="outline"
            className="max-md:h-11 data-disabled:opacity-50"
            pending={exportingThis}
            pendingLabel="Exporting…"
            disabled={Boolean(disabledReason)}
            focusableWhenDisabled
            onClick={() => {
              if (!f.enabled || mut.exportForwarder.isPending || exportInFlightRef.current) return
              exportInFlightRef.current = true
              mut.exportForwarder.mutate(f.id, {
                onSuccess: (r) => {
                  if (mounted.current) {
                    g.flash(r.error ? `Export failed: ${r.error}` : `Exported ${r.sent} event(s).`)
                  }
                },
                onError: (err) => {
                  if (mounted.current) g.flash(errMsg(err, "Export failed."))
                },
                onSettled: () => {
                  exportInFlightRef.current = false
                },
              })
            }}
          >
            <SendIcon data-icon="inline-start" className="size-3.5" /> Export now
          </PendingButton>
        </ReasonTooltip>
        <Button
          size="sm"
          variant="outline"
          className="max-md:h-11"
          aria-label={`Edit forwarder ${f.name}`}
          onClick={() => openEditForwarder(f)}
        >
          <PencilIcon data-icon="inline-start" className="size-3.5" /> Edit
        </Button>
        {renderDeleteButton({ kind: "forwarder", id: f.id, name: f.name }, `Delete forwarder ${f.name}`, "Delete forwarder")}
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

      {activeError ? (
        <ReadError
          title="Could not load integrations"
          error={activeError.error}
          retry={activeError.retry}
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
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as typeof activeTab)}
          className="flex min-h-0 flex-1 flex-col gap-4"
        >
          <TabsList
            aria-label="Integrations sections"
            className="max-w-full justify-start gap-1 overflow-x-auto group-data-horizontal/tabs:h-auto"
          >
            <TabsTrigger value="connectors" className="h-8 flex-none px-2.5 after:hidden max-md:h-11">Connectors</TabsTrigger>
            <TabsTrigger value="links" className="h-8 flex-none px-2.5 after:hidden max-md:h-11">Identity links</TabsTrigger>
            <TabsTrigger value="mappings" className="h-8 flex-none px-2.5 after:hidden max-md:h-11">Policy mappings</TabsTrigger>
            <TabsTrigger value="realm" className="h-8 flex-none px-2.5 after:hidden max-md:h-11">Realm &amp; workload</TabsTrigger>
            <TabsTrigger value="siem" className="h-8 flex-none px-2.5 after:hidden max-md:h-11">SIEM forwarders</TabsTrigger>
          </TabsList>

          {/* --- Connectors --- */}
          <TabsContent value="connectors" className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                Connect Microsoft Entra ID / Intune / PIM or generic OIDC / SCIM 2.0 providers. Secrets are sealed with AES-256-GCM at rest and never returned.
              </p>
              {writable ? (
                <Button size="sm" className="max-md:h-11" onClick={openCreateConnector}>
                  <PlusIcon data-icon="inline-start" /> Add connector
                </Button>
              ) : null}
            </div>
            {connectors.isPending ? (
              <Loading label="Loading connectors" />
            ) : connectors.error ? null : (connectors.data?.length ?? 0) === 0 ? (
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
                          {renderEnabledStatus(c.enabled)}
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
                            {renderEnabledStatus(c.enabled)}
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
                <Blocked
                  reason={
                    connectors.isPending
                      ? "Loading IdP connectors…"
                      : connectors.error
                        ? "Could not load IdP connectors."
                        : (connectors.data?.length ?? 0) === 0
                          ? "Add an IdP connector first."
                          : null
                  }
                >
                  <Button
                    size="sm"
                    className="max-md:h-11"
                    disabled={connectors.isPending || Boolean(connectors.error) || (connectors.data?.length ?? 0) === 0}
                    onClick={openCreateLink}
                  >
                    <Link2Icon data-icon="inline-start" /> Link node
                  </Button>
                </Blocked>
              ) : null}
            </div>
            {links.isPending && !hasLinkFilters ? (
              <Loading label="Loading identity links" />
            ) : links.error && !hasLinkFilters ? null : (links.data?.length ?? 0) === 0 && !hasLinkFilters ? (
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
                  hasFilters={hasLinkFilters}
                  onClearFilters={() => {
                    setLinkQuery("")
                    setLinkConnectorFilter("")
                    setLinkRealmFilter("")
                  }}
                  refresh={refreshLinks}
                  refreshLabel="Refresh identity links"
                >
                  <NativeSelect
                    aria-label="Filter links by connector"
                    value={effectiveLinkConnectorFilter}
                    onChange={(e) => setLinkConnectorFilter(e.target.value)}
                  >
                    <NativeSelectOption value="">All connectors</NativeSelectOption>
                    {(connectors.data ?? []).map((c) => (
                      <NativeSelectOption key={c.id} value={c.id}>
                        {c.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <NativeSelect
                    aria-label="Filter links by realm"
                    value={effectiveLinkRealmFilter}
                    onChange={(e) => setLinkRealmFilter(e.target.value)}
                  >
                    <NativeSelectOption value="">All realms</NativeSelectOption>
                    {activeRealms.map((r) => (
                      <NativeSelectOption key={r.id} value={r.id}>
                        {r.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </SearchRefreshToolbar>
                <div className={cn("flex-1", dataPanelBody)}>
                {links.isPending ? (
                  <div className="p-6">
                    <Loading label="Loading identity links" />
                  </div>
                ) : links.error ? (
                  <EmptyState title="Identity links unavailable">
                    Clear filters or retry above once the integrations API responds.
                  </EmptyState>
                ) : (
                  <>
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
                        {[...new Set(l.groups)].map((grp) => (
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
                            {l.groups.length > 0 ? [...new Set(l.groups)].map((grp) => <Badge key={grp} variant="outline">{grp}</Badge>) : <span className="text-xs text-muted-foreground">—</span>}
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
                  <NoMatch
                    onClear={() => {
                      setLinkQuery("")
                      setLinkConnectorFilter("")
                      setLinkRealmFilter("")
                    }}
                  >
                    No identity links match.
                  </NoMatch>
                )}
                  </>
                )}
                </div>
                {!links.isPending && !links.error && filteredLinks.length > 0 && <DataPager pager={linkPager.pager} />}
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
                <Blocked
                  reason={
                    connectors.isPending
                      ? "Loading IdP connectors…"
                      : connectors.error
                        ? "Could not load IdP connectors."
                        : (connectors.data?.length ?? 0) === 0
                          ? "Add an IdP connector first."
                          : null
                  }
                >
                  <Button
                    size="sm"
                    className="max-md:h-11"
                    disabled={connectors.isPending || Boolean(connectors.error) || (connectors.data?.length ?? 0) === 0}
                    onClick={() => {
                      setEditingMapping(null)
                      setMappingOpen(true)
                    }}
                  >
                    <PlusIcon data-icon="inline-start" /> New mapping
                  </Button>
                </Blocked>
              ) : null}
            </div>
            {mappings.isPending && !hasMapFilters ? (
              <Loading label="Loading policy mappings" />
            ) : mappings.error && !hasMapFilters ? null : (mappings.data?.length ?? 0) === 0 && !hasMapFilters ? (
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
                  hasFilters={hasMapFilters}
                  onClearFilters={() => {
                    setMapQuery("")
                    setMapConnectorFilter("")
                    setMapRealmFilter("")
                  }}
                  refresh={refreshMappings}
                  refreshLabel="Refresh policy mappings"
                >
                  <NativeSelect
                    aria-label="Filter mappings by connector"
                    value={effectiveMapConnectorFilter}
                    onChange={(e) => setMapConnectorFilter(e.target.value)}
                  >
                    <NativeSelectOption value="">All connectors</NativeSelectOption>
                    {(connectors.data ?? []).map((c) => (
                      <NativeSelectOption key={c.id} value={c.id}>
                        {c.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <NativeSelect
                    aria-label="Filter mappings by realm"
                    value={effectiveMapRealmFilter}
                    onChange={(e) => setMapRealmFilter(e.target.value)}
                  >
                    <NativeSelectOption value="">All realms</NativeSelectOption>
                    {activeRealms.map((r) => (
                      <NativeSelectOption key={r.id} value={r.id}>
                        {r.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </SearchRefreshToolbar>
                <div className={cn("flex-1", dataPanelBody)}>
                {mappings.isPending ? (
                  <div className="p-6">
                    <Loading label="Loading policy mappings" />
                  </div>
                ) : mappings.error ? (
                  <EmptyState title="Policy mappings unavailable">
                    Clear filters or retry above once the integrations API responds.
                  </EmptyState>
                ) : (
                  <>
                <ul aria-label="Policy mappings" className="divide-y md:hidden">
                  {mapPager.pageRows.map((m) => (
                    <li key={m.id} className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 font-medium">
                            <span>{m.groupName}</span>
                            {renderEnabledStatus(m.enabled)}
                          </div>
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
                          <div className="flex flex-wrap items-center gap-2 font-medium">
                            <span>{m.groupName}</span>
                            {renderEnabledStatus(m.enabled)}
                          </div>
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
                  <NoMatch
                    onClear={() => {
                      setMapQuery("")
                      setMapConnectorFilter("")
                      setMapRealmFilter("")
                    }}
                  >
                    No policy mappings match.
                  </NoMatch>
                )}
                  </>
                )}
                </div>
                {!mappings.isPending && !mappings.error && filteredMappings.length > 0 && <DataPager pager={mapPager.pager} />}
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
                  {activeRealms.length > 0 ? (
                    <Blocked reason={mut.updateRealmSettings.isPending ? "Saving realm settings…" : null}>
                      <NativeSelect
                        aria-label="Select realm"
                        value={effectiveRealmId}
                        disabled={mut.updateRealmSettings.isPending}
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
                    </Blocked>
                  ) : null}
                </div>

                {realmError?.realmId === effectiveRealmId ? (
                  <ProblemText>{realmError.message}</ProblemText>
                ) : null}

                {!effectiveRealmId ? (
                  <EmptyState title="No active realms">
                    Create or activate a realm to configure renewal limits and workload identity settings.
                  </EmptyState>
                ) : realmSettings.isPending ? (
                  <Loading label="Loading realm settings" />
                ) : realmSettings.error ? (
                  <EmptyState title="Realm settings unavailable">
                    Retry above once the integrations API responds.
                  </EmptyState>
                ) : (
                  <>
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
                    <PendingButton
                      type="submit"
                      pending={mut.updateRealmSettings.isPending}
                      pendingLabel="Saving…"
                      disabled={!realmFormWritable}
                    >
                      Save realm settings
                    </PendingButton>
                  </div>
                ) : null}
                  </>
                )}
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
                <Button size="sm" className="max-md:h-11" onClick={openCreateForwarder}>
                  <PlusIcon data-icon="inline-start" /> Add forwarder
                </Button>
              ) : null}
            </div>
            {forwarders.isPending ? (
              <Loading label="Loading SIEM forwarders" />
            ) : forwarders.error ? null : (forwarders.data?.length ?? 0) === 0 ? (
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
                          {renderEnabledStatus(f.enabled)}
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
                            {renderEnabledStatus(f.enabled)}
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

      {/* --- Dialog: Add / Edit Connector --- */}
      <Dialog
        open={connectorOpen}
        onOpenChange={(o) => {
          if (!o) {
            if (
              saveConnectorInFlightRef.current ||
              mut.createConnector.isPending ||
              mut.updateConnector.isPending
            ) {
              return
            }
            closeConnectorDialog()
          } else {
            setConnectorOpen(true)
          }
        }}
      >
        <DialogContent className={cn(scrollDialog, "sm:max-w-lg")}>
          <form onSubmit={handleSaveConnector} className="contents">
          <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
            <DialogTitle className="min-w-0 wrap-anywhere">{editingConnector ? "Edit IdP connector" : "Add IdP connector"}</DialogTitle>
            <DialogDescription className="min-w-0 wrap-anywhere">
              {editingConnector
                ? "Update connector settings. Leave secret fields blank to keep existing sealed values."
                : "Configure an external Entra ID, OIDC, or SCIM 2.0 connector. Only public HTTPS URLs are accepted."}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <Field>
              <FieldLabel htmlFor="conn-name">Name</FieldLabel>
              <Input id="conn-name" value={connName} onChange={(e) => setConnName(e.target.value)} placeholder="corp-entra" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="conn-kind">Provider</FieldLabel>
                <NativeSelect
                  id="conn-kind"
                  value={connKind}
                  disabled={Boolean(editingConnector)}
                  onChange={(e) => setConnKind(e.target.value as IdpConnectorKind)}
                >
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
                <FieldLabel htmlFor="conn-graph">Graph base URL</FieldLabel>
                <Input id="conn-graph" value={connGraphBaseUrl} onChange={(e) => setConnGraphBaseUrl(e.target.value)} placeholder="https://graph.microsoft.com" />
              </Field>
              <Field>
                <FieldLabel htmlFor="conn-jwks">JWKS URL</FieldLabel>
                <Input id="conn-jwks" value={connJwksUrl} onChange={(e) => setConnJwksUrl(e.target.value)} placeholder="https://example.okta.com/oauth2/v1/keys" />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="conn-secret">Client secret</FieldLabel>
                <Input
                  id="conn-secret"
                  type="password"
                  value={connSecret}
                  onChange={(e) => setConnSecret(e.target.value)}
                  placeholder={editingConnector?.hasClientSecret ? "Leave blank to keep existing" : undefined}
                  autoComplete="off"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="conn-webhook">Webhook HMAC secret (min 16 chars)</FieldLabel>
                <Input
                  id="conn-webhook"
                  type="password"
                  value={connWebhookSecret}
                  onChange={(e) => setConnWebhookSecret(e.target.value)}
                  placeholder={editingConnector?.hasWebhookSecret ? "Leave blank to keep existing" : undefined}
                  autoComplete="off"
                />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="conn-scim">SCIM bearer token (min 16 chars)</FieldLabel>
                <Input
                  id="conn-scim"
                  type="password"
                  value={connScimToken}
                  onChange={(e) => setConnScimToken(e.target.value)}
                  placeholder={editingConnector?.hasScimToken ? "Leave blank to keep existing" : undefined}
                  autoComplete="off"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="conn-interval">Sync interval (minutes)</FieldLabel>
                <Input
                  id="conn-interval"
                  type="number"
                  min={5}
                  max={1440}
                  value={connSyncInterval}
                  onChange={(e) => setConnSyncInterval(e.target.value)}
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-4 pt-1 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={connEnabled} onCheckedChange={(v) => setConnEnabled(v === true)} />
                Enabled
              </label>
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
          </div>
            <DialogFooter className="mx-0 mb-0 shrink-0">
              <Button
                type="button"
                variant="outline"
                disabled={savingConnector}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={() => {
                  if (savingConnector || saveConnectorInFlightRef.current) return
                  closeConnectorDialog()
                }}
              >
                Cancel
              </Button>
              <PendingButton
                type="submit"
                pending={savingConnector}
                pendingLabel={editingConnector ? "Saving…" : "Adding…"}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
              >
                {editingConnector ? "Save changes" : "Add connector"}
              </PendingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* --- Dialog: Link / Edit Node --- */}
      <Dialog
        open={linkOpen}
        onOpenChange={(o) => {
          if (!o && (saveLinkInFlightRef.current || mut.upsertLink.isPending)) return
          setLinkOpen(o)
          if (!o) {
            setEditingLink(null)
            setFormError(null)
          }
        }}
      >
        <DialogContent className={cn(scrollDialog, "sm:max-w-lg")}>
          <form onSubmit={handleSaveLink} className="contents">
          <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
            <DialogTitle className="min-w-0 wrap-anywhere">{editingLink ? "Edit identity link" : "Link node identity"}</DialogTitle>
            <DialogDescription className="min-w-0 wrap-anywhere">Associate an overlay node with an external IdP user, device, and group set. Stored strictly in Postgres.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="link-conn">Connector</FieldLabel>
                <NativeSelect
                  id="link-conn"
                  value={editingLink ? editingLink.connectorId : effectiveLinkConnectorId}
                  disabled={Boolean(editingLink)}
                  onChange={(e) => setLinkConnectorId(e.target.value)}
                >
                  {connectors.data?.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="link-node">Node</FieldLabel>
                <NativeSelect
                  id="link-node"
                  value={editingLink ? editingLink.nodeId : effectiveLinkNodeId}
                  disabled={Boolean(editingLink)}
                  onChange={(e) => setLinkNodeId(e.target.value)}
                >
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
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={linkUserDisabled} onCheckedChange={(v) => setLinkUserDisabled(v === true)} />
              User disabled in IdP
            </label>
          </div>
            <DialogFooter className="mx-0 mb-0 shrink-0">
              <Button
                type="button"
                variant="outline"
                disabled={mut.upsertLink.isPending}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={() => {
                  if (saveLinkInFlightRef.current || mut.upsertLink.isPending) return
                  setFormError(null)
                  setEditingLink(null)
                  setLinkOpen(false)
                }}
              >
                Cancel
              </Button>
              <PendingButton
                type="submit"
                pending={mut.upsertLink.isPending}
                pendingLabel="Saving…"
                focusableWhenDisabled
                className="data-disabled:opacity-50"
              >
                Save link
              </PendingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* --- Dialog: New / Edit Policy Mapping (shared) --- */}
      <IdpMappingDialog
        open={mappingOpen}
        onOpenChange={(o) => {
          setMappingOpen(o)
          if (!o) setEditingMapping(null)
        }}
        connectors={connectors.data ?? []}
        realms={activeRealms}
        defaultRealmId={effectiveRealmId}
        editing={editingMapping}
        onSaved={() => g.flash(editingMapping ? "Policy mapping updated." : "Policy mapping created.")}
      />

      {/* --- Dialog: Dry-run compile preview (shared) --- */}
      <IdpCompilePreviewDialog
        mapping={previewMapping}
        connectorName={previewMapping ? connectorName(previewMapping.connectorId) : undefined}
        links={previewLinks.data ?? []}
        linksError={previewLinks.error}
        nodes={g.nodes}
        canWrite={writable}
        parentCompilePending={mut.compileMapping.isPending}
        targetHref={
          previewMapping
            ? previewMapping.targetKind === "network-rules"
              ? `/network/policies?realm=${encodeURIComponent(previewMapping.realmId)}`
              : `/data/policies?realm=${encodeURIComponent(previewMapping.realmId)}`
            : undefined
        }
        onOpenChange={(o) => {
          if (!o) setPreviewMapping(null)
        }}
        onCompiled={(res) => g.flash(`Compiled ${res.ruleCount} AnchorID rule(s).`)}
      />

      {/* --- Dialog: Add / Edit SIEM Forwarder --- */}
      <Dialog
        open={forwarderOpen}
        onOpenChange={(o) => {
          if (!o) {
            if (
              saveForwarderInFlightRef.current ||
              mut.createForwarder.isPending ||
              mut.updateForwarder.isPending
            ) {
              return
            }
            closeForwarderDialog()
          } else {
            setForwarderOpen(true)
          }
        }}
      >
        <DialogContent className={cn(scrollDialog, "sm:max-w-lg")}>
          <form onSubmit={handleSaveForwarder} className="contents">
          <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
            <DialogTitle className="min-w-0 wrap-anywhere">{editingForwarder ? "Edit SIEM forwarder" : "Add SIEM forwarder"}</DialogTitle>
            <DialogDescription className="min-w-0 wrap-anywhere">
              {editingForwarder
                ? "Update forwarder settings. Leave auth token blank to keep the existing sealed token."
                : "Export control and data audit events over HTTPS with optional identity enrichment."}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {formError ? <ProblemText>{formError}</ProblemText> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="siem-name">Name</FieldLabel>
                <Input id="siem-name" value={siemName} onChange={(e) => setSiemName(e.target.value)} placeholder="sentinel-primary" />
              </Field>
              <Field>
                <FieldLabel htmlFor="siem-kind">Destination</FieldLabel>
                <NativeSelect
                  id="siem-kind"
                  value={siemKind}
                  disabled={Boolean(editingForwarder)}
                  onChange={(e) => setSiemKind(e.target.value as SiemForwarderKind)}
                >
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
              <Input
                id="siem-token"
                type="password"
                value={siemToken}
                onChange={(e) => setSiemToken(e.target.value)}
                placeholder={editingForwarder?.hasAuthToken ? "Leave blank to keep existing" : undefined}
                autoComplete="off"
              />
            </Field>
            <Field>
              <FieldLabel>Event types</FieldLabel>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={siemEventTypes.includes("control_event")}
                    onCheckedChange={(v) =>
                      setSiemEventTypes((prev) =>
                        v === true
                          ? [...new Set([...prev, "control_event"])]
                          : prev.filter((t) => t !== "control_event"),
                      )
                    }
                  />
                  Control events
                </label>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={siemEventTypes.includes("data_op")}
                    onCheckedChange={(v) =>
                      setSiemEventTypes((prev) =>
                        v === true
                          ? [...new Set([...prev, "data_op"])]
                          : prev.filter((t) => t !== "data_op"),
                      )
                    }
                  />
                  Data operations
                </label>
              </div>
            </Field>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={siemEnabled} onCheckedChange={(v) => setSiemEnabled(v === true)} />
                Enabled
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={siemEnrich} onCheckedChange={(v) => setSiemEnrich(v === true)} />
                Enrich with UPN, device posture, and PIM ticket ID before egress
              </label>
            </div>
          </div>
            <DialogFooter className="mx-0 mb-0 shrink-0">
              <Button
                type="button"
                variant="outline"
                disabled={savingForwarder}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={() => {
                  if (savingForwarder || saveForwarderInFlightRef.current) return
                  closeForwarderDialog()
                }}
              >
                Cancel
              </Button>
              <PendingButton
                type="submit"
                pending={savingForwarder}
                pendingLabel={editingForwarder ? "Saving…" : "Adding…"}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
              >
                {editingForwarder ? "Save changes" : "Add forwarder"}
              </PendingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {/* --- Dialog: Confirm Delete --- */}
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(o) => {
          if (!o && !deletePending && !deleteInFlightRef.current) {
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
            <ConsequenceList items={idpMappingDeleteConsequences(shownDelete.id)} />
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
                if (deletePending || deleteInFlightRef.current) return
                setDeleteError(null)
                setPendingDelete(null)
              }}
            >
              Cancel
            </Button>
            <PendingButton
              variant="destructive"
              pending={deletePending}
              pendingLabel={shownDelete?.kind === "link" ? "Removing…" : "Deleting…"}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => void confirmPendingDelete()}
            >
              {shownDelete?.kind === "link" ? "Remove link" : "Delete"}
            </PendingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}
