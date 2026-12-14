import { readFileSync } from "node:fs"
import path from "node:path"

import { expect, test } from "@playwright/test"

import { KIND_SPECS } from "@/lib/server/fixture-findings"

// Lists, not a screen: one project reads them.
test.skip(({ isMobile }) => isMobile, "the same lists on every screen")

/**
 * Each list of names a flow-records query is held to, as the API's own source
 * spells it (`export const NAME = [ 'a', 'b' ] as const`): the fixture backend
 * refuses and answers by the same lists, in the same order, which its refusals
 * name.
 */
function lists(...files: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const file of files) {
    const source = readFileSync(path.resolve(test.info().project.testDir, "../../api/src", file), "utf8")
    for (const [, name, body] of source.matchAll(/export const (\w+) = \[([^\]]*)\]/g))
      if (!body.includes("...")) out[name] = [...body.matchAll(/'([^']*)'/g)].map((m) => m[1])
  }
  return out
}

test("the fixture's kinds take the API's filters, fields, groupings and untrusted words, in its order", () => {
  const api = lists("flow-records/flow-query.dto.ts", "flow-records/flow-kinds.ts")
  const groups = (kind: keyof typeof KIND_SPECS) => Object.keys(KIND_SPECS[kind].groups)
  expect({
    flows: [KIND_SPECS.flows.filters, KIND_SPECS.flows.fields, groups("flows"), KIND_SPECS.flows.untrustedFields, KIND_SPECS.flows.untrustedGroups],
    probes: [KIND_SPECS.probes.filters, KIND_SPECS.probes.fields, groups("probes"), KIND_SPECS.probes.untrustedFields, KIND_SPECS.probes.untrustedGroups],
    refusals: [KIND_SPECS.refusals.filters, KIND_SPECS.refusals.fields, groups("refusals"), KIND_SPECS.refusals.untrustedFields, KIND_SPECS.refusals.untrustedGroups],
  }).toEqual({
    flows: [api.FLOW_FILTERS, api.FIELDS, api.GROUPS, api.UNTRUSTED_FIELDS, api.UNTRUSTED_GROUPS],
    probes: [api.PROBE_FILTERS, api.PROBE_FIELDS, api.PROBE_GROUPS, api.PROBE_UNTRUSTED_FIELDS, api.PROBE_UNTRUSTED_GROUPS],
    refusals: [api.REFUSAL_FILTERS, api.REFUSAL_FIELDS, api.REFUSAL_GROUPS, api.REFUSAL_UNTRUSTED_FIELDS, api.REFUSAL_UNTRUSTED_GROUPS],
  })
})
