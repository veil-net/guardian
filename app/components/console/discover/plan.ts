import { CRITICAL_WHY, protocolFamily } from "@/components/console/inventory/vocabulary"
import type { ApiPlanStep, PlanPhase } from "@/lib/guardian/api-types"

/**
 * The migration plan's words. The plan itself is the API's
 * (`GET /realms/:id/inventory/plan`, read by `useScopedPlan`): every pair at
 * critical or high risk, gathered into the changes that fix them (one per
 * server that must change, one per application that must), in two phases:
 * what is exposed now (critical) first, then what is open to harvest now,
 * decrypt later (high), each ranked by the at-risk flows its changes fix.
 */

export const PHASES: { key: PlanPhase; name: string; tone: "bad" | "warn"; about: string }[] = [
  {
    key: "now",
    name: "Exposed now",
    tone: "bad",
    about: `Broken without a quantum computer. ${CRITICAL_WHY} Change these first.`,
  },
  {
    key: "later",
    name: "Harvest now, decrypt later",
    tone: "warn",
    about: "Classical key exchange: traffic recorded today can be decrypted once a quantum computer exists. Ranked by at-risk flows.",
  },
]

/** What an upgrade moves its protocol to, from its first pair's: "TLS 1.3"; TLS for a probed endpoint, which has none. */
export const targetOf = (c: Pick<ApiPlanStep, "pairs">) => `${c.pairs[0] ? protocolFamily(c.pairs[0]) : "TLS"} 1.3`

/** What a change asks for, in words without its subject (a sheet that names it already): "Upgrade to TLS 1.3 with hybrid key exchange". */
export function changeWords(c: Pick<ApiPlanStep, "kind" | "subject" | "machines" | "pairs">) {
  switch (c.kind) {
    case "upgrade":
      return `Upgrade to ${targetOf(c)} with hybrid key exchange`
    case "hybrid":
      return "Enable hybrid key exchange on the server"
    case "client":
      return `Update ${c.subject} on ${c.machines === 1 ? "1 node" : `${c.machines} nodes`}`
    case "replace":
      return "Move this tunnel to VeilNet"
    default:
      return "Identify the side blocking post-quantum"
  }
}
