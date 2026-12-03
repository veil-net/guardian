import { readFileSync } from "node:fs"
import path from "node:path"

import ts from "typescript"

import { expect, test } from "@playwright/test"

import { FINDINGS, LEFT_OUT } from "@/lib/server/fixture-report"

// Words, not a screen: one project reads them.
test.skip(({ isMobile }) => isMobile, "the same words on every screen")

/**
 * The fixture backend's report says what the API's says: each finding's
 * words, read from `api/src/inventory/findings.ts` itself (types only, so it
 * runs as it is once its types are stripped).
 */
function api(): { FINDINGS: Record<string, unknown>[]; LEFT_OUT: Record<string, unknown> } {
  const file = path.resolve(test.info().project.testDir, "../../api/src/inventory/findings.ts")
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const loaded = { exports: {} as ReturnType<typeof api> }
  new Function("exports", "module", "require", js)(loaded.exports, loaded, () => ({}))
  return loaded.exports
}

/** Each reason as it reads, a reason that takes a day given one. */
const read = (words: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(words).map(([k, v]) => [k, typeof v === "function" ? v("2 Dec 2026") : v]))

test("the fixture's findings are the API's, word for word", () => {
  expect(FINDINGS.map((f) => ({ ...f }))).toEqual(api().FINDINGS)
})

test("the fixture's reasons for leaving something out are the API's, word for word", () => {
  expect(read(LEFT_OUT)).toEqual(read(api().LEFT_OUT))
})
