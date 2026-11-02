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

const ORDER = ["stack", "accounts", "guardian", "realms", "fleet", "dataplane", "control", "telemetry", "inventory", "renewals", "roles", "lifecycle", "cli-control", "account-changes"]
const FILE: Record<string, string> = {
  stack: "00-stack",
  accounts: "10-accounts",
  guardian: "20-guardian",
  realms: "30-realms",
  fleet: "40-fleet",
  dataplane: "50-dataplane",
  control: "55-control",
  telemetry: "60-telemetry",
  inventory: "65-inventory",
  renewals: "70-renewals",
  roles: "80-roles",
  lifecycle: "90-lifecycle",
  "cli-control": "93-cli-control",
  "account-changes": "95-account-changes",
}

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
      testMatch: new RegExp(`${FILE[name]}\\.spec\\.ts$`),
      dependencies: i === 0 ? [] : [ORDER[i - 1]],
    })),
  ],
})
