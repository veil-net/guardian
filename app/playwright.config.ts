import { defineConfig, devices } from "@playwright/test"

/**
 * UI and UX end-to-end tests for the console, against a production build.
 *
 * Three projects: `desktop` runs everything; `mobile` runs everything a phone
 * can reach (tests tagged `@desktop` are about the pinned sidebar and skip it);
 * `dark` repeats the page sweep, the accessibility checks and the screenshots in
 * the dark theme.
 *
 * Set `E2E_BASE_URL` to test a server that is already running instead of
 * building one.
 */
const PORT = Number(process.env.E2E_PORT ?? 3210)
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A retry is there to say whether a failure is the test's or the machine's,
  // never to pass it: in CI a test that passed only on a retry fails the run.
  retries: process.env.CI ? 2 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"], ["html", { open: "on-failure" }]],
  // Baselines are per platform: fonts and anti-aliasing differ between them.
  snapshotPathTemplate: "{testDir}/__screenshots__/{platform}/{projectName}/{arg}{ext}",
  // Rendering is deterministic on one platform, so the tolerance is a few
  // pixels of anti-aliasing: a ratio would let a whole missing control through.
  expect: {
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixels: 20 },
  },
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // The sign-in mark holds one still frame, so screenshots and timings are stable.
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      grepInvert: /@desktop/,
    },
    {
      name: "dark",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
      grep: /@sweep|@a11y|@visual/,
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        // The standalone server the image runs. It binds to HOSTNAME, which
        // docker sets to the container's own name, so it is set here as the
        // image sets it.
        command: `pnpm build && HOSTNAME=0.0.0.0 PORT=${PORT} pnpm start`,
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        env: { NEXT_TELEMETRY_DISABLED: "1" },
      },
})
