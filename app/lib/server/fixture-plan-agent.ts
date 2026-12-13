import type { ApiAgentPlan, ApiAgentPlanStep, ApiInventory, ApiNarrative, ApiPlanStep } from "@/lib/guardian/api-types"
import { FIXTURE_AGENT_NAME } from "@/lib/guardian/fixtures"
import { DAY, FIXTURE_NOW } from "@/lib/guardian/format"

/**
 * What r.okafor's AI agent wrote for Discover, as the API keeps it
 * (`api/src/inventory/agent-plan.service.ts`): its analysis of the field
 * realm's migration plan over the first steps the plan computes, and its
 * sections for the field realm's readiness report and every realm's. The
 * other realms have none, so the pages show the computed plan and report
 * there, with the way to set the agent up (and office's, which the plan and
 * report suites read, stay as computed).
 */

const WRITTEN = new Date(FIXTURE_NOW - 2 * DAY + 14 * 60_000).toISOString()
/** The inventory moment it read: a week back, so the page has changes since to say. */
const BASED_ON = new Date(FIXTURE_NOW - 6 * DAY).toISOString()
const BY = FIXTURE_AGENT_NAME

/** The realms whose plan and report the agent keeps. */
const AGENT_PLAN_REALM = "field"

/** Services that appeared or changed after the moment, as the API's `InventoryService.changedSince` counts them. */
function changedAfter(view: ApiInventory, at: string): number {
  const t = Date.parse(at)
  const ids = new Set<string>()
  for (const s of view.services) if (Date.parse(s.firstSeen) > t) ids.add(s.id)
  for (const list of Object.values(view.changes)) for (const c of list) if (Date.parse(c.at) > t) ids.add(c.id)
  return ids.size
}

/** What the agent says of a step, by the change it is. */
function said(s: ApiPlanStep, order: number): ApiAgentPlanStep {
  const base = { key: s.key, order, group: null, blocked: null }
  switch (s.kind) {
    case "replace":
      return {
        ...base,
        reason: "Its protocol cannot negotiate post-quantum; the replacement takes the longest to plan.",
        owner: "Field team",
        targetDate: "2027-06-30",
        guidance:
          "No post-quantum IKE from this vendor yet. Carry the traffic over the overlay instead, then retire the tunnel.",
        sources: ["https://vendor.example/ipsec/roadmap"],
        blocked: "The vendor has no post-quantum IKE yet.",
      }
    case "client":
      return {
        ...base,
        reason: "The server already negotiates ML-KEM: one client update fixes it.",
        owner: "Gateway owner",
        targetDate: "2027-01-31",
        guidance:
          "Version 7.1 of the client offers ML-KEM; the server already does. Update it on each node that runs it.",
        sources: ["https://vendor.example/client/7.1"],
      }
    default:
      return {
        ...base,
        reason: "Its vendor has a fix today: one upgrade and one setting.",
        owner: "Field IT",
        targetDate: "2027-02-28",
        guidance: "Release 4.2 adds X25519MLKEM768: upgrade, then set tls.groups to offer it first.",
        sources: ["https://vendor.example/releases/4.2"],
        group: "Field TLS",
      }
  }
}

/**
 * The field realm's plan as the agent wrote it, over the plan's first three
 * steps (field has two); null for any other realm. The plan and the inventory
 * are read only for the realm that has one.
 */
export function fixtureAgentPlan(
  realmId: string,
  plan: () => ApiPlanStep[],
  inventory: () => ApiInventory
): ApiAgentPlan | null {
  if (realmId !== AGENT_PLAN_REALM) return null
  const steps = plan()
  if (steps.length === 0) return null
  return {
    id: "a9e1c2d3-0000-4000-8000-000000000001",
    realmId,
    writtenAt: WRITTEN,
    basedOn: BASED_ON,
    window: "7d",
    summary:
      "Two changes carry all of the exposure. Upgrade the mail server first: its vendor added hybrid ML-KEM in release 4.2, and the change is one setting once upgraded. The tunnel carries more traffic but waits on its vendor; plan its replacement now.",
    // In its own order: the quick fix before the replacement that waits on a vendor, the reverse of the computed
    // one; listed by that order, as the API keeps a plan's steps.
    steps: steps
      .slice(0, 3)
      .map((s, i, named) => said(s, named.length - i))
      .sort((a, b) => a.order - b.order),
    writtenBy: BY,
    changedSince: changedAfter(inventory(), BASED_ON),
  }
}

/** The agent's sections for the field realm's report and every realm's; null for any other realm, whose inventories are not read. */
export function fixtureNarrative(realmId: string | null, inventories: () => ApiInventory[]): ApiNarrative | null {
  if (realmId !== null && realmId !== AGENT_PLAN_REALM) return null
  return {
    id: realmId ? "b9e1c2d3-0000-4000-8000-000000000001" : "b9e1c2d3-0000-4000-8000-000000000002",
    realmId,
    writtenAt: WRITTEN,
    basedOn: BASED_ON,
    summary: "Readiness rose since the last report, from the hybrid groups enabled on the field gateways.",
    changes: "The field gateways now offer X25519MLKEM768; one backup client regressed to TLS 1.2.",
    risks: "The file share's RSA key transport, recorded today and readable later; the field tunnel's classical IKE.",
    recommendations:
      "Upgrade the file share to release 4.2 before February; plan the tunnel's replacement with the field team.",
    writtenBy: BY,
    changedSince: inventories().reduce((n, v) => n + changedAfter(v, BASED_ON), 0),
  }
}
