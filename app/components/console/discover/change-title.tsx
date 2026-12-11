import { targetOf } from "@/components/console/discover/plan"
import { protocolFamily } from "@/components/console/inventory/vocabulary"
import type { ApiPlanStep } from "@/lib/guardian/api-types"
import { plural } from "@/lib/guardian/format"

const mono = (text: string) => <span className="font-mono">{text}</span>

/**
 * What a change asks for, in a few words, its subject in mono: the Plan's
 * step and the readiness report's, so that an application ("node") never
 * reads as the nodes it runs on.
 */
export function ChangeTitle({ c }: { c: Pick<ApiPlanStep, "kind" | "subject" | "machines" | "pairs"> }) {
  switch (c.kind) {
    case "upgrade":
      return (
        <>
          Upgrade {mono(c.subject)} to {targetOf(c)} with hybrid key exchange
        </>
      )
    case "hybrid":
      return <>Enable hybrid key exchange on {mono(c.subject)}</>
    case "client":
      return (
        <>
          Update {mono(c.subject)} on {plural(c.machines, "node")}
        </>
      )
    case "replace":
      return (
        <>
          Replace the {protocolFamily(c.pairs[0])} tunnel to {mono(c.subject)} with VeilNet
        </>
      )
    default:
      return <>Identify the side blocking post-quantum on {mono(c.subject)}</>
  }
}
