"use client"

/**
 * What every console page reads: the signed-in operator and deployment settings
 * from `stores/session.ts`, the open sheet and dialog from `stores/ui.ts`, and
 * the API's data from the resource hooks — with the rules more than one page
 * needs derived in one place: the overlay realms the chain allows, each node's
 * credential state, the role gates.
 *
 * It only reads. Writes are the mutation hooks in `use-realms.ts`, `use-nodes.ts`,
 * `use-control.ts` and `use-accounts.ts`. Nor does it poll: `useFleetPolling`
 * does, once for the whole console.
 */
import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useShallow } from "zustand/react/shallow"

import { toast } from "@/components/ui/toast"
import { accountKeys } from "@/hooks/use-accounts"
import { pkiKeys } from "@/hooks/use-certificates"
import { controlKeys, useRealmBlocks } from "@/hooks/use-control"
import { useGuardian } from "@/hooks/use-guardian"
import { useHealth } from "@/hooks/use-health"
import { useMe } from "@/hooks/use-me"
import { nodeKeys, useRealmNodes } from "@/hooks/use-nodes"
import { realmKeys, useRealms } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"
import { useRenewals } from "@/hooks/use-renewals"
import { telemetryKeys, useRealmTelemetry, type SeriesRange } from "@/hooks/use-telemetry"
import { FIXTURE_HOURS } from "@/lib/guardian/fixture-hours"
import { ago, barPct, daysLeft, fdate, ftime, plural, short } from "@/lib/guardian/format"
import { deploymentFrom, highestRole } from "@/lib/guardian/map"
import { toneForDays, type Tone } from "@/lib/guardian/tone"
import type { ApiBlock, ApiGuardian } from "@/lib/guardian/api-types"
import {
  EXTERNAL_AUDITOR,
  ROLE_LADDER,
  roleRank,
  type ConfluxNode,
  type Deployment,
  type NodeTelemetry,
  type OverlayRealm,
  type Role,
} from "@/lib/guardian/types"
import { ApiError } from "@/lib/query"
import { useScopeStore } from "@/stores/scope"
import { useSessionStore } from "@/stores/session"
import { useUiStore } from "@/stores/ui"

export interface NodeView extends ConfluxNode {
  realmName: string
  genesis: boolean
  role: "genesis" | "member"
  anchorShort: string
  /** The public address for a genesis node, the overlay address for a member. */
  addrShown: string | null
  revoked: boolean
  /** The block in force on it, if its realm's admin node holds one. */
  block: ApiBlock | null
  /** A phone running KyberSpace, not a computer running conflux. Named so because `phone` is the viewport elsewhere. */
  isPhone: boolean
  days: number
  /**
   * What its credential's clock asks of an operator: expired, or within 7
   * days. Null when it asks nothing: a credential with longer to run, a
   * revoked node's, and always a phone's, which renews whenever it next
   * starts, however long after its date. Every count and list of expiring or
   * expired nodes reads this, never `days`.
   */
  due: CredentialDue
  /** A phone in service whose credential is past its date: away, not failing, and it renews on its next start. */
  lapsed: boolean
  /** Its credential's level: `due`'s, and muted for a revoked node and for a phone at or near its date. */
  credTone: Tone
  credLabel: string
  /** Credential remaining, as a bar width in percent. */
  pct: number
  renewedAgo: string
}

export interface RealmView extends OverlayRealm {
  /** "Guardian realm" or the sub-realm's name, for headings. */
  title: string
  /** "guardian realm" or the sub-realm's name, for running text and lists. */
  label: string
  isRoot: boolean
  nodeCount: number
  realmIdShort: string
  realmIdFull: string
  days: number
  notAfterLabel: string
  tone: Tone
  /** Delegation remaining against the window a sub-realm is signed for, in percent. */
  pct: number
  /** Other active sub-realms using the same address range. */
  sharesRangeWith: string[]
}

/**
 * `GET /guardian` before it has answered, or for an account that may not ask:
 * nothing adopted, no window known. The console's first read waits for the
 * answer, so nothing is measured against these.
 */
const UNREAD: ApiGuardian = { adopted: false, nodeCredentialDays: 0, delegationDays: 0, renewalLeadDays: 0, credentialRefused: null, credentialUnchecked: null }

/**
 * How the guardian realm credential's last renewal stands: its mark, its word,
 * and what follows the word -- offline, failing (and when it last succeeded),
 * renewed (when), or not yet due (from when).
 */
function lastRenewalOf(d: Deployment): { tone: Tone; word: string; detail: string } {
  const at = d.lastRenewalAt
  if (d.upstream === "offline") return { tone: "muted", word: "Offline", detail: "the credential has no renewal endpoint" }
  if (d.upstream === "failing") return { tone: "bad", word: "Failing", detail: at ? `last succeeded ${ftime(at)}` : "never succeeded" }
  if (at) return { tone: "ok", word: "OK", detail: ftime(at) }
  return { tone: "muted", word: "Not yet due", detail: `renews in its last ${plural(d.renewalLeadDays, "day")}` }
}

/** What a node credential's clock asks of an operator (`NodeView.due`). */
export type CredentialDue = "expired" | "soon" | null

/**
 * A node credential's `due`, from the node as the API holds it: the one place
 * the 7 days and the two exceptions are written. A revoked node renews no
 * more, and a phone sleeps, changes networks and is switched off for days,
 * then renews when it next starts: neither is asked of anyone.
 */
function credentialDue(n: Pick<ConfluxNode, "kind" | "status" | "notAfter">): CredentialDue {
  if (n.status === "revoked" || n.kind === "phone") return null
  const d = daysLeft(n.notAfter)
  return d < 0 ? "expired" : d <= 7 ? "soon" : null
}

/** A credential's level by what its clock asks: Critical once expired, High within 7 days. */
const DUE_TONE: Record<NonNullable<CredentialDue>, Tone> = { expired: "bad", soon: "warn" }

/** The overlay realms whose fleet is read: every one not archived. */
const activeIdsOf = (realms: OverlayRealm[]) => realms.filter((r) => r.status !== "archived").map((r) => r.id)

/**
 * Who the operator is and what they may do, read without the fleet: the
 * session as signed in, and the roles the API reads off the current token
 * once it has been asked (an admin may have changed them since). The auditor
 * workspace reads only this, so an outside auditor -- who may read nothing
 * else -- is asked nothing else of.
 */
export function useOperator() {
  const { mode, session } = useSessionStore(useShallow((s) => ({ mode: s.mode, session: s.session })))
  const live = mode === "live"
  const me = useMe(live, { poll: false })
  const role: Role | null = live && me.data ? (highestRole(me.data.roles) ?? null) : session.role
  const rank = roleRank(role)
  return {
    live,
    session,
    me,
    role,
    rank,
    can: { audit: rank >= roleRank("auditor"), commission: rank >= roleRank("manager"), realm: rank >= roleRank("admin") },
    /** Holds guardian-external-auditor: raises and decides requests in the audits it is a member of. */
    externalAuditor: live && me.data ? me.data.roles.includes(EXTERNAL_AUDITOR) : !!session.externalAuditor,
    flash: (title: string) => toast.add({ title }),
  }
}

export function useConsole() {
  const { settings } = useSessionStore(useShallow((s) => ({ settings: s.settings })))
  const ui = useUiStore(
    useShallow((s) => ({
      drawer: s.drawer,
      drawerTab: s.drawerTab,
      setDrawerTab: s.setDrawerTab,
      modal: s.modal,
      bannerDismissed: s.bannerDismissed,
      openNode: s.openNode,
      closeNode: s.closeNode,
      certificate: s.certificate,
      openCertificate: s.openCertificate,
      closeCertificate: s.closeCertificate,
      openModal: s.openModal,
      closeModal: s.closeModal,
      closeModalIf: s.closeModalIf,
      replaceModalIf: s.replaceModalIf,
      dismissBanner: s.dismissBanner,
    }))
  )

  // The role the API reads off the current token, once it has been asked: an
  // admin may have changed it since sign-in. Until then, the one sign-in saw.
  const { live, session, me, role, rank, can, externalAuditor } = useOperator()
  // With no role the API refuses every read of the fleet: none is asked.
  const fleet = role !== null

  const guardian = useGuardian({ poll: false, enabled: fleet })
  const health = useHealth({ poll: false })
  const realmsQ = useRealms({ enabled: fleet })
  const allRealms = Object.values(realmsQ.data ?? {})
  const activeIds = fleet ? activeIdsOf(allRealms) : []
  const nodesQ = useRealmNodes(activeIds)
  const renewalsQ = useRenewals(activeIds, can.audit)
  const telemetryQ = useRealmTelemetry(activeIds, { enabled: !!guardian.data?.adopted, poll: false })
  const blocksQ = useRealmBlocks(activeIds, { enabled: !!guardian.data?.adopted, poll: false })

  // The readiness probe's last answer, unless it has failed to answer since: an
  // API out of reach says nothing of its dependencies, the signer among them,
  // and its last answer is no longer theirs.
  const ready = health.isError ? null : (health.data ?? null)
  const deployment = deploymentFrom(
    guardian.data ?? UNREAD,
    ready ?? { status: "unknown", checks: {} },
    settings,
    telemetryQ.store
  )
  const credDays = deployment.nodeCredentialDays
  const pathLen = deployment.pathLen
  const allNodes = nodesQ.data
  const renewals = renewalsQ.data

  // Every active realm the API lists, whatever the tier now says. A guardian
  // whose delegation buys no level (pathLen 0) has no sub-realm to list unless
  // a downgrade took the level away -- and then its sub-realms, and their nodes,
  // are still running, cut at their dates (the run cut), and must stay in sight.
  const realms = allRealms.filter((r) => r.status !== "archived")
  const archived = allRealms.filter((r) => r.status === "archived")
  const realmIds = new Set(realms.map((r) => r.id))
  const nodes = allNodes.filter((n) => realmIds.has(n.realm))
  const active = nodes.filter((n) => n.status === "active")

  const realmById = (id: string): OverlayRealm | undefined => realmsQ.data?.[id]
  const nodeById = (id: string): ConfluxNode | undefined => nodesQ.byId[id]
  const nodeCount = (id: string) => active.filter((n) => n.realm === id).length
  const realmLabel = (r: OverlayRealm) => (r.depth === 0 ? "guardian realm" : r.name)
  const rootRealm = realms.find((r) => r.depth === 0)
  const isGenesis = (n: ConfluxNode) => realmById(n.realm)?.depth === 0

  const cidrUse: Record<string, string[]> = {}
  for (const r of realms) if (r.depth > 0) (cidrUse[r.cidr] ??= []).push(r.name)

  const nodeView = (n: ConfluxNode): NodeView => {
    const d = daysLeft(n.notAfter)
    const revoked = n.status === "revoked"
    const genesis = isGenesis(n)
    const realm = realmById(n.realm)
    const block = blocksQ.byAnchor[n.anchor] ?? null
    const isPhone = n.kind === "phone"
    const due = credentialDue(n)
    const lapsed = isPhone && !revoked && d < 0
    return {
      ...n,
      realmName: realm ? realm.name : n.realm,
      genesis,
      role: genesis ? "genesis" : "member",
      anchorShort: short(n.anchor),
      addrShown: genesis ? n.publicAddr : n.address,
      revoked,
      block,
      isPhone,
      days: d,
      due,
      lapsed,
      // A phone is never Critical or High for its credential: at or near its date it is muted, as one away is.
      credTone: due ? DUE_TONE[due] : revoked || (isPhone && d <= 7) ? "muted" : "default",
      credLabel: revoked
        ? `revoked · ${d < 0 ? "lapsed" : `${d}d left`}`
        : lapsed
          ? `lapsed ${-d}d ago · renews on next start`
          : d < 0
            ? `expired ${-d}d ago`
            : `${d} days`,
      pct: revoked ? 0 : barPct(d, credDays, 2),
      renewedAgo: ago(n.lastRenewed),
    }
  }

  const realmView = (r: OverlayRealm): RealmView => {
    const d = daysLeft(r.notAfter)
    const full = r.anchorRealmId
    return {
      ...r,
      title: r.depth === 0 ? "Guardian realm" : r.name,
      label: realmLabel(r),
      isRoot: r.depth === 0,
      nodeCount: nodeCount(r.id),
      realmIdShort: `${full.slice(0, 16)}…`,
      realmIdFull: full,
      days: d,
      notAfterLabel: fdate(r.notAfter),
      tone: toneForDays(d),
      pct: barPct(d, deployment.delegationDays),
      sharesRangeWith: (cidrUse[r.cidr] ?? []).filter((x) => x !== r.name),
    }
  }

  /** What a node reports now: in-band from its realm's admin node, or as Prometheus last said. */
  const telemetryOf = (n: ConfluxNode): NodeTelemetry =>
    telemetryQ.data[n.id] ??
    (n.status === "revoked"
      ? { silent: true, why: "revoked" }
      : n.kind === "phone"
        ? { silent: true, why: "away" }
        : !n.exports
          ? { silent: true, why: "export off" }
          : { silent: true, why: "never reported" })

  const credNotAfter = deployment.credentialNotAfter
  const credLeft = credNotAfter ? daysLeft(credNotAfter) : 0
  const renewalsByHour = live ? renewalsQ.byHour : FIXTURE_HOURS

  return {
    live,
    deployment,
    session,
    credDays,
    pathLen,
    rank,
    can,
    roleId: ROLE_LADDER.find((r) => r.role === role)?.id ?? "no role",
    /** Signed in, and holding no guardian role any more: an admin took it away. */
    noRole: role === null,
    /** Holds guardian-external-auditor: with no role of the ladder, its console is the outside auditor's. */
    externalAuditor,
    adopted: deployment.credential === "adopted",
    signerDown: deployment.signer === "degraded",
    // GUARDIAN_CONSOLE_CONTROL=off: the console shows what is in force and acts
    // on nothing; operators act from the CLI with a control credential.
    cliControl: deployment.control === "cli",
    upstreamFailing: deployment.upstream === "failing",
    upstreamOffline: deployment.upstream === "offline",
    /**
     * What renews the guardian realm's credential, as every page says it:
     * Traveller online; offline, a re-issued credential put in place on the
     * host. `with` follows "renews with", `source` stands alone, `said` is the
     * sentence. `last` is how its last renewal stands (`lastRenewalOf`).
     */
    renewal: {
      ...(deployment.upstream === "offline"
        ? { with: "a re-issued credential", source: "Re-issued credential", said: "Renews with a re-issued credential, put in place on the host." }
        : { with: "Traveller", source: "Traveller", said: "Renews automatically with Traveller." }),
      last: lastRenewalOf(deployment),
    },
    cut: deployment.cut,
    store: deployment.metricsStore,
    /**
     * `GET /health/ready` as it last answered — each dependency's state and how
     * long it took to answer, and whether that made the API ready — or null
     * when it has not answered, or has stopped answering since: "No response".
     */
    health: ready,
    /** The blocks in force in a realm, and why they cannot be read when they cannot. */
    blocksOf: (realmId: string) => ({
      blocks: blocksQ.byRealm[realmId] ?? [],
      unreadable: blocksQ.unreadableIn(realmId),
      pending: blocksQ.pending,
    }),
    /** Where a realm's admin node stands, once its telemetry has been asked for. */
    inBandOf: (realmId: string) => telemetryQ.inBand[realmId] ?? { state: "off" as const, reason: null },
    realms,
    archived,
    allRealms,
    nodes,
    allNodes,
    active,
    /** The nodes whose credential's clock asks something of an operator (`due`): expired, or within 7 days. Never a phone. */
    expiring: active.filter((n) => credentialDue(n) !== null),
    renewals,
    /** The latest renewal refused in any shown realm's last day, as the API names it; null when none was. */
    lastRefusal: renewalsQ.lastRefusal,
    /**
     * How many renewals a node has asked for, as its realm's summary counted
     * them (up to `RENEWAL_COUNT_CAP`); undefined until that is read, and for
     * a role that may not read it.
     */
    renewalCountOf: (nodeId: string): number | undefined => renewalsQ.counts[nodeId],
    rootRealm,
    realmById,
    nodeById,
    nodeCount,
    realmLabel,
    isGenesis,
    nodeView,
    realmView,
    telemetryOf,
    credential: {
      name: deployment.name,
      days: credLeft,
      notAfter: credNotAfter,
      notAfterLabel: credNotAfter ? fdate(credNotAfter) : "—",
      pct: barPct(credLeft, 30),
      tone: (credLeft <= 14 ? "warn" : "default") as Tone,
      error: deployment.lastRenewalError ?? "",
    },
    renewalsByHour,
    renewed24: renewalsByHour.reduce((a, b) => a + b.renewed, 0),
    refused24: renewalsByHour.reduce((a, b) => a + b.refused, 0),
    /** Whether the first read of the fleet is still coming in, or failed. */
    status: {
      pending: guardian.isPending || health.isPending || realmsQ.isPending || nodesQ.pending || renewalsQ.pending || telemetryQ.pending,
      // Not health's: an API that is not ready answers 503 with what is down,
      // which the console shows rather than going away.
      error:
        guardian.error ??
        realmsQ.error ??
        nodesQ.error ??
        renewalsQ.error ??
        telemetryQ.error ??
        blocksQ.error ??
        // Only a 401: the session ended. Any other failure to ask is no reason
        // to take a working console away.
        (me.error instanceof ApiError && me.error.status === 401 ? me.error : null),
    },
    state: { drawer: ui.drawer, drawerTab: ui.drawerTab, modal: ui.modal, bannerDismissed: ui.bannerDismissed, certificate: ui.certificate },
    openCertificate: ui.openCertificate,
    closeCertificate: ui.closeCertificate,
    setDrawerTab: ui.setDrawerTab,
    openNode: ui.openNode,
    closeNode: ui.closeNode,
    openModal: ui.openModal,
    closeModal: ui.closeModal,
    closeModalIf: ui.closeModalIf,
    replaceModalIf: ui.replaceModalIf,
    dismissBanner: ui.dismissBanner,
    flash: (title: string) => toast.add({ title }),
  }
}

/**
 * The one reader that polls, mounted once for the whole console as
 * `FleetPoller`. Every other reader of these queries asks with no interval: an
 * observer with an interval refetches on its own timer, and a page reads the
 * fleet through some thirty components, so with an interval each, every realm
 * would be asked two or three times every 15 s — from one tab, against a
 * throttle of 120 requests a minute.
 *
 * Who the operator is, whether the API is ready, and how the delegation above
 * stands (renewal, the cut), whenever the console is live; what each node
 * reports and the blocks in force only while something on screen shows them
 * (`fleet`). Fixtures never change, so they are never polled. An account whose
 * role was taken away is asked who it is and nothing of the fleet, which the
 * API would refuse.
 */
export function useFleetPolling({ fleet }: { fleet: boolean }) {
  const live = useSessionStore((s) => s.mode === "live")
  useMe(live, { poll: live })
  useHealth({ poll: live })
  const reads = useOperator().role !== null
  const guardian = useGuardian({ poll: live, enabled: reads })
  const realms = useRealms({ enabled: reads })
  const activeIds = reads ? activeIdsOf(Object.values(realms.data ?? {})) : []
  const adopted = !!guardian.data?.adopted
  useRealmTelemetry(activeIds, { enabled: adopted, poll: live && fleet })
  useRealmBlocks(activeIds, { enabled: adopted, poll: live && fleet })
}

/**
 * The fleet a table shows, read again on the operator's ask: the realms, and
 * each one's nodes and the blocks in force there — every realm's, or only
 * those of `realmIds`.
 */
export function useRefreshFleet(realmIds?: string[]) {
  const realms = useRealms()
  const ids = realmIds ?? activeIdsOf(Object.values(realms.data ?? {}))
  return useRefresh([realmKeys.realms, ...ids.flatMap((id) => [nodeKeys.nodes(id), controlKeys.blocks(id)])])
}

/**
 * What one realm's nodes report, read again on the operator's ask: in-band and
 * from Prometheus, and each node's line over the range shown.
 */
export function useRefreshTelemetry(realmId: string, range: SeriesRange) {
  return useRefresh([
    telemetryKeys.telemetry(realmId),
    telemetryKeys.hour(realmId),
    telemetryKeys.series(realmId, range),
    nodeKeys.nodes(realmId),
  ])
}

/**
 * Manage's records, accounts', certificates' and every realm's control
 * record, read again on the operator's ask: every page loaded so far.
 */
export function useRefreshManageRecords() {
  return useRefresh([accountKeys.events, pkiKeys.events, controlKeys.all])
}

/** Throws away every cached read so the console fetches the fleet again. */
export function useRetryConsole() {
  const client = useQueryClient()
  return () => client.resetQueries()
}

/**
 * Empties both layers — the query cache and every store — once the console has
 * gone, so nothing of a session outlives it. The sign-in page calls it:
 * whoever arrives there, signed out or with a session that ended, starts from
 * nothing. Never clear in place: every query still mounted would refetch
 * against the session that just ended.
 */
export function useForgetSession() {
  const client = useQueryClient()
  useEffect(() => {
    client.clear()
    useUiStore.getState().reset()
    useSessionStore.getState().reset()
    useScopeStore.getState().reset()
  }, [client])
}
