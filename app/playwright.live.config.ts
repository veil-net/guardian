/**
 * End-to-end against the deployed stack, through caddy: the console in its own
 * container, signing in through Keycloak at /auth and driving the API with the
 * realm credential this guardian holds. Nothing here starts a server -- the
 * console is reached exactly as an operator reaches it. Deploy first:
 *
 *     ./setup.sh --seed-test-users …     (or docker compose up -d --build --wait)
 *
 * It shares the stack's database, so the specs run one at a time, name what
 * they create uniquely per run, and sweep up after themselves.
 */
import { defineConfig, devices } from "@playwright/test"

import { envFile } from "./e2e-live/env"

const APP_URL = envFile("GUARDIAN_APP_URL", "https://localhost")

export default defineConfig({
  testDir: "./e2e-live",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report-live" }]],
  use: {
    baseURL: APP_URL,
    // caddy's certificate is from the stack's own CA, which this browser does not trust.
    ignoreHTTPSErrors: true,
    // Neither, as the system suite: a failed journey's trace or screenshot keeps
    // what the deployment answered -- a manifest with its identity seed, the
    // tree's telemetry secret -- under test-results/.
    trace: "off",
    screenshot: "off",
    reducedMotion: "reduce",
  },
  projects: [{ name: "live", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
})
