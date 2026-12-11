import { readdirSync } from "node:fs"
import { join } from "node:path"

import { defineConfig, devices } from "@playwright/test"

/**
 * The system suite (e2e-system/), run by ci/system/run.sh inside its runner,
 * against a whole stack sealed off from everything but the runner and the
 * machines it starts. Never against a deployment.
 *
 * One spec per project, chained by dependencies, because each builds on the
 * last — the accounts, then the realms, then the machines in them — and a
 * failure skips everything downstream rather than failing it for the same
 * reason. ci/system/inside.sh removes the stack and the machines whatever
 * happened.
 *
 * Trace, video and screenshots are off: the pages carry manifests, identity
 * seeds and temporary passwords, and the report is a CI artifact. A failing
 * test attaches one screenshot with every `[data-sensitive]` element masked
 * (e2e-system/support/fixtures.ts).
 */
const out = process.env.SYSTEM_ARTIFACTS ?? "system-report"

// Every spec in e2e-system/, in the order its number gives, each a project
// named for its file: a spec cannot be written and left out of the run.
const SPECS = readdirSync(join(__dirname, "e2e-system"))
  .filter((f) => f.endsWith(".spec.ts"))
  .sort()
const ORDER = SPECS.map((f) => f.replace(/^\d+-/, "").replace(/\.spec\.ts$/, ""))

export default defineConfig({
  testDir: "./e2e-system",
  fullyParallel: false,
  // A stray .only would pass the run having run one test.
  forbidOnly: !!process.env.CI,
  workers: 1,
  retries: 0,
  timeout: 5 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [
    ["list"],
    ["html", { outputFolder: `${out}/report`, open: "never" }],
    ["junit", { outputFile: `${out}/junit.xml` }],
  ],
  outputDir: `${out}/test-results`,
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    baseURL: "https://guardian.test",
    ignoreHTTPSErrors: true,
    acceptDownloads: true,
    trace: "off",
    video: "off",
    screenshot: "off",
    reducedMotion: "reduce",
  },
  projects: [
    ...ORDER.map((name, i) => ({
      name,
      testMatch: new RegExp(`/${SPECS[i].replace(/\./g, "\\.")}$`),
      dependencies: i === 0 ? [] : [ORDER[i - 1]],
    })),
  ],
})
