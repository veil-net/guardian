import { readFileSync } from "node:fs"
import path from "node:path"

import ts from "typescript"

import { expect, test } from "@playwright/test"

import { FINDINGS } from "@/lib/server/fixture-report"

/**
 * The fixture backend's report says what the API's says: each finding's
 * words, read from `api/src/inventory/findings.ts` itself (types only, so it
 * runs as it is once its types are stripped).
 */
function apiFindings(): Record<string, unknown>[] {
  const file = path.resolve(test.info().project.testDir, "../../api/src/inventory/findings.ts")
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const loaded = { exports: {} as { FINDINGS?: Record<string, unknown>[] } }
  new Function("exports", "module", "require", js)(loaded.exports, loaded, () => ({}))
  return loaded.exports.FINDINGS!
}

test("the fixture's findings are the API's, word for word", () => {
  expect(FINDINGS.map((f) => ({ ...f }))).toEqual(apiFindings())
})
