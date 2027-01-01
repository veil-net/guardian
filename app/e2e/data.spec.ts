import http from "node:http"
import type { Page, Response } from "@playwright/test"
import { asRole, capabilitiesAs, chooseRealm, dialog, expect, expectRefusal, holdAnswers, isMobile, openPage, productPages, rail, tabBar, test, toast } from "./fixtures"

const products = (page: Page) => (isMobile(page) ? tabBar(page) : rail(page))

async function goDataPage(page: Page, title: string, href: string) {
  if (isMobile(page)) {
    await page.goto(href)
  } else {
    await openPage(page, "Data", title)
  }
}

async function unmountExplorerToBuckets(page: Page) {
  if (isMobile(page)) {
    await tabBar(page).getByRole("link", { name: "Data", exact: true }).click()
    await expect(page.getByRole("heading", { level: 1, name: "Data", exact: true })).toBeVisible()
  } else {
    await productPages(page, "Data").getByRole("link", { name: "Buckets", exact: true }).click()
    await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()
  }
}

async function uploadS3File(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
  userMeta?: Array<{ key: string; value: string }>,
) {
  await page.getByRole("button", { name: "Upload object" }).click()
  const dlg = dialog(page, /^Upload object to /)
  await dlg.getByLabel("File").setInputFiles(file)
  if (userMeta && userMeta.length > 0) {
    await dlg.getByRole("button", { name: /User metadata \(x-amz-meta-\*\)/ }).click()
    for (let i = 0; i < userMeta.length; i += 1) {
      if (i > 0) await dlg.getByRole("button", { name: "Add metadata" }).click()
      await dlg.getByLabel(`Metadata key ${i + 1}`).fill(userMeta[i]!.key)
      await dlg.getByLabel(`Metadata value ${i + 1}`).fill(userMeta[i]!.value)
    }
  }
  await dlg.getByRole("button", { name: "Upload", exact: true }).click()
  await expect(dlg).toBeHidden()
}

async function settleResponse(page: Page, respPromise: Promise<Response>) {
  const resp = await respPromise
  await resp.finished()
  await page.evaluate(
    () => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => setTimeout(r, 0)), 0)),
  )
}

type ClusterNodeMock = {
  id: string
  name: string
  hasSavedS3Credentials: boolean
  dataS3AccessKeyId: string | null
}

async function installClusterRetargetMock(page: import("@playwright/test").Page) {
  let savedCluster: { nodes: ClusterNodeMock[] } | null = null
  const state = {
    removeNodeA: false,
    removeNodeB: false,
    nodeAHasKey: undefined as boolean | undefined,
    nodeBHasKey: undefined as boolean | undefined,
    nodeBKeyId: "VNWS02KEY0002",
    holdNext: false,
    clusterGate: Promise.resolve(),
    releaseCluster: () => {},
    holdCluster() {
      this.holdNext = true
      this.clusterGate = new Promise<void>((resolve) => {
        this.releaseCluster = resolve
      })
    },
  }
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    if (!savedCluster) {
      const resp = await route.fetch()
      savedCluster = (await resp.json()) as { nodes: ClusterNodeMock[] }
    }
    if (state.holdNext) {
      state.holdNext = false
      await state.clusterGate
    }
    return route.fulfill({
      json: {
        ...savedCluster,
        nodes: savedCluster.nodes
          .filter((n) => (!state.removeNodeA || n.id !== "n-ws-ops-01") && (!state.removeNodeB || n.id !== "n-ws-ops-02"))
          .map((n) => {
            if (n.id === "n-ws-ops-01" && state.nodeAHasKey !== undefined) {
              return { ...n, hasSavedS3Credentials: state.nodeAHasKey }
            }
            if (n.id === "n-ws-ops-02" && state.nodeBHasKey !== undefined) {
              return {
                ...n,
                hasSavedS3Credentials: state.nodeBHasKey,
                dataS3AccessKeyId: state.nodeBHasKey ? state.nodeBKeyId : null,
              }
            }
            return n
          }),
      },
    })
  })
  return state
}

test("data overview shows dual-stack endpoints, quota hints, Key saved badge, inline edits, and Host commands", async ({ page }) => {
  await page.goto("/data")
  await expect(page.getByRole("heading", { level: 1, name: "Data", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open ws-ops-01\b/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open ws-ops-02\b/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open rugged-01\b/ })).toBeVisible()

  // Dual-stack IPv6 + IPv4 endpoints, quota hint, and Key saved badge.
  const ws01Row = isMobile(page)
    ? page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Open ws-ops-01\b/ }) })
    : page.locator("table").getByRole("row").filter({ hasText: "ws-ops-01" })
  await expect(ws01Row).toContainText("Key saved")
  await expect(ws01Row).toContainText("500GiB")
  if (!isMobile(page)) {
    await expect(ws01Row).toContainText("http://[fd")
    await expect(ws01Row).toContainText("http://10.20.0.5:9000")
  }

  const freezesList = isMobile(page)
    ? page.getByRole("list", { name: "Active holds and freezes" })
    : page.locator("[data-slot=card]").filter({ hasText: "Active holds and freezes" }).locator("table")
  await expect(freezesList.getByText("Quarterly compliance hold")).toBeVisible()
  await expect(freezesList.getByText("Indefinite hold")).toBeVisible()

  // Open StorageNodeSheet and verify inline edits + Host commands.
  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText("http://[fd")
  await expect(sheet).toContainText("http://10.20.0.5:9000")
  await expect(sheet).toContainText("500GiB")

  // Inline edit Zone.
  await sheet.getByRole("button", { name: "Edit zone" }).click()
  const zoneForm = sheet.getByRole("form", { name: "Edit zone" })
  await zoneForm.getByLabel("Zone").fill("site-alpha")
  await zoneForm.getByRole("button", { name: "Save" }).click()
  await expect(sheet).toContainText("site-alpha")

  // Inline edit Storage quota hint.
  await sheet.getByRole("button", { name: "Edit storage quota hint" }).click()
  const quotaForm = sheet.getByRole("form", { name: "Edit storage quota hint" })
  await quotaForm.getByLabel("Storage quota hint").fill("750GiB")
  await quotaForm.getByRole("button", { name: "Save" }).click()
  await expect(sheet).toContainText("750GiB")

  // Inline edit S3 endpoint hint.
  await sheet.getByRole("button", { name: "Edit S3 endpoint hint" }).click()
  const epForm = sheet.getByRole("form", { name: "Edit S3 endpoint hint" })
  await epForm.getByLabel("S3 endpoint hint").fill("overlay:9090")
  await epForm.getByRole("button", { name: "Save" }).click()
  await expect(sheet).toContainText("overlay:9090")

  // Host commands tab.
  await sheet.getByRole("tab", { name: "Host commands" }).click()
  await expect(sheet).toContainText("sudo conflux data -scrub")
  await expect(sheet).toContainText("sudo conflux s3 export /var/lib/conflux-s3/s3.ini")
  await expect(sheet).toContainText("sudo conflux s3 rotate --out /var/lib/conflux-s3/s3.ini")
})

test("data overview shows 503 unavailable state and 4-step Storage setup guide when unconfigured", async ({ page }) => {
  expectRefusal(page, 503)
  await page.route("**/api/guardian/data/cluster*", (route) =>
    route.fulfill({ status: 503, json: { statusCode: 503, message: "Storage control API offline" } }),
  )
  await page.goto("/data")
  await expect(page.getByText("Storage nodes unavailable")).toBeVisible()
  await expect(page.getByRole("alert").filter({ hasText: "Could not load storage cluster" })).toContainText("HTTP 503")

  await page.unroute("**/api/guardian/data/cluster*")
  await page.route("**/api/guardian/data/cluster*", (route) =>
    route.fulfill({
      json: {
        realmId: "all",
        dataNodes: 1,
        zones: [{ zone: "unassigned", count: 1 }],
        nodes: [
          {
            id: "n-unconf-1",
            realmId: "office",
            name: "storage-new-1",
            anchorId: "anchor1unconfiguredstorage0000000000000000000000",
            role: "member",
            dataNode: true,
            dataZone: null,
            dataS3Endpoint: null,
            dataMaxSize: null,
            address: "10.20.0.99",
            overlayIpv6: "fd32:6285:a778::99",
            hasSavedS3Credentials: false,
            dataS3AccessKeyId: null,
            status: "active",
          },
        ],
        buckets: 0,
        wormBuckets: 0,
        activeFreezes: 0,
        events24h: { ops: 0, refused: 0, canaryHits: 0, bitrot: 0, repairs: 0 },
        prometheus: "none",
        metrics: {
          opsTotal: null,
          readBytesTotal: null,
          writtenBytesTotal: null,
          refusedTotal: null,
          repairsTotal: null,
          bitrotTotal: null,
          canaryHitsTotal: null,
          buckets: null,
          objects: null,
          shards: null,
          storedBytes: null,
          maxBytes: null,
          availableBytes: null,
          diskFreeBytes: null,
          diskTotalBytes: null,
          activeStreams: null,
        },
      },
    }),
  )
  await page.goto("/data")
  const guide = page.locator("[data-slot=card]").filter({ hasText: "Storage setup guide" })
  await expect(guide).toBeVisible()
  await expect(guide).toContainText("1. Storage node")
  await expect(guide).toContainText("2. S3 listener")
  await expect(guide).toContainText("3. Bucket & policy")
  await expect(guide).toContainText("4. Browse or connect S3")
  await expect(guide.getByRole("link", { name: "Open S3 browser" })).toHaveAttribute("href", /\/data\/explorer/)
  await expect(guide.getByRole("button", { name: "External S3 client" })).toBeVisible()
})

test("ConnectS3Sheet shows External S3 client copy, Open S3 browser link, dual-stack URLs, overlay vs loopback toggle, and all 4 client tabs", async ({ page }) => {
  await page.goto("/data")
  await page.getByRole("button", { name: "External S3 client" }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText("External S3 client")
  await expect(sheet).toContainText("Browse, upload, and manage objects directly inside Guardian")
  await expect(sheet.getByRole("link", { name: "Open S3 browser" })).toHaveAttribute(
    "href",
    /^\/data\/explorer\?realm=/,
  )
  await expect(sheet).toContainText("http://[fd")
  await expect(sheet).toContainText("http://10.20.0.5:9000")

  // Switch between VeilNet overlay and Node loopback.
  await sheet.getByRole("tab", { name: "Node loopback" }).click()
  await expect(sheet).toContainText("http://127.0.0.1:9000")
  await sheet.getByRole("tab", { name: "VeilNet overlay" }).click()
  await expect(sheet).toContainText("http://[fd")

  // Verify all 4 tabs.
  await expect(sheet).toContainText("aws --endpoint-url")
  await sheet.getByRole("tab", { name: "rclone" }).click()
  await expect(sheet).toContainText("[veilnet-s3]")
  await expect(sheet).toContainText("force_path_style = true")
  await sheet.getByRole("tab", { name: "SDKs" }).click()
  await expect(sheet).toContainText("boto3")
  await sheet.getByRole("tab", { name: "Conflux" }).click()
  await expect(sheet).toContainText("sudo conflux data -create-bucket")
  await expect(sheet).toContainText("sudo conflux data -rotate-key")
})

test("buckets CRUD via StepsForm, 1-click physical creation, IdP-free ACL wizard, and draft simulation", async ({ page }) => {
  await page.goto("/data/buckets?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()

  // Register bucket with validation error first, then valid name + 1-click physical creation on ws-ops-01.
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("BAD_NAME")
  await reg.getByRole("button", { name: "Next" }).click()
  await expect(reg.getByRole("alert")).toContainText("lowercase")
  await reg.getByLabel("Bucket name").fill("mission-archive")
  await reg.getByLabel("Description").fill("Mission artifacts")
  const physCheckbox = reg.getByRole("checkbox", { name: /Create physical bucket on ws-ops-01 now/ })
  await expect(physCheckbox).toBeVisible()
  await physCheckbox.check()
  await reg.getByRole("button", { name: "Next" }).click()
  // Step 2: access posture -> Next
  await reg.getByRole("button", { name: "Next" }).click()
  // Step 3: options -> Next
  await reg.getByRole("button", { name: "Next" }).click()
  // Step 4: review & submit
  await reg.getByRole("button", { name: "Register and publish" }).click()

  const regDone = dialog(page, "mission-archive registered")
  await expect(regDone).toBeVisible()
  await expect(regDone).toContainText("Physical bucket created on ws-ops-01")
  await regDone.getByRole("button", { name: "Done" }).click()

  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toContainText("mission-archive")
  await expect(sheet).toContainText("sudo conflux data -rotate-key -bucket mission-archive -reencrypt")

  // Access policy tab -> edit via DataPolicyWizard (IdP-free subjects + Step 4 draftSpec simulation).
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await sheet.getByRole("button", { name: /Edit policy|Set up policy/ }).click()
  const pol = dialog(page, /Access policy for mission-archive/)
  // Step 1: posture -> Next
  await pol.getByRole("button", { name: "Next" }).click()
  // Step 2: rules
  await pol.getByRole("button", { name: "Add rule" }).click()
  const subjectSelect = pol.getByLabel("Rule 1 subject")
  const options = await subjectSelect.locator("option").allTextContents()
  expect(options).toEqual(["Realm", "Specific node", "Compartment (taint)", "Any node"])
  await subjectSelect.selectOption("any")
  await pol.getByRole("button", { name: "Next" }).click()
  // Step 3: canary pattern -> Next
  await pol.getByLabel("Canary prefixes").fill("canary/")
  await pol.getByRole("button", { name: "Next" }).click()
  // Step 4: pre-publish draftSpec simulation
  await pol.getByLabel("Simulation key").fill("canary/probe.txt")
  await pol.getByRole("button", { name: "Test draft" }).click()
  await expect(pol).toContainText("Canary hit")
  await pol.getByRole("button", { name: /Save policy|Publish policy/ }).click()
  await expect(pol).toBeHidden()

  // Close sheet and run standalone simulator on Policies & holds.
  await page.keyboard.press("Escape")
  await expect(sheet).toBeHidden()
  await goDataPage(page, "Policies & holds", "/data/policies?realm=office")
  await page.getByRole("button", { name: "Test access" }).click()
  const sim = dialog(page, "Test bucket access")
  await sim.getByLabel("Bucket").selectOption("classified-intel")
  await sim.getByLabel("Object key (optional)").fill("canary/probe.txt")
  await sim.getByRole("button", { name: "Run simulation" }).click()
  await expect(sim).toContainText("Canary triggered")
})

test("whole-bucket WORM hold via DataFreezeWizard and ConsequenceList lift enforces decoy admin RBAC", async ({ page }) => {
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open field-telemetry\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("button", { name: "Lock or freeze" }).click()

  const lock = dialog(page, "Apply hold or freeze")
  // Step 1: Whole-bucket WORM hold (default) -> Next
  await lock.getByRole("button", { name: "Next" }).click()
  // Step 2: details
  await lock.getByLabel("Reason").fill("Legal preservation")
  await lock.getByRole("button", { name: "Next" }).click()
  // Step 3: review, typed confirmation check, & submit
  await lock.getByLabel("Type field-telemetry to confirm").fill("wrong-name")
  await lock.getByRole("button", { name: "Apply WORM hold" }).click()
  await expect(lock.getByRole("alert")).toContainText("Type field-telemetry to confirm.")
  await lock.getByLabel("Type field-telemetry to confirm").fill("field-telemetry")
  await lock.getByRole("button", { name: "Apply WORM hold" }).click()

  await sheet.getByRole("tab", { name: /Holds & freezes/ }).click()
  await expect(sheet).toContainText("Legal preservation")
  await expect(sheet).toContainText("Indefinite hold")
  await sheet.getByRole("button", { name: "Lift" }).click()
  const liftDialog = dialog(page, "Lift freeze on field-telemetry?")
  await expect(liftDialog).toContainText("Authorized put, delete, and key-rotation ops resume on field-telemetry.")
  await liftDialog.getByRole("button", { name: "Lift freeze" }).click()
  await expect(sheet).toContainText("No active holds or freezes")

  // Admin sees decoy-redirect warning when lifting a decoy freeze.
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const adminSheet = page.locator("[data-slot=sheet-content]")
  await adminSheet.getByRole("tab", { name: /Holds & freezes/ }).click()
  await adminSheet.getByRole("button", { name: "Lift" }).click()
  const decoyDialog = dialog(page, "Lift freeze on classified-intel?")
  await expect(decoyDialog).toContainText("and stops redirecting reads to decoy-trap")
  await decoyDialog.getByRole("button", { name: "Cancel" }).click()

  // Manager cannot see decoy redirect option or lift a decoy freeze.
  await asRole(page, "manager")
  await page.goto("/data")
  const mgrFreezes = isMobile(page)
    ? page.getByRole("list", { name: "Active holds and freezes" })
    : page.locator("[data-slot=card]").filter({ hasText: "Active holds and freezes" }).locator("table")
  await expect(mgrFreezes.getByText("Admin only")).toBeVisible()
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Lock or freeze" }).click()
  const mgrLock = dialog(page, "Apply hold or freeze")
  await mgrLock.getByRole("radio", { name: /Suspect-caller freeze/ }).click()
  await mgrLock.getByRole("button", { name: "Next" }).click()
  await expect(mgrLock.getByLabel(/Decoy redirect bucket/)).toHaveCount(0)
})

test("S3 Explorer auto-connects, syncs physical buckets, browses prefixes, uploads >150KB, deletes, and manages saved keys", async ({ page }) => {
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  // Sync strip: unregistered field-staging -> Register pre-fills RegisterBucketWizard.
  const syncStrip = page.locator("div").filter({ hasText: "Bucket sync:" }).first()
  await expect(syncStrip).toContainText("field-staging")
  await expect(syncStrip).toContainText("decoy-trap")
  await syncStrip.locator("span").filter({ hasText: "field-staging" }).getByRole("button", { name: "Register" }).click()
  const regWizard = dialog(page, "Register bucket")
  await expect(regWizard.getByLabel("Bucket name")).toHaveValue("field-staging")
  await page.keyboard.press("Escape")

  // Sync strip: missing decoy-trap -> Create creates it on ws-ops-01.
  await syncStrip.locator("span").filter({ hasText: "decoy-trap" }).getByRole("button", { name: "Create" }).click()
  await expect(syncStrip.locator("span").filter({ hasText: "decoy-trap" })).toHaveCount(0)

  // Prefix navigation: telemetry/ -> capture-01.parquet HEAD sheet.
  const objectList = isMobile(page) ? page.getByRole("list", { name: "S3 objects" }) : page.locator("table")
  await objectList.getByRole("button", { name: /telemetry\// }).click()
  await expect(objectList.getByText("capture-01.parquet")).toBeVisible()
  await objectList.getByRole("button", { name: /^Open .*capture-01\.parquet/ }).click()
  const objSheet = page.locator("[data-slot=sheet-content]")
  await expect(objSheet).toContainText("application/vnd.apache.parquet")
  await expect(objSheet).toContainText("ML-KEM-1024/ML-DSA-87")
  await page.keyboard.press("Escape")

  // Return to root prefix and upload a > 150 KB application/json file (proving BFF bypasses MAX_BODY = 100_000).
  await page.getByRole("navigation", { name: "Object prefix path" }).getByRole("button", { name: "/" }).click()
  const largePayload = JSON.stringify({ pad: "x".repeat(160_000) })
  const putDone = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/data/s3/sessions/") && r.url().includes("large-upload.json"),
  )
  await uploadS3File(page, {
    name: "large-upload.json",
    mimeType: "application/json",
    buffer: Buffer.from(largePayload, "utf8"),
  })
  const putResp = await putDone
  expect(putResp.status()).toBe(200)
  await expect(objectList.getByText("large-upload.json")).toBeVisible()

  // Delete object with ConsequenceList confirmation.
  if (isMobile(page)) {
    await objectList.getByRole("button", { name: /large-upload\.json/ }).click()
    await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete object" }).click()
  } else {
    await objectList.getByRole("button", { name: "Delete large-upload.json" }).click()
  }
  const delDialog = dialog(page, "Delete large-upload.json?")
  await expect(delDialog).toContainText("Writes and replicates a signed tombstone")
  await delDialog.getByRole("button", { name: "Delete object" }).click()
  await expect(delDialog).toBeHidden()
  await expect(objectList.getByText("large-upload.json")).toHaveCount(0)

  // Switch to ws-ops-02 (no saved key), connect via ConnectNodeS3Dialog with opt-in seal, then clear saved key.
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02" })
  await expect(page.getByRole("button", { name: "Connect with S3 key" }).first()).toBeVisible()
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const conn = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await conn.getByLabel("Access key ID").fill("VN00TESTKEY1234567890")
  await conn.getByLabel("Secret access key").fill("test-secret-do-not-echo")
  await conn.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await conn.getByRole("button", { name: "Connect and save" }).click()
  await expect(conn).toBeHidden()
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Manage key" }).click()
  const manage = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await manage.getByRole("button", { name: "Clear saved key" }).click()
  await expect(manage).toContainText("Deletes the sealed S3 keypair stored for ws-ops-02 in Postgres.")
  await manage.getByRole("button", { name: "Clear saved key" }).click()
})

test("auditor sees read-only views with redacted taints and no write controls", async ({ page }) => {
  await asRole(page, "auditor")
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    const res = await route.fetch()
    const items = (await res.json()) as Array<Record<string, unknown>>
    return route.fulfill({
      response: res,
      json: [
        {
          id: "acl-default-redacted",
          realmId: "office",
          bucket: "",
          name: "default-policy",
          status: "active",
          spec: {
            id: "default-policy",
            bucket: "",
            defaultDeny: true,
            rules: [],
            residencyTaints: [],
            residencyRealms: [],
            canaryBucket: false,
            canaryPrefixes: [],
            requireJitDekWrap: false,
            opsPerSec: 0,
            maxConcurrentStreams: 0,
          },
          notAfter: null,
          reached: 2,
          taintsRedacted: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        ...items,
      ],
    })
  })
  await page.goto("/data/buckets?realm=office")
  await expect(page.getByRole("button", { name: "Register bucket" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Open S3 browser" })).toBeVisible()
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await expect(sheet).toContainText("Compartment (taint) selectors are redacted")
  await expect(sheet.getByRole("button", { name: /Edit policy|Save policy|Publish policy/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await goDataPage(page, "Policies & holds", "/data/policies?realm=office")
  await expect(page.getByText("Redacted (read-only view)")).toBeVisible()
})

test("user role is redirected from /data to /data/audit and refused 403 on S3 credentials and sessions", async ({ page }) => {
  expectRefusal(page, 403)
  await asRole(page, "user")
  await page.goto("/data")
  await expect(page).toHaveURL(/\/data\/audit$/)
  await expect(page.getByText("Data operations involving nodes you own.")).toBeVisible()
  await expect(page.getByText("lab-scratch")).toHaveCount(0)
  await expect(page.getByText("field-telemetry")).toHaveCount(0)

  const credStatus = await page.evaluate(async () => {
    const r = await fetch("/api/guardian/realms/office/data/nodes/n-ws-ops-01/s3-credentials", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessKeyId: "VN123", secretAccessKey: "sec" }),
    })
    return r.status
  })
  expect(credStatus).toBe(403)

  const sessStatus = await page.evaluate(async () => {
    const r = await fetch("/api/guardian/realms/office/data/s3/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "n-ws-ops-01" }),
    })
    return r.status
  })
  expect(sessStatus).toBe(403)
})

test("activity log filters by op, nodeId, callerAnchorId, and exposes Export CSV link", async ({ page }) => {
  await page.goto("/data/audit")
  await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
  const exportLink = page.getByRole("link", { name: "Export CSV" })
  await expect(exportLink).toBeVisible()
  await expect(exportLink).toHaveAttribute("href", /^\/api\/guardian\/data\/audit\.csv/)

  await page.getByLabel("Filter by storage node").selectOption({ label: "ws-ops-01" })
  await expect(exportLink).toHaveAttribute("href", /nodeId=/)
  await page.getByLabel("Filter by caller").selectOption({ label: "ws-ops-02" })
  await expect(exportLink).toHaveAttribute("href", /callerAnchorId=/)
  await page.getByRole("button", { name: "Clear filters" }).first().click()

  await page.getByLabel("Filter by operation").selectOption("CANARY_HIT")
  const log = isMobile(page) ? page.getByRole("list", { name: "Data activity" }) : page.locator("table")
  await expect(log.getByText("canary/keys-export-2026.tar")).toBeVisible()
  await log.getByText("canary/keys-export-2026.tar").click()
  await expect(page.locator("[data-slot=sheet-content]")).toContainText("ML-KEM-1024/ML-DSA-87")
})

test("missing data capability shows disabled section page while keeping Data visible", async ({ page }) => {
  await capabilitiesAs(page, { data: false, dataNode: false })
  await page.goto("/overview")
  await expect(products(page).getByRole("link", { name: /^Data\b/ })).toBeVisible()
  await page.goto("/data")
  await expect(page.getByRole("heading", { name: "Data is not enabled on this guardian" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Acquire new credentials" })).toBeVisible()
  await expect(page.locator("body")).not.toContainText("CAPABILITY_")
})

test("data audit bucket filter submits on Enter, Refresh fires one request, and DataOverview freezes reset page on realm change", async ({ page }) => {
  await page.goto("/data/audit")
  await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0)

  const bucketInput = page.getByRole("searchbox", { name: "Filter by bucket" })
  await expect(bucketInput).toHaveAttribute("placeholder", "Exact bucket (Enter)")
  let bucketRequests = 0
  const onBucket = (r: import("@playwright/test").Request) => {
    if (new URL(r.url()).pathname === "/api/guardian/data/audit" && new URL(r.url()).searchParams.has("bucket")) {
      bucketRequests++
    }
  }
  page.on("request", onBucket)
  await bucketInput.fill("classified-intel")
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  expect(bucketRequests).toBe(0)
  const submitted = page.waitForRequest(
    (r) => new URL(r.url()).pathname === "/api/guardian/data/audit" && new URL(r.url()).searchParams.get("bucket") === "classified-intel",
  )
  await bucketInput.press("Enter")
  await submitted
  expect(bucketRequests).toBe(1)
  page.off("request", onBucket)

  // Refresh fires exactly one audit request.
  let refreshRequests = 0
  const onRefresh = (r: import("@playwright/test").Request) => {
    if (new URL(r.url()).pathname === "/api/guardian/data/audit") refreshRequests++
  }
  page.on("request", onRefresh)
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/data/audit")
  await page.getByRole("button", { name: "Refresh data activity" }).click()
  await settleResponse(page, refreshed)
  expect(refreshRequests).toBe(1)
  page.off("request", onRefresh)

  // Load older -> Refresh data activity sends exactly one page-1 request (no cursor).
  await page.route(/\/api\/guardian\/data\/audit(\?.*)?$/, (route) => {
    const url = new URL(route.request().url())
    const isPage2 = url.searchParams.get("cursor") === "cursor-page-2"
    return route.fulfill({
      json: {
        items: [
          {
            id: isPage2 ? "5f1c0a2e-0000-4000-8000-0000000de902" : "5f1c0a2e-0000-4000-8000-0000000de901",
            realmId: "office",
            nodeId: "n-gateway-1",
            bucket: "classified-intel",
            objectId: isPage2 ? "page-2-obj.bin" : "page-1-obj.bin",
            op: "GET",
            outcome: "ok",
            callerAnchorId: null,
            manifestVersion: 1,
            shardIndex: 0,
            bytes: 128,
            latencyMs: 2.5,
            ruleId: null,
            grantId: null,
            pqcSuite: "ML-KEM-1024/ML-DSA-87",
            observedAt: isPage2 ? "2026-09-22T00:00:00.000Z" : "2026-09-23T00:00:00.000Z",
          },
        ],
        nextCursor: isPage2 ? null : "cursor-page-2",
      },
    })
  })
  await page.goto("/data/audit")
  const auditList = isMobile(page) ? page.getByRole("list", { name: "Data activity" }) : page.locator("table")
  await expect(auditList.getByText("page-1-obj.bin")).toBeVisible()
  const page2Resp = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/guardian/data/audit" && new URL(r.url()).searchParams.get("cursor") === "cursor-page-2",
  )
  await page.getByRole("button", { name: "Load older" }).click()
  await page2Resp
  await expect(auditList.getByText("page-2-obj.bin")).toBeVisible()
  const postCursorReqs: URL[] = []
  const onPostCursor = (r: import("@playwright/test").Request) => {
    const u = new URL(r.url())
    if (u.pathname === "/api/guardian/data/audit") postCursorReqs.push(u)
  }
  page.on("request", onPostCursor)
  const postRefreshResp = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/guardian/data/audit" && !new URL(r.url()).searchParams.has("cursor"),
  )
  await page.getByRole("button", { name: "Refresh data activity" }).click()
  await settleResponse(page, postRefreshResp)
  await expect(auditList.getByText("page-1-obj.bin")).toBeVisible()
  await expect(auditList.getByText("page-2-obj.bin")).toHaveCount(0)
  expect(postCursorReqs).toHaveLength(1)
  expect(postCursorReqs[0]!.searchParams.has("cursor")).toBe(false)
  page.off("request", onPostCursor)

  // ActiveFreezesPanel resets page when realm scope changes in-page (both realms have >= 12 items).
  await page.route("**/api/guardian/realms/*/data/freezes", (route) => {
    const isOffice = route.request().url().includes("/office/")
    const items = Array.from({ length: 12 }, (_, i) => ({
      id: `frz-${isOffice ? "office" : "field"}-${i}`,
      realmId: isOffice ? "office" : "field",
      bucket: `b-${i}`,
      suspect: null,
      decoyBucket: null,
      reason: `Hold ${isOffice ? "office" : "field"} ${i}`,
      notAfter: null,
      createdAt: "2026-09-23T00:00:00.000Z",
    }))
    return route.fulfill({ json: items })
  })
  await page.goto("/data?realm=office")
  const freezesCard = page.locator("[data-slot=card]").filter({ hasText: "Active holds and freezes" })
  const freezesList = isMobile(page) ? freezesCard.getByRole("list", { name: "Active holds and freezes" }) : freezesCard.locator("table")
  await expect(freezesList.getByText("Hold office 0")).toBeVisible()
  await freezesCard.getByRole("button", { name: "Next page" }).click()
  await expect(freezesList.getByText("Hold office 10")).toBeVisible()
  await chooseRealm(page, "field")
  await expect(freezesList.getByText("Hold field 0")).toBeVisible()
  await expect(freezesList.getByText("Hold field 10")).toHaveCount(0)
})

test("bucket description InlineEdit failure announces error with role=alert", async ({ page }) => {
  expectRefusal(page, 400)
  await page.route(/\/api\/guardian\/realms\/office\/data\/buckets\/[^/]+$/, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue()
      return
    }
    await route.fulfill({ status: 400, json: { statusCode: 400, message: "Bucket update refused" } })
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("button", { name: "Edit description" }).click()
  const form = sheet.getByRole("form", { name: "Edit description" })
  await form.getByLabel("Description").fill("Updated bucket description")
  await form.getByRole("button", { name: "Save" }).click()
  await expect(sheet.getByRole("alert")).toContainText("Bucket update refused")
})

test("S3 Explorer renders exact live API wire contract including null etag and lastModified", async ({ page }) => {
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-live-01",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1livebridge0000000000000000000000000000000",
        targetAddr: "[fd32:6285:a778::5]:9000",
        accessKeyId: "VNLIVEKEY9876543210",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/sess-live-01/buckets", (route) =>
    route.fulfill({
      json: [{ name: "classified-intel", creationDate: null, registered: true, bucketId: "b-1" }],
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/sess-live-01/buckets/classified-intel/objects*", (route) =>
    route.fulfill({
      json: {
        name: "classified-intel",
        prefix: "",
        delimiter: "/",
        keyCount: 1,
        maxKeys: 1000,
        isTruncated: false,
        nextContinuationToken: null,
        contents: [
          {
            key: "live-item.bin",
            lastModified: null,
            etag: null,
            size: 2048,
            storageClass: null,
          },
        ],
        commonPrefixes: ["subdir/"],
      },
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/sess-live-01/buckets/classified-intel/object/head*", (route) =>
    route.fulfill({
      json: {
        bucket: "classified-intel",
        key: "live-item.bin",
        contentType: "application/octet-stream",
        contentLength: 2048,
        etag: null,
        lastModified: null,
        userMeta: {},
      },
    }),
  )

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  // Uses session.accessKeyId and session.anchorId (not node.dataS3AccessKeyId or ephemeralAnchorId).
  await expect(page.getByText(/VNLIVEKEY9/)).toBeVisible()
  if (!isMobile(page)) {
    await expect(page.getByText(/Bridge anchor1live/)).toBeVisible()
  }
  const objectList = isMobile(page) ? page.getByRole("list", { name: "S3 objects" }) : page.locator("table")
  await expect(objectList.getByText("subdir/")).toBeVisible()
  await expect(objectList.getByText("live-item.bin")).toBeVisible()
  await expect(objectList.getByText("2.0 KB")).toBeVisible()
  await expect(objectList).not.toContainText("1 Jan 1970")
  await expect(objectList).not.toContainText("1970")
  await objectList.getByRole("button", { name: /^Open .*live-item\.bin/ }).click()
  const objSheet = page.locator("[data-slot=sheet-content]")
  await expect(objSheet).toContainText("2.0 KB")
  await expect(objSheet).not.toContainText("1970")
})

test("S3 Explorer invalidates cached HEAD metadata after overwriting an object", async ({ page }) => {
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  const objectList = isMobile(page) ? page.getByRole("list", { name: "S3 objects" }) : page.locator("table")
  const waitForToastsGone = async () => {
    await expect(page.locator("[data-slot=toast]")).toHaveCount(0, { timeout: 10_000 })
  }

  // Upload v1 (200 bytes) and open its HEAD sheet to populate the cache.
  await expect(page.getByRole("button", { name: "Upload object" })).toBeEnabled()
  const put1 = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("overwrite.txt"))
  await uploadS3File(page, {
    name: "overwrite.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(200, "a"),
  })
  expect((await put1).status()).toBe(200)
  await expect(objectList.getByText("overwrite.txt")).toBeVisible()
  if (isMobile(page)) {
    await expect(toast(page, "Uploaded overwrite.txt")).toBeVisible()
    await waitForToastsGone()
  }
  const openBtn1 = objectList.getByRole("button", { name: /^Open .*overwrite\.txt/ })
  await openBtn1.scrollIntoViewIfNeeded()
  await openBtn1.click()
  const objSheet = page.locator("[data-slot=sheet-content]")
  await expect(objSheet).toContainText("200 B")
  await page.keyboard.press("Escape")
  await expect(objSheet).toBeHidden()

  // Overwrite with v2 (4096 bytes) and re-open HEAD sheet — must show 4.0 KB, not stale 200 B.
  const put2 = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("overwrite.txt"))
  await uploadS3File(page, {
    name: "overwrite.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(4096, "b"),
  })
  expect((await put2).status()).toBe(200)
  await expect(objectList.getByText("4.0 KB")).toBeVisible()
  if (isMobile(page)) {
    await expect(toast(page, "Uploaded overwrite.txt")).toBeVisible()
    await waitForToastsGone()
  }
  const openBtn2 = objectList.getByRole("button", { name: /^Open .*overwrite\.txt/ })
  await openBtn2.scrollIntoViewIfNeeded()
  await openBtn2.click()
  await expect(objSheet).toContainText("4.0 KB")
})

test("S3 Explorer enforces auditor RBAC, closes sessions on route/realm switch, surfaces auto-connect error, and guards node-switch race", async ({ page }) => {
  // 1. Auditor on /data/explorer sees zero connect/write controls (after nodes load).
  await asRole(page, "auditor")
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByLabel("Node", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect with S3 key" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Reconnect saved key" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Manage key" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Upload object" })).toHaveCount(0)

  // Switch back to admin for session lifecycle & race checks.
  await asRole(page, "admin")

  // 2. Route switch sends DELETE for active S3 session.
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  const deleteOnRoute = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/realms/office/data/s3/sessions/"),
  )
  await unmountExplorerToBuckets(page)
  await deleteOnRoute

  // 3. Realm switch sends DELETE for prior realm's session.
  await goDataPage(page, "S3 browser", "/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  const deleteOnRealm = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/realms/office/data/s3/sessions/"),
  )
  await chooseRealm(page, "field")
  await deleteOnRealm

  // 4. Failed auto-connect surfaces a visible role=alert.
  expectRefusal(page, 502)
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    return route.fulfill({ status: 502, json: { statusCode: 502, message: "Bridge dial failed" } })
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByRole("alert").filter({ hasText: "Bridge dial failed" })).toBeVisible()
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions")

  // 5. Delayed node-A connect resolving after switching to node-B is closed instead of installed under node-B.
  await page.route("**/api/guardian/realms/office/data/s3/sessions/sess-stale-node-a", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    return route.fulfill({ json: { sessionId: "sess-stale-node-a", closed: true } })
  })
  const gate: { release: (() => void) | null } = { release: null }
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    await new Promise<void>((resolve) => {
      gate.release = resolve
    })
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-stale-node-a",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1stalenodea0000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNSTALEKEY0001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  const postNodeA = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().includes("/realms/office/data/s3/sessions"),
  )
  const closedStale = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-stale-node-a"),
  )
  await page.goto("/data/explorer?realm=office")
  await postNodeA
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02" })
  gate.release?.()
  await closedStale
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)
})

test("DataOverview hides Set endpoint for auditor, loads field buckets for rugged-01 in ConnectS3Sheet, and ManifestDialog emits --data-max-size", async ({ page }) => {
  // 1. Set endpoint is absent for auditor when setup guide shows.
  await asRole(page, "auditor")
  await page.route("**/api/guardian/data/cluster*", (route) =>
    route.fulfill({
      json: {
        dataNodes: 1,
        zones: [{ zone: "unassigned", count: 1 }],
        nodes: [
          {
            id: "n-unconf-1",
            realmId: "office",
            name: "storage-new-1",
            anchorId: "anchor1unconfiguredstorage0000000000000000000000",
            role: "member",
            dataNode: true,
            dataZone: null,
            dataS3Endpoint: null,
            dataMaxSize: null,
            address: "10.20.0.99",
            overlayIpv6: "fd32:6285:a778::99",
            hasSavedS3Credentials: false,
            dataS3AccessKeyId: null,
            status: "active",
          },
        ],
        buckets: 0,
        wormBuckets: 0,
        activeFreezes: 0,
        events24h: { ops: 0, refused: 0, canaryHits: 0, bitrot: 0, repairs: 0 },
        prometheus: "none",
        metrics: {
          opsTotal: null,
          readBytesTotal: null,
          writtenBytesTotal: null,
          refusedTotal: null,
          repairsTotal: null,
          bitrotTotal: null,
          canaryHitsTotal: null,
          buckets: null,
          objects: null,
          shards: null,
          storedBytes: null,
          maxBytes: null,
          availableBytes: null,
          diskFreeBytes: null,
          diskTotalBytes: null,
          activeStreams: null,
        },
      },
    }),
  )
  await page.goto("/data")
  const guide = page.locator("[data-slot=card]").filter({ hasText: "Storage setup guide" })
  await expect(guide).toBeVisible()
  await expect(guide.getByRole("button", { name: "Set endpoint" })).toHaveCount(0)
  await page.unroute("**/api/guardian/data/cluster*")

  // 2. ConnectS3Sheet on /data for rugged-01 (field) populates field-logs.
  await asRole(page, "admin")
  await page.goto("/data")
  await page.getByRole("button", { name: "External S3 client" }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByLabel("Storage node").selectOption("n-rugged-01")
  await expect(sheet.getByLabel("Target bucket (optional)").locator("option", { hasText: "field-logs" })).toHaveCount(1)
  await page.keyboard.press("Escape")

  // 3. ManifestDialog displays --data-max-size for ws-ops-01 (500GiB).
  await page.goto("/network/nodes?realm=office")
  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  await page.locator("[data-slot=sheet-content]").getByRole("button", { name: /Manifest|Download manifest|Reissue manifest/ }).click()
  await expect(dialog(page, /Manifest for ws-ops-01/)).toContainText("--data-max-size 500GiB")
})

test("wizards recover from partial register failure, preserve custom ACL rate limits, and normalize DataFreezeWizard state", async ({ page }) => {
  // 1. RegisterBucketWizard skips duplicate POST /buckets on retry after POST /acls failure.
  expectRefusal(page, 500)
  let bucketPosts = 0
  let aclPosts = 0
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() === "POST") bucketPosts++
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() === "POST") {
      aclPosts++
      if (aclPosts === 1) {
        await route.fulfill({ status: 500, json: { statusCode: 500, message: "ACL transient error" } })
        return
      }
    }
    await route.continue()
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("retry-bucket")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(reg.getByRole("alert")).toContainText("ACL transient error")
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(dialog(page, "retry-bucket registered")).toBeVisible()
  expect(bucketPosts).toBe(1)
  await dialog(page, "retry-bucket registered").getByRole("button", { name: "Done" }).click()
  await page.unroute("**/api/guardian/realms/office/data/buckets")
  await page.unroute("**/api/guardian/realms/office/data/acls")

  // 2. DataPolicyWizard preserves custom (opsPerSec, maxConcurrentStreams) pair.
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue()
      return
    }
    const resp = await route.fetch()
    const list = (await resp.json()) as Array<{ bucket: string; spec: Record<string, unknown> }>
    const patched = list.map((a) =>
      a.bucket === "classified-intel"
        ? { ...a, spec: { ...a.spec, opsPerSec: 250, maxConcurrentStreams: 40 } }
        : a,
    )
    await route.fulfill({ json: patched })
  })
  let savedAclSpec: { opsPerSec?: number; maxConcurrentStreams?: number } | null = null
  await page.route("**/api/guardian/realms/office/data/acls/*", async (route) => {
    if (route.request().method() === "PUT") {
      savedAclSpec = (route.request().postDataJSON() as { spec?: { opsPerSec?: number; maxConcurrentStreams?: number } }).spec ?? null
    }
    await route.continue()
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await expect(sheet.locator(".font-mono.font-medium")).toHaveText([
    "deny-delete-all",
    "allow-ops-taint-write",
    "allow-office-read",
  ])
  await sheet.getByRole("button", { name: "Edit policy" }).click()
  const pol = dialog(page, /Access policy for classified-intel/)
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByRole("button", { name: "Next" }).click()
  await expect(pol.getByLabel("Rate & stream limits")).toHaveValue("custom")
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByRole("button", { name: "Save policy" }).click()
  await expect(pol).toBeHidden()
  expect(savedAclSpec).toMatchObject({ opsPerSec: 250, maxConcurrentStreams: 40 })
  await page.unroute("**/api/guardian/realms/office/data/acls")
  await page.unroute("**/api/guardian/realms/office/data/acls/*")

  // 3. DataFreezeWizard normalizes bucket on suspect -> worm and displays decoyBucket in review.
  await page.goto("/data/policies?realm=office")
  await page.getByRole("button", { name: "Apply hold or freeze" }).click()
  const frz = dialog(page, "Apply hold or freeze")
  // Default is suspect with the first bucket preselected. Pick classified-intel + decoy-trap, verify review shows decoyBucket.
  await frz.getByRole("button", { name: "Next" }).click()
  await frz.getByLabel("Target bucket").selectOption("classified-intel")
  await frz.getByLabel("Decoy redirect bucket").selectOption("decoy-trap")
  await frz.getByLabel("Reason").fill("INC-decoy-check")
  await frz.getByRole("button", { name: "Next" }).click()
  await expect(frz).toContainText("decoy-trap")
  // Submit once to verify decoyBucket is sent in POST /freezes body.
  let freezeBody: Record<string, unknown> | null = null
  await page.route("**/api/guardian/realms/office/data/freezes", async (route) => {
    if (route.request().method() === "POST") {
      freezeBody = route.request().postDataJSON() as Record<string, unknown>
      await route.fulfill({
        status: 201,
        json: {
          id: "frz-decoy-check",
          realmId: "office",
          bucket: "classified-intel",
          suspect: "anchor1",
          decoyBucket: "decoy-trap",
          reason: "INC-decoy-check",
          notAfter: "2026-12-30T00:00:00.000Z",
          createdBy: "admin",
          createdAt: "2026-12-29T00:00:00.000Z",
        },
      })
      return
    }
    await route.continue()
  })
  await frz.getByRole("button", { name: "Freeze caller" }).click()
  await expect(frz).toBeHidden()
  expect(freezeBody).toMatchObject({ bucket: "classified-intel", decoyBucket: "decoy-trap" })
  await page.unroute("**/api/guardian/realms/office/data/freezes")

  // Re-open, select "All buckets", switch to whole-bucket WORM hold — must normalize to first bucket.
  await page.getByRole("button", { name: "Apply hold or freeze" }).click()
  const frz2 = dialog(page, "Apply hold or freeze")
  await frz2.getByRole("button", { name: "Next" }).click()
  await frz2.getByLabel("Target bucket").selectOption("")
  await frz2.getByLabel("Reason").fill("INC-worm-norm")
  await frz2.getByRole("button", { name: "Back", exact: true }).click()
  await frz2.getByRole("radio", { name: /Whole-bucket WORM hold/ }).click()
  await frz2.getByRole("button", { name: "Next" }).click()
  await expect(frz2.getByLabel("Target bucket")).not.toHaveValue("")
  await frz2.getByRole("button", { name: "Next" }).click()
  await expect(frz2.getByRole("alert")).toHaveCount(0)
})

test("Export CSV shows visible outline border and Policies & holds fits 390px mobile without overflow", async ({ page }) => {
  await page.goto("/data/audit")
  const exportLink = page.getByRole("link", { name: "Export CSV" })
  await expect(exportLink).toBeVisible()
  const borderTopColor = await exportLink.evaluate((el) => getComputedStyle(el).borderTopColor)
  expect(borderTopColor).not.toBe("rgba(0, 0, 0, 0)")

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/data/policies?realm=office")
  const overridesList = page.getByRole("list", { name: "Bucket policy overrides" })
  await expect(overridesList).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})

test("RegisterBucketWizard skips duplicate POST /acls on retry after POST /freezes failure", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)
  let bucketPosts = 0
  let aclPosts = 0
  let aclPuts = 0
  const aclPutBodies: Array<{ spec?: { rules?: Array<{ id?: string; ops?: string[] }> } }> = []
  let freezePosts = 0
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() === "POST") bucketPosts++
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() === "POST") aclPosts++
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/acls/*", async (route) => {
    if (route.request().method() === "PUT") {
      aclPuts++
      aclPutBodies.push(route.request().postDataJSON() as (typeof aclPutBodies)[number])
    }
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/freezes", async (route) => {
    if (route.request().method() === "POST") {
      freezePosts++
      if (freezePosts === 1) {
        await route.fulfill({ status: 500, json: { statusCode: 500, message: "Freeze transient error" } })
        return
      }
    }
    await route.continue()
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("retry-acl-bucket")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("checkbox", { name: /Apply whole-bucket WORM hold/ }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(reg.getByRole("alert")).toContainText("Freeze transient error")

  // Going Back after bucket committed locks rb-name; switching ACL preset triggers PUT /acls/:id instead of duplicate POST /acls.
  await reg.getByRole("button", { name: "Back", exact: true }).click()
  await reg.getByRole("button", { name: "Back", exact: true }).click()
  await reg.getByRole("button", { name: "Back", exact: true }).click()
  await expect(reg.getByLabel("Bucket name")).toBeDisabled()
  await expect(reg).toContainText("Bucket metadata registered; retrying remaining steps.")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("radio", { name: /Read-only archive/ }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(dialog(page, "retry-acl-bucket registered")).toBeVisible()
  expect(bucketPosts).toBe(1)
  expect(aclPosts).toBe(1)
  expect(aclPuts).toBe(1)
  expect(aclPutBodies[0]?.spec?.rules?.some((r) => r.id === "realm-read" && r.ops?.includes("get") && r.ops?.includes("list") && !r.ops?.includes("put"))).toBe(true)
  expect(freezePosts).toBe(2)
})

test("RegisterBucketWizard creates physical bucket before ACL/freeze", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)
  let aclPosts = 0
  let freezePosts = 0
  let physicalAttempts = 0

  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() === "POST") aclPosts += 1
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/freezes", async (route) => {
    if (route.request().method() === "POST") freezePosts += 1
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    return route.fulfill({
      status: 201,
      json: {
        sessionId: `sess-rb-phys-${++physicalAttempts}`,
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1rbphys00000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNRBPHYS00001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    if (physicalAttempts < 2) {
      return route.fulfill({ status: 502, json: { statusCode: 502, message: "Physical bucket unavailable" } })
    }
    return route.fulfill({ status: 201, json: { name: "reconcile-bucket", created: true } })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  const clusterLoaded = page.waitForResponse(
    (r) => r.url().includes("/api/guardian/data/cluster") && r.status() === 200,
  )
  await page.goto("/data/buckets?realm=office")
  await clusterLoaded
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await expect(reg.getByRole("checkbox", { name: /Create physical bucket on ws-ops-01 now/ })).toBeChecked()
  await reg.getByLabel("Bucket name").fill("reconcile-bucket")
  await reg.getByLabel("Description").fill("Initial description")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("checkbox", { name: /Apply whole-bucket WORM hold/ }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  // Physical creation runs FIRST: failure leaves 0 ACLs and 0 freezes published.
  await expect(reg.getByRole("alert")).toContainText("Physical bucket unavailable")
  expect(physicalAttempts).toBe(1)
  expect(aclPosts).toBe(0)
  expect(freezePosts).toBe(0)

  // Retry 1: physical succeeds (attempt 2), ACL succeeds, freeze succeeds!
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(dialog(page, "reconcile-bucket registered")).toBeVisible()
  expect(physicalAttempts).toBe(2)
  expect(aclPosts).toBe(1)
  expect(freezePosts).toBe(1)
})

test("RegisterBucketWizard reconciles updateBucket, deleteAcl, and createFreeze on retry after freeze failure", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)
  let aclPosts = 0
  let aclDeletes = 0
  let freezePosts = 0
  let bucketUpdates = 0
  let failFreezeOnce = true
  let failAclDeleteOnce = true

  await page.route("**/api/guardian/realms/office/data/buckets/*", async (route) => {
    if (route.request().method() === "PUT") bucketUpdates += 1
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() === "POST") aclPosts += 1
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/acls/*", async (route) => {
    if (route.request().method() === "DELETE") {
      aclDeletes += 1
      if (failAclDeleteOnce) {
        failAclDeleteOnce = false
        return route.fulfill({ status: 502, json: { statusCode: 502, message: "ACL delete failed" } })
      }
    }
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/freezes", async (route) => {
    if (route.request().method() === "POST") {
      freezePosts += 1
      if (failFreezeOnce) {
        failFreezeOnce = false
        return route.fulfill({ status: 502, json: { statusCode: 502, message: "Hold failed" } })
      }
    }
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 201,
          json: {
            sessionId: "sess-rb-2",
            realmId: "office",
            nodeId: "n-ws-ops-01",
            anchorId: "anchor1rb200000000000000000000000000000000000000000",
            targetAddr: "[fd32::1]:9000",
            accessKeyId: "VNRB20001",
            expiresAt: "2026-12-30T00:00:00.000Z",
            saved: true,
          },
        })
      : route.continue(),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ json: { sessionId: "sess-rb-2", closed: true } })
      : route.continue(),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 201, json: { name: "reconcile-freeze-bkt", created: true } })
      : route.continue(),
  )

  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("reconcile-freeze-bkt")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("checkbox", { name: /Apply whole-bucket WORM hold/ }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(reg.getByRole("alert")).toContainText("Hold failed")
  expect(aclPosts).toBe(1)
  expect(freezePosts).toBe(1)

  // Retry 1: edit desc, change preset to inherit (DELETE /acls fails once).
  await reg.getByRole("button", { name: "Back", exact: true }).click()
  await reg.getByRole("button", { name: "Back", exact: true }).click()
  await reg.getByRole("button", { name: "Back", exact: true }).click()
  await reg.getByLabel("Description").fill("Edited desc")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("radio", { name: /Inherit realm default|Configure policy later/ }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(reg.getByRole("alert")).toContainText("ACL delete failed")
  expect(bucketUpdates).toBe(1)
  expect(aclDeletes).toBe(1)

  // Retry 2: succeed cleanly with deleteAcl + createFreeze.
  await reg.getByRole("button", { name: "Register and publish" }).click()
  await expect(dialog(page, "reconcile-freeze-bkt registered")).toBeVisible()
  expect(aclPosts).toBe(1)
  expect(aclDeletes).toBe(2)
  expect(freezePosts).toBe(2)
})

test("RegisterBucketWizard warns on read-only preset without colliding with validation role=alert", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("ro-warn-bucket")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("radio", { name: /Read-only archive/ }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await expect(reg).toContainText("No realm-wide admin grant")
  // Advisory Callout must not expose role="alert", so a validation error on the same step produces exactly one alert.
  await expect(reg.getByRole("alert")).toHaveCount(0)
  await reg.getByPlaceholder("reports/").fill("/bad")
  await reg.getByRole("button", { name: "Next" }).click()
  await expect(reg.getByRole("alert")).toHaveCount(1)
})

test("S3ExplorerPanel closes session if unmounted mid-open", async ({ page }) => {
  await asRole(page, "admin")
  const gate: { release: (() => void) | null } = { release: null }
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    await new Promise<void>((resolve) => {
      gate.release = resolve
    })
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-unmount-mid-open",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1unmount000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNUNMOUNTKEY01",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  const postReq = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/realms/office/data/s3/sessions"))
  const delReq = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-unmount-mid-open"), { timeout: 5_000 })
  await page.goto("/data/explorer?realm=office")
  await postReq
  await unmountExplorerToBuckets(page)
  gate.release?.()
  await delReq
})

test("S3ExplorerPanel Manage key closes previous session and aborts in-flight upload before overwriting", async ({ page }) => {
  await asRole(page, "admin")
  let postCount = 0
  let abortedPut = false
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    postCount += 1
    const sid = postCount === 1 ? "sess-first-01" : "sess-second-02"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: sid,
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1managekey0000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: postCount === 1 ? "VNFIRSTKEY0001" : "VNSECONDKEY002",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({
      json: [{ name: "manage-bkt", creationDate: "2026-12-01T00:00:00.000Z", registered: true, bucketId: "b-mg" }],
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) =>
    route.fulfill({ json: { commonPrefixes: [], contents: [], isTruncated: false } }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object?*", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    await new Promise((r) => setTimeout(r, 10_000))
    return route.fulfill({ json: { bucket: "manage-bkt", key: "slow.txt", etag: '"e"' } }).catch(() => undefined)
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })
  page.on("requestfailed", (req) => {
    if (req.method() === "PUT" && req.url().includes("/object?key=slow.txt")) abortedPut = true
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("manage-bkt")
  const putStarted = page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/object?key=slow.txt"))
  await uploadS3File(page, {
    name: "slow.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("replace-me"),
  })
  await putStarted
  const closedFirst = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-first-01"), { timeout: 5_000 })
  await page.getByRole("button", { name: "Manage key" }).click()
  const dlg = dialog(page, /Connect .* S3/)
  await dlg.getByLabel("Access key ID").fill("VNSECONDKEY002")
  await dlg.getByLabel("Secret access key").fill("second-secret-key-0123456789")
  await dlg.getByRole("button", { name: /Connect/ }).click()
  await closedFirst
  await expect.poll(() => abortedPut).toBe(true)
})

test("DataFreezeWizard normalizes WORM bucket when /buckets finishes loading asynchronously", async ({ page }) => {
  await asRole(page, "admin")
  const releaseBuckets = await holdAnswers(page, "**/api/guardian/realms/*/data/buckets", "GET")
  let freezeBody: Record<string, unknown> | null = null
  await page.route("**/api/guardian/realms/*/data/freezes", async (route) => {
    if (route.request().method() === "POST") {
      freezeBody = route.request().postDataJSON() as Record<string, unknown>
    }
    await route.continue()
  })
  await page.goto("/data")
  await page.getByRole("button", { name: "Apply hold or freeze" }).click()
  const frz = dialog(page, "Apply hold or freeze")
  await frz.getByRole("radio", { name: /Whole-bucket WORM hold/ }).click()
  await frz.getByRole("button", { name: "Next" }).click()
  // While /buckets GET is held, zero bucket options exist.
  await expect(frz.getByLabel("Target bucket").locator("option")).toHaveCount(0)
  releaseBuckets()
  const target = frz.getByLabel("Target bucket")
  await expect(target.locator("option")).not.toHaveCount(0)
  const expectedBucket = await target.inputValue()
  expect(expectedBucket).not.toBe("")
  await frz.getByLabel("Reason").fill("INC-async-worm")
  await frz.getByRole("button", { name: "Next" }).click()
  await expect(frz.getByRole("alert")).toHaveCount(0)
  await expect(frz.getByRole("button", { name: "Apply WORM hold" })).toBeVisible()
  await expect(frz).toContainText("INC-async-worm")
  const confirmInput = frz.getByLabel(`Type ${expectedBucket} to confirm`)
  await expect(confirmInput).toBeVisible()
  await confirmInput.fill(expectedBucket)
  await frz.getByRole("button", { name: "Apply WORM hold" }).click()
  await expect(frz).toBeHidden()
  expect(freezeBody).toMatchObject({ bucket: expectedBucket })
})

test("ConnectNodeS3Dialog closes session on mid-open cancel and DataOverview Manage key closes verification session", async ({ page }) => {
  await asRole(page, "admin")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // 1. Cancel ConnectNodeS3Dialog mid-open -> DELETE fires when 201 resolves.
  let releaseCancelGate!: () => void
  const cancelGate = new Promise<void>((resolve) => {
    releaseCancelGate = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    await cancelGate
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-cancel-mid-open",
        realmId: "office",
        nodeId: "n-ws-ops-02",
        anchorId: "anchor1cancel0000000000000000000000000000000000000",
        targetAddr: "[fd32::2]:9000",
        accessKeyId: "VNCANCELKEY01",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: false,
      },
    })
  })
  await page.goto("/data/explorer?realm=office")
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02" })
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const dlg = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await dlg.getByLabel("Access key ID").fill("VNCANCELKEY01")
  await dlg.getByLabel("Secret access key").fill("cancel-secret-0123456789")
  const postStarted = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().includes("/realms/office/data/s3/sessions"),
  )
  const delCancelled = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-cancel-mid-open"),
    { timeout: 5_000 },
  )
  await dlg.getByRole("button", { name: "Connect for session" }).click()
  await postStarted
  await dlg.getByRole("button", { name: "Cancel" }).click()
  await expect(dlg).toBeHidden()
  releaseCancelGate()
  await delCancelled
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions")

  // 2. DataOverview Manage S3 key closes its verification session immediately onConnected.
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-overview-verify",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1verify0000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNVERIFYKEY01",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.goto("/data")
  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Manage S3 key" }).click()
  const ovDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await ovDlg.getByLabel("Access key ID").fill("VNVERIFYKEY01")
  await ovDlg.getByLabel("Secret access key").fill("verify-secret-0123456789")
  const delVerify = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-overview-verify"),
    { timeout: 5_000 },
  )
  await ovDlg.getByRole("button", { name: /Connect/ }).click()
  await expect(ovDlg).toBeHidden()
  await delVerify
})

test("S3ExplorerPanel closes displaced session on node removal refetch and closes active session on key clear", async ({ page }) => {
  await asRole(page, "admin")
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = true
  let postCount = 0
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    postCount += 1
    const body = route.request().postDataJSON() as { nodeId: string }
    const isA = body.nodeId === "n-ws-ops-01"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: isA ? `sess-node-a-${postCount}` : `sess-node-b-${postCount}`,
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: isA ? "anchor1nodea00000000000000000000000000000000000000" : "anchor1nodeb00000000000000000000000000000000000000",
        targetAddr: isA ? "[fd32::1]:9000" : "[fd32::2]:9000",
        accessKeyId: isA ? "VNNODEAKEY001" : "VNWS02KEY0002",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByText(/VNNODEAKEY/)).toBeVisible()

  // Trigger a cluster refetch (via save: true invalidation) removing node A while node B has a saved key.
  cluster.removeNodeA = true
  const delDisplacedA = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-node-a-2"),
    { timeout: 5_000 },
  )
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlg.getByLabel("Access key ID").fill("VNNODEAKEY001")
  await saveDlg.getByLabel("Secret access key").fill("node-a-secret-0123456789")
  await saveDlg.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlg.getByRole("button", { name: "Connect and save" }).click()
  await delDisplacedA
  await expect(page.getByText(/VNWS02KEY0/)).toBeVisible()

  // Clear saved key on node B -> active session S_B is closed immediately.
  const delNodeB = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-node-b-"),
    { timeout: 5_000 },
  )
  await page.getByRole("button", { name: "Manage key" }).click()
  const dlg = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await dlg.getByRole("button", { name: "Clear saved key" }).click()
  await dlg.getByRole("button", { name: "Clear saved key" }).click()
  await delNodeB
  await expect(dlg).toBeHidden()
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)
})

test("S3ExplorerPanel handleDisconnect sends a single DELETE on unmount and preserves newer S2 reconnect", async ({ page }) => {
  await asRole(page, "admin")
  const deletedIds: string[] = []
  let releaseDel1!: () => void
  const del1Gate = new Promise<void>((resolve) => {
    releaseDel1 = resolve
  })
  let postCount = 0

  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    postCount += 1
    const sid = postCount === 1 ? "sess-disc-1" : "sess-disc-2"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: sid,
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1disc00000000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: postCount === 1 ? "VNDISCKEY0001" : "VNDISCKEY0002",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    deletedIds.push(sid)
    if (sid === "sess-disc-1") await del1Gate
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // (a) Held DELETE on Disconnect + tab switch/unmount sends exactly 1 DELETE.
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  const del1Resp = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/s3/sessions/sess-disc-1"))
  const del1Started = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-disc-1"))
  await page.getByRole("button", { name: "Disconnect" }).click()
  await del1Started
  await unmountExplorerToBuckets(page)
  releaseDel1()
  await settleResponse(page, del1Resp)
  expect(deletedIds.filter((id) => id === "sess-disc-1")).toHaveLength(1)

  // (b) Held DELETE S1 + reconnect S2 -> Disconnect stays enabled for S2, S2 stays Connected after DELETE S1 settles, and clicking Disconnect sends DELETE S2.
  deletedIds.length = 0
  postCount = 0
  let releaseDelS1!: () => void
  const delS1Gate = new Promise<void>((resolve) => {
    releaseDelS1 = resolve
  })
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions/*")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    deletedIds.push(sid)
    if (sid === "sess-disc-1") await delS1Gate
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  const delS1Resp = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/s3/sessions/sess-disc-1"))
  const delS1Req = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-disc-1"))
  await page.getByRole("button", { name: "Disconnect" }).click()
  await delS1Req
  await page.getByRole("button", { name: /^(Manage key|Connect with S3 key)$/ }).first().click()
  const reconnectDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await reconnectDlg.getByLabel("Access key ID").fill("VNDISCKEY0002")
  await reconnectDlg.getByLabel("Secret access key").fill("disc-secret-key-0123456789")
  await reconnectDlg.getByRole("button", { name: /Connect/ }).click()
  await expect(reconnectDlg).toBeHidden()
  await expect(page.getByText(/Y0002/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Disconnect" })).toBeEnabled()

  releaseDelS1()
  await settleResponse(page, delS1Resp)
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByText(/Y0002/)).toBeVisible()

  const delS2Req = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-disc-2"), { timeout: 5_000 })
  await page.getByRole("button", { name: "Disconnect" }).click()
  await delS2Req
})

test("S3ExplorerPanel cross-node retargeting resets selection and closes open object dialogs", async ({ page }) => {
  await asRole(page, "admin")
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = true
  let postCount = 0
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    postCount += 1
    const body = route.request().postDataJSON() as { nodeId: string }
    const isA = body.nodeId === "n-ws-ops-01"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: isA ? `sess-retarget-a-${postCount}` : `sess-retarget-b-${postCount}`,
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: isA ? "anchor1nodea00000000000000000000000000000000000000" : "anchor1nodeb00000000000000000000000000000000000000",
        targetAddr: isA ? "[fd32::1]:9000" : "[fd32::2]:9000",
        accessKeyId: isA ? "VNNODEAKEY001" : "VNWS02KEY0002",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) => {
    const isB = route.request().url().includes("sess-retarget-b-")
    return route.fulfill({
      json: isB
        ? [{ name: "bucket-b", creationDate: "2026-12-01T00:00:00.000Z", registered: false, bucketId: null }]
        : [
            { name: "bucket-a-1", creationDate: "2026-12-01T00:00:00.000Z", registered: false, bucketId: null },
            { name: "bucket-a-2", creationDate: "2026-12-01T00:00:00.000Z", registered: false, bucketId: null },
          ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) => {
    const url = new URL(route.request().url())
    const isB = url.pathname.includes("sess-retarget-b-")
    const prefix = url.searchParams.get("prefix") ?? ""
    if (isB) {
      return route.fulfill({ json: { commonPrefixes: [], contents: [], isTruncated: false } })
    }
    if (prefix === "sub/") {
      return route.fulfill({
        json: {
          commonPrefixes: [],
          contents: [{ key: "sub/doc-a.txt", size: 42, etag: '"e1"', lastModified: "2026-12-01T00:00:00.000Z" }],
          isTruncated: false,
        },
      })
    }
    return route.fulfill({ json: { commonPrefixes: ["sub/"], contents: [], isTruncated: false } })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object/head*", (route) =>
    route.fulfill({
      json: {
        bucket: "bucket-a-2",
        key: "sub/doc-a.txt",
        contentType: "text/plain",
        contentLength: 42,
        etag: '"e1"',
        lastModified: "2026-12-01T00:00:00.000Z",
        userMeta: {},
      },
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  // Trigger a held cluster refetch via save: true while we select bucket-a-2, navigate into sub/, and open S3ObjectSheet.
  cluster.removeNodeA = true
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlg.getByLabel("Access key ID").fill("VNNODEAKEY001")
  await saveDlg.getByLabel("Secret access key").fill("node-a-secret-0123456789")
  await saveDlg.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlg.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlg).toBeHidden()

  await page.getByLabel("Select physical S3 bucket").selectOption("bucket-a-2")
  await page.getByRole("button", { name: "sub/" }).click()
  await expect(page.getByRole("navigation", { name: "Object prefix path" })).toContainText("sub")
  if (isMobile(page)) {
    const closeToast = page.getByRole("button", { name: "Close toast" })
    if (await closeToast.count()) await closeToast.first().click()
    await expect(page.locator("[data-slot=toast]")).toHaveCount(0)
  }
  await page.getByRole("button", { name: /doc-a\.txt/ }).first().click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toBeVisible()

  const delA = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-retarget-a-2"), { timeout: 5_000 })
  cluster.releaseCluster()
  await delA
  await expect(page.getByText(/VNWS02KEY0/)).toBeVisible()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole("navigation", { name: "Object prefix path" })).not.toContainText("sub")
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("bucket-b")
})

test("S3ExplorerPanel closes displaced session when replacement lacks saved key or auto-connect returns 502", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = false
  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId: string }
    if (body.nodeId === "n-ws-ops-02") {
      return route.fulfill({ status: 502, json: { statusCode: 502, message: "Node B bridge offline" } })
    }
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-disp-a",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1dispa00000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNDISPAKEY001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // Case 1: replacement node B lacks saved key -> displaced session closes and Connected disappears.
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  cluster.removeNodeA = true
  cluster.nodeBHasKey = false
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlg.getByLabel("Access key ID").fill("VNDISPAKEY001")
  await saveDlg.getByLabel("Secret access key").fill("disp-a-secret-0123456789")
  await saveDlg.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlg.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlg).toBeHidden()
  const delDisp1 = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-disp-a"), { timeout: 5_000 })
  cluster.releaseCluster()
  await delDisp1
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)

  // Case 2: replacement node B has saved key, auto-connect returns 502 -> alert shown, Connected count 0.
  cluster.removeNodeA = false
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  cluster.removeNodeA = true
  cluster.nodeBHasKey = true
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlg2 = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlg2.getByLabel("Access key ID").fill("VNDISPAKEY001")
  await saveDlg2.getByLabel("Secret access key").fill("disp-a-secret-0123456789")
  await saveDlg2.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlg2.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlg2).toBeHidden()
  const delDisp2 = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-disp-a"), { timeout: 5_000 })
  cluster.releaseCluster()
  await delDisp2
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Node B bridge offline")
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)
})

test("S3ExplorerPanel ignores stale node-A rejection on node B and closes stale open after onCleared", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)

  // (a) Stale node-A rejection never shows role="alert" on replacement node B.
  let releaseRejectA!: () => void
  const rejectAGate = new Promise<void>((resolve) => {
    releaseRejectA = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    await rejectAGate
    return route.fulfill({ status: 502, json: { statusCode: 502, message: "Stale node A error" } })
  })
  const postAResp = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/realms/office/data/s3/sessions"))
  const postA = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/realms/office/data/s3/sessions"))
  await page.goto("/data/explorer?realm=office")
  await postA
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02" })
  releaseRejectA()
  await settleResponse(page, postAResp)
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveCount(0)

  // (b) onCleared while POST /s3/sessions is in flight closes the stale session and never renders Connected.
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions")
  let releaseStaleOpen!: () => void
  const staleOpenGate = new Promise<void>((resolve) => {
    releaseStaleOpen = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    await staleOpenGate
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-stale-after-clear",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1stale00000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNSTALEKEY001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })
  const postStarted = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/realms/office/data/s3/sessions"))
  await page.goto("/data/explorer?realm=office")
  await postStarted
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const clearDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await clearDlg.getByRole("button", { name: "Clear saved key" }).click()
  await clearDlg.getByRole("button", { name: "Clear saved key" }).click()
  await expect(clearDlg).toBeHidden()
  const delStale = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-stale-after-clear"),
    { timeout: 5_000 },
  )
  releaseStaleOpen()
  await delStale
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)
})

test("S3ExplorerPanel closes ConnectNodeS3Dialog and DeleteS3ObjectDialog and clears autoError on cross-node retargeting", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = false
  let postCount = 0
  let failNodeA = false
  const nodeBRequests: string[] = []

  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId: string }
    if (body.nodeId === "n-ws-ops-02") nodeBRequests.push("POST:n-ws-ops-02")
    postCount += 1
    if (failNodeA && body.nodeId === "n-ws-ops-01") {
      return route.fulfill({ status: 502, json: { statusCode: 502, message: "Node A auto-connect offline" } })
    }
    return route.fulfill({
      status: 201,
      json: {
        sessionId: `sess-dlg-${body.nodeId === "n-ws-ops-02" ? "b" : "a"}-${postCount}`,
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: "anchor1dlga000000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNDLGAKEY0001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({
      json: [{ name: "bucket-a", creationDate: "2026-12-01T00:00:00.000Z", registered: false, bucketId: null }],
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) =>
    route.fulfill({
      json: {
        commonPrefixes: [],
        contents: [{ key: "del-a.txt", size: 12, etag: '"e1"', lastModified: "2026-12-01T00:00:00.000Z" }],
        isTruncated: false,
      },
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object/head*", (route) =>
    route.fulfill({
      json: {
        bucket: "bucket-a",
        key: "del-a.txt",
        contentType: "text/plain",
        contentLength: 12,
        etag: '"e1"',
        lastModified: "2026-12-01T00:00:00.000Z",
        userMeta: {},
      },
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    if (sid.includes("-b-")) nodeBRequests.push(`DELETE:${sid}`)
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // (a) ConnectNodeS3Dialog and DeleteS3ObjectDialog both close when refetch removes ws-ops-01.
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  cluster.removeNodeA = true
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlg.getByLabel("Access key ID").fill("VNDLGAKEY0001")
  await saveDlg.getByLabel("Secret access key").fill("dlg-a-secret-0123456789")
  await saveDlg.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlg.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlg).toBeHidden()

  // Re-open ConnectNodeS3Dialog while cluster refetch is held.
  await page.getByRole("button", { name: "Manage key" }).click()
  const reopenedDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await expect(reopenedDlg).toBeVisible()
  const delDlgA = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-dlg-a-2"), { timeout: 5_000 })
  cluster.releaseCluster()
  await delDlgA
  await expect(reopenedDlg).toBeHidden()
  await expect(page.locator("[data-slot=dialog-content]")).toHaveCount(0)
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)
  expect(nodeBRequests).toEqual([])

  // DeleteS3ObjectDialog closes on cross-node retargeting.
  cluster.removeNodeA = false
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  cluster.removeNodeA = true
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlg2 = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlg2.getByLabel("Access key ID").fill("VNDLGAKEY0001")
  await saveDlg2.getByLabel("Secret access key").fill("dlg-a-secret-0123456789")
  await saveDlg2.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlg2.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlg2).toBeHidden()

  if (isMobile(page)) {
    await page.getByRole("button", { name: /^Open .*del-a\.txt/ }).click()
    await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete" }).click()
  } else {
    await page.getByRole("button", { name: "Delete del-a.txt" }).click()
  }
  const delObjDlg = dialog(page, "Delete del-a.txt?")
  await expect(delObjDlg).toBeVisible()
  const delDlgA2 = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-dlg-a-4"), { timeout: 5_000 })
  cluster.releaseCluster()
  await delDlgA2
  await expect(delObjDlg).toBeHidden()
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)

  // (b) autoError from ws-ops-01 clears when Clear saved key triggers refetch retargeting to ws-ops-02 (no saved key).
  cluster.removeNodeA = false
  failNodeA = true
  await page.goto("/data/explorer?realm=office")
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Node A auto-connect offline")
  cluster.removeNodeA = true
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const clearDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await clearDlg.getByRole("button", { name: "Clear saved key" }).click()
  await clearDlg.getByRole("button", { name: "Clear saved key" }).click()
  await expect(clearDlg).toBeHidden()
  await expect(page.getByLabel("Node", { exact: true })).toHaveValue("n-ws-ops-02")
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveCount(0)
})

test("S3ExplorerPanel closes displaced session when retargeting to a saved-key node already in autoTriedNodeRef", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeAHasKey = false
  cluster.nodeBHasKey = true
  let failNodeB = true
  let postCount = 0

  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId: string }
    postCount += 1
    if (body.nodeId === "n-ws-ops-02" && failNodeB) {
      return route.fulfill({ status: 502, json: { statusCode: 502, message: "Node B offline" } })
    }
    return route.fulfill({
      status: 201,
      json: {
        sessionId: body.nodeId === "n-ws-ops-01" ? `sess-tried-a-${postCount}` : `sess-tried-b-${postCount}`,
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: "anchor1tried00000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: body.nodeId === "n-ws-ops-01" ? "VNTRIEDA00001" : "VNTRIEDB00002",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // 1. Node B has saved key and fails auto-connect -> autoTriedNodeRef.current = "n-ws-ops-02".
  await page.goto("/data/explorer?realm=office")
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Node B offline")

  // 2. Clear saved key removes node B via refetch -> explorer falls back to node A without clearing autoTriedNodeRef.
  cluster.removeNodeB = true
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const clearB = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await clearB.getByRole("button", { name: "Clear saved key" }).click()
  await clearB.getByRole("button", { name: "Clear saved key" }).click()
  await expect(clearB).toBeHidden()
  await expect(page.getByLabel("Node", { exact: true })).toHaveValue("n-ws-ops-01")

  // 3. Manually connect node A with save: true while refetch restores node B (saved key, still in autoTriedNodeRef).
  cluster.removeNodeB = false
  cluster.nodeAHasKey = false
  cluster.nodeBHasKey = true
  failNodeB = false
  const delDisplacedA = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-tried-a-2"),
    { timeout: 5_000 },
  )
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const connectA = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await connectA.getByLabel("Access key ID").fill("VNTRIEDA00001")
  await connectA.getByLabel("Secret access key").fill("tried-a-secret-0123456789")
  await connectA.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await connectA.getByRole("button", { name: "Connect and save" }).click()
  await expect(connectA).toBeHidden()
  await delDisplacedA
  await expect(page.getByLabel("Node", { exact: true })).toHaveValue("n-ws-ops-02")
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(0)
  expect(postCount).toBe(2)
})

test("S3ExplorerPanel isolates refetch-driven stale node-A rejection without onCleared", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 502)
  await page.clock.install()
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = false
  let holdNextPost = false
  let releasePost!: () => void
  let postGate = Promise.resolve()

  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId: string }
    if (holdNextPost) {
      holdNextPost = false
      await postGate
      return route.fulfill({ status: 502, json: { statusCode: 502, message: "Stale refetch node A error" } })
    }
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-init-a",
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: "anchor1inita00000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNINITA000001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // Refetch removes node A (without Clear saved key / onCleared) while auto-connect POST for A is held;
  // late 502 from A does not show alert on B.
  holdNextPost = true
  postGate = new Promise<void>((resolve) => {
    releasePost = resolve
  })
  const postResp = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/s3/sessions"))
  const postReq = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/s3/sessions"))
  await page.goto("/data/explorer?realm=office")
  await postReq
  cluster.removeNodeA = true
  await page.clock.fastForward("02:00")
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "GET" && r.url().includes("/api/guardian/data/cluster")),
    page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
  ])
  await expect(page.getByLabel("Node", { exact: true })).toHaveValue("n-ws-ops-02")
  releasePost()
  await settleResponse(page, postResp)
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveCount(0)
})

test("BFF rejects encoded %2F bucket, sessionId, and uploadId segment spoofs on PUT >100KB with 413", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 413)
  await page.goto("/data")
  const statuses = await page.evaluate(async () => {
    const body = JSON.stringify({ pad: "a".repeat(120 * 1024) })
    const paths = [
      "/api/guardian/realms/22222222-2222-4222-8222-222222222222/data/s3/sessions/sess-1/buckets/foo%2Fobject",
      "/api/guardian/realms/22222222-2222-4222-8222-222222222222/data/s3/sessions/sess-1/buckets/foo%2Fbar/object",
      "/api/guardian/realms/22222222-2222-4222-8222-222222222222/data/s3/sessions/s1%2Fx/buckets/b1/object",
      "/api/guardian/realms/22222222-2222-4222-8222-222222222222/data/s3/sessions/sess-1/buckets/b1/uploads/up%2F1/parts/1",
      "/api/guardian/realms/22222222-2222-4222-8222-222222222222/data/s3/sessions/sess-1/buckets/b1/uploads/up-1/parts/abc",
    ]
    const out: number[] = []
    for (const p of paths) {
      const res = await fetch(p, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      })
      out.push(res.status)
    }
    return out
  })
  expect(statuses).toEqual([413, 413, 413, 413, 413])
})

test("BFF fixture backend completes multipart upload (>100KB part) and aborts cleanly", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 404)
  expectRefusal(page, 400)
  await page.goto("/data", { waitUntil: "networkidle" })
  const result = await page.evaluate(async () => {
    const sessRes = await fetch("/api/guardian/realms/office/data/s3/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nodeId: "n-ws-ops-01" }),
    })
    const sess = (await sessRes.json()) as { sessionId: string }
    const base = `/api/guardian/realms/office/data/s3/sessions/${encodeURIComponent(sess.sessionId)}/buckets/ops-backups`

    // Initiate -> 2 parts (>100KB each to prove BFF streams multipart part PUTs) -> Complete -> HEAD
    const initRes = await fetch(`${base}/uploads?key=installers%2Fsetup.msi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "application/x-msdownload" }),
    })
    const initText = await initRes.text()
    const init = (initRes.ok ? JSON.parse(initText) : { uploadId: "" }) as { uploadId: string }
    const chunk1 = new Uint8Array(130 * 1024)
    const chunk2 = new Uint8Array(120 * 1024)
    const p1Res = await fetch(`${base}/uploads/${encodeURIComponent(init.uploadId)}/parts/1?key=installers%2Fsetup.msi`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: chunk1,
    })
    const p1 = (await p1Res.json()) as { partNumber: number; etag: string }
    const p2Res = await fetch(`${base}/uploads/${encodeURIComponent(init.uploadId)}/parts/2?key=installers%2Fsetup.msi`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: chunk2,
    })
    const p2 = (await p2Res.json()) as { partNumber: number; etag: string }
    const compRes = await fetch(`${base}/uploads/${encodeURIComponent(init.uploadId)}/complete?key=installers%2Fsetup.msi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts: [p1, p2] }),
    })
    const headRes = await fetch(`${base}/object/head?key=installers%2Fsetup.msi`)
    const head = (await headRes.json()) as { contentLength: number; contentType: string }

    // >100 KB POST .../complete body (1,600 entries) bypasses MAX_BODY=100_000 (not 413).
    const initBigRes = await fetch(`${base}/uploads?key=installers%2Fbig-complete.msi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "application/x-msdownload" }),
    })
    const initBig = (await initBigRes.json()) as { uploadId: string }
    const manyParts = Array.from({ length: 1_600 }, (_, i) => ({
      partNumber: i + 1,
      etag: '"0123456789abcdef0123456789abcdef"',
    }))
    const bigCompRes = await fetch(`${base}/uploads/${encodeURIComponent(initBig.uploadId)}/complete?key=installers%2Fbig-complete.msi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts: manyParts }),
    })
    await fetch(`${base}/uploads/${encodeURIComponent(initBig.uploadId)}?key=installers%2Fbig-complete.msi`, {
      method: "DELETE",
    })

    // Abort cleans up the uploadId so a subsequent complete returns 404.
    const init2Res = await fetch(`${base}/uploads?key=installers%2Fabort.msi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "application/x-msdownload" }),
    })
    const init2 = (await init2Res.json()) as { uploadId: string }
    const abortRes = await fetch(`${base}/uploads/${encodeURIComponent(init2.uploadId)}?key=installers%2Fabort.msi`, {
      method: "DELETE",
    })
    const afterAbort = await fetch(`${base}/uploads/${encodeURIComponent(init2.uploadId)}/complete?key=installers%2Fabort.msi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts: [p1] }),
    })

    await fetch(`/api/guardian/realms/office/data/s3/sessions/${encodeURIComponent(sess.sessionId)}`, {
      method: "DELETE",
    })

    return {
      sessStatus: sessRes.status,
      initStatus: initRes.status,
      initText,
      p1Status: p1Res.status,
      p2Status: p2Res.status,
      compStatus: compRes.status,
      bigCompStatus: bigCompRes.status,
      head,
      abortStatus: abortRes.status,
      afterAbortStatus: afterAbort.status,
    }
  })

  expect(result.initStatus, `sess=${result.sessStatus} init=${result.initText}`).toBe(201)
  expect(result.p1Status).toBe(200)
  expect(result.p2Status).toBe(200)
  expect(result.compStatus).toBe(200)
  expect(result.bigCompStatus).toBe(400)
  expect(result.head).toMatchObject({
    contentLength: 250 * 1024,
    contentType: "application/x-msdownload",
  })
  expect(result.abortStatus).toBe(200)
  expect(result.afterAbortStatus).toBe(404)
})

test("DataPolicyWizard shows realm ID, presets, admin-lockout warning with one-click fix, and root realm option; Policies card summarizes rules; Activity explains ephemeral nodes", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/policies?realm=office")
  const card = page.locator("[data-slot=card]").filter({ hasText: "Realm default access policy" }).first()
  await expect(card).toContainText("office")
  await expect(card).toContainText("realm")

  // Open Configure on the realm default policy (no existing default ACL in fixture).
  await card.getByRole("button", { name: /Configure|Edit policy/ }).click()
  const pol = dialog(page, /Realm default access policy · office/)
  await expect(pol).toContainText("office")
  await expect(pol.getByRole("radio", { name: /Realm full access/ })).toBeChecked()

  // Switch to read-only preset -> Step 1 shows admin lockout warning & one-click fix.
  await pol.getByRole("radio", { name: /Read-only archive/ }).click()
  await pol.getByRole("button", { name: "Next" }).click()
  await expect(pol).toContainText("Admin lockout risk:")
  // Verify the rule realm dropdown includes active root realm ("guardian") alongside office.
  const realmSelect = pol.getByLabel("Rule 1 realm")
  const realmOptionTexts = await realmSelect.locator("option").allTextContents()
  expect(realmOptionTexts.some((t) => t.startsWith("guardian ("))).toBe(true)

  // One-click fix clears the warning by appending a realm-admin rule.
  await pol.getByRole("button", { name: /Allow admin for office/ }).click()
  await expect(pol).not.toContainText("Admin lockout risk:")
  // Verify selecting root realm ("guardian") on Rule 2 (realm-admin) allows an office caller for op="admin", while sibling "field" denies it.
  const rule2RealmSelect = pol.getByLabel("Rule 2 realm")
  const rule2Options = await rule2RealmSelect.locator("option").allTextContents()
  const guardianLabel = rule2Options.find((t) => t.startsWith("guardian ("))!
  const fieldLabel = rule2Options.find((t) => t.startsWith("field ("))!
  await rule2RealmSelect.selectOption({ label: fieldLabel })
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByLabel("Simulation operation").selectOption("admin")
  await pol.getByRole("button", { name: "Test draft" }).click()
  await expect(pol).toContainText("Denied")
  await pol.getByRole("button", { name: "Back", exact: true }).click()
  await pol.getByRole("button", { name: "Back", exact: true }).click()
  await rule2RealmSelect.selectOption({ label: guardianLabel })
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByLabel("Simulation operation").selectOption("admin")
  await pol.getByRole("button", { name: "Test draft" }).click()
  await expect(pol).toContainText("Allowed")
  await pol.getByRole("button", { name: /Publish policy|Save policy/ }).click()
  await expect(pol).toBeHidden()
  await expect(card.getByRole("list", { name: "Realm default policy rules" })).toContainText("admin")

  // Unsorted API rules are sorted by descending priority before editing, and grantRealmAdmin preserves leading targeted denies.
  const savedDefaultAclBodies: Array<{ spec?: { rules?: Array<{ id: string; priority: number }> } }> = []
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    return route.fulfill({
      json: [
        {
          id: "acl-unsorted-default",
          realmId: "office",
          bucket: "",
          name: "default-policy",
          status: "active",
          spec: {
            id: "default-policy",
            bucket: "",
            defaultDeny: true,
            rules: [
              { id: "deny-any-admin", action: "deny", peerKind: "any", ops: ["admin"], priority: 100 },
              { id: "deny-node-admin", action: "deny", peerKind: "id", peerId: "anchor1compromised000000000000000000000000000000", ops: ["admin"], priority: 300 },
            ],
            residencyTaints: [],
            residencyRealms: [],
            canaryBucket: false,
            canaryPrefixes: [],
            requireJitDekWrap: false,
            opsPerSec: 0,
            maxConcurrentStreams: 0,
          },
          notAfter: null,
          reached: 2,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/acls/acl-unsorted-default", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    savedDefaultAclBodies.push(route.request().postDataJSON() as { spec?: { rules?: Array<{ id: string; priority: number }> } })
    return route.fulfill({ json: { id: "acl-unsorted-default" } })
  })
  await page.goto("/data/policies?realm=office")
  // Read-only card list displays effective evaluation order (priority 300 before priority 100).
  await expect(
    card.getByRole("list", { name: "Realm default policy rules" }).locator("li"),
  ).toHaveText([/Deny node anchor1compr/, /Deny any node: admin/])
  await card.getByRole("button", { name: "Edit policy" }).click()
  const pol2 = dialog(page, /Realm default access policy · office/)
  await pol2.getByRole("button", { name: "Next" }).click()
  await expect(pol2).toContainText("Admin lockout risk:")
  await pol2.getByRole("button", { name: /Allow admin for office/ }).click()
  await expect(pol2).not.toContainText("Admin lockout risk:")
  await pol2.getByRole("button", { name: "Next" }).click()
  await pol2.getByRole("button", { name: "Next" }).click()
  await pol2.getByRole("button", { name: /Publish policy|Save policy/ }).click()
  await expect(pol2).toBeHidden()
  expect(savedDefaultAclBodies[0]?.spec?.rules?.map((r) => r.id)).toEqual([
    "deny-node-admin",
    "realm-admin",
    "deny-any-admin",
  ])
  expect(savedDefaultAclBodies[0]?.spec?.rules?.map((r) => r.priority)).toEqual([300, 200, 100])

  // Activity unfiltered empty state explains OTLP export and conflux datanode --ephemeral.
  await page.route("**/api/guardian/data/audit*", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  )
  await page.goto("/data/audit")
  await expect(page.getByText("No data operations recorded yet")).toBeVisible()
  await expect(page.getByText("conflux datanode --ephemeral")).toBeVisible()
  await expect(page.getByText("always strips the manifest's export block")).toBeVisible()
  await expect(page.getByText("--export")).toHaveCount(0)
})

test("S3ExplorerPanel hides Bucket sync while buckets query is pending or errored, and flashes error when Bucket sync Create fails", async ({ page }) => {
  expectRefusal(page, 503)
  let releaseBuckets!: () => void
  const bucketsGate = new Promise<void>((r) => {
    releaseBuckets = r
  })
  let failBuckets = false
  let failCreate = false

  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") {
      await bucketsGate
      if (failBuckets) {
        return route.fulfill({ status: 503, json: { statusCode: 503, message: "Bucket list unavailable" } })
      }
      return route.continue()
    }
    if (route.request().method() === "POST" && failCreate) {
      return route.fulfill({
        status: 503,
        headers: { "X-Guardian-Upstream-Status": "502" },
        json: { statusCode: 502, message: "S3 bridge request failed: socket hang up" },
      })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  // While GET .../buckets is still pending, Bucket sync must NOT flash false "not yet on node" entries.
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)
  releaseBuckets()

  const syncStrip = page.locator("div").filter({ hasText: "Bucket sync:" }).first()
  await expect(syncStrip).toContainText("decoy-trap")

  failCreate = true
  await syncStrip.locator("span").filter({ hasText: "decoy-trap" }).getByRole("button", { name: "Create" }).click()
  await expect(page.getByText("S3 bridge request failed: socket hang up")).toBeVisible()

  // On buckets read error, Bucket sync must stay hidden and Retry must re-fetch GET .../buckets.
  failBuckets = true
  await page.getByRole("button", { name: "Refresh S3 objects" }).click()
  await expect(page.getByText("Could not read bucket contents")).toBeVisible()
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)

  failBuckets = false
  await page.getByRole("button", { name: "Retry" }).click()
  await expect(syncStrip).toContainText("decoy-trap")
})

test("S3ExplorerPanel shows empty state for zero physical buckets and avoids 100% flash on 0-byte upload", async ({ page }) => {
  await asRole(page, "admin")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: [] })
    }
    return route.continue()
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("No buckets on this node")).toBeVisible()
  await expect(page.getByText("Bucket sync:")).toBeVisible()
  await expect(page.getByRole("button", { name: "Register bucket" })).toBeVisible()
  await expect(page.getByText("Loading S3 objects")).toHaveCount(0)

  // While /data/buckets is pending and physical buckets are empty, keep loading state visible.
  let releaseRegPending!: () => void
  const regPendingGate = new Promise<void>((r) => {
    releaseRegPending = r
  })
  let markRegRequested!: () => void
  const regBucketsRequested = new Promise<void>((r) => {
    markRegRequested = r
  })
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() === "GET") {
      markRegRequested()
      await regPendingGate
      return route.fulfill({ json: [] })
    }
    return route.continue()
  })
  const physBucketsLoaded = page.waitForResponse(
    (r) => r.request().method() === "GET" && r.url().includes("/api/guardian/realms/office/data/s3/sessions/") && r.url().endsWith("/buckets"),
  )
  await page.goto("/data/explorer?realm=office")
  await Promise.all([settleResponse(page, physBucketsLoaded), regBucketsRequested])
  await expect(page.getByText("Loading S3 buckets")).toBeVisible()
  await expect(page.getByText("No buckets on this node")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Register bucket" })).toHaveCount(0)
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)
  releaseRegPending()
  await expect(page.getByText("No buckets on this node")).toBeVisible()
  await expect(page.getByText("Register a bucket to start storing objects on this node.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Register bucket" })).toBeVisible()
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)
  await expect(page.getByText("Bucket sync bar")).toHaveCount(0)
  await page.unroute("**/api/guardian/realms/office/data/buckets")

  // When /data/buckets returns 503 and physical buckets are empty, show error guidance and hide Bucket sync + Register bucket.
  expectRefusal(page, 503)
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ status: 503, json: { statusCode: 503, message: "Registry unavailable" } })
    }
    return route.continue()
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Could not check registered buckets for this realm.")).toBeVisible()
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Register bucket" })).toHaveCount(0)
  await page.unroute("**/api/guardian/realms/office/data/buckets")

  // Registering a bucket from the empty Explorer invalidates active Explorer session buckets (no stale "not yet on node").
  let physicalList: Array<{ name: string; creationDate: string; registered: boolean; bucketId: string | null }> = []
  const registeredList: Array<Record<string, unknown>> = []
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions/*/buckets")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: physicalList })
    }
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { name: string }
      physicalList = [{ name: body.name, creationDate: "2026-12-01T00:00:00.000Z", registered: true, bucketId: "b-new-1" }]
      return route.fulfill({ status: 201, json: { name: body.name, created: true } })
    }
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: registeredList })
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { name: string }
      const made = {
        id: `b-new-${registeredList.length + 1}`,
        realmId: "office",
        name: body.name,
        description: null,
        lastKeyEpoch: 1,
        resilienceNote: null,
        ops24h: 0,
        refused24h: 0,
        hasAcl: false,
        aclDefaultDeny: null,
        canaryEnabled: false,
        wormLocked: false,
        activeFreezes: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }
      registeredList.push(made)
      return route.fulfill({ status: 201, json: made })
    }
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) =>
    route.fulfill({ json: { commonPrefixes: [], contents: [], isTruncated: false } }),
  )
  await page.goto("/data/explorer?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("fresh-explorer-bkt")
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Next" }).click()
  await reg.getByRole("button", { name: "Register and publish" }).click()
  const doneDlg = dialog(page, "fresh-explorer-bkt registered")
  await expect(doneDlg).toBeVisible()
  await doneDlg.getByRole("button", { name: "Done" }).click()
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("fresh-explorer-bkt")
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)
  await expect(page.locator("[data-slot=sheet-content]")).toHaveCount(0)

  // Registering an existing unregistered physical bucket (createPhysical off) refreshes active Explorer session buckets.
  physicalList = [
    ...physicalList,
    { name: "unreg-phys-bkt", creationDate: "2026-12-01T00:00:00.000Z", registered: false, bucketId: null },
  ]
  await page.getByRole("button", { name: "Refresh S3 objects" }).click()
  const syncStrip = page.locator("div").filter({ hasText: "Bucket sync:" }).first()
  await expect(syncStrip).toContainText("unreg-phys-bkt")
  await syncStrip.locator("span").filter({ hasText: "unreg-phys-bkt" }).getByRole("button", { name: "Register" }).click()
  const regUnreg = dialog(page, "Register bucket")
  await regUnreg.getByRole("button", { name: "Next" }).click()
  await regUnreg.getByRole("button", { name: "Next" }).click()
  await regUnreg.getByRole("button", { name: "Next" }).click()
  physicalList = physicalList.map((b) =>
    b.name === "unreg-phys-bkt" ? { ...b, registered: true, bucketId: "b-new-2" } : b,
  )
  await regUnreg.getByRole("button", { name: "Register and publish" }).click()
  const doneUnreg = dialog(page, "unreg-phys-bkt registered")
  await expect(doneUnreg).toBeVisible()
  await doneUnreg.getByRole("button", { name: "Done" }).click()
  await expect(page.locator("[data-slot=sheet-content]")).toHaveCount(0)
  await expect(page.getByText("Bucket sync:")).toHaveCount(0)
  await expect(page.getByLabel("Select physical S3 bucket").locator("option", { hasText: "unreg-phys-bkt" })).not.toContainText("(unregistered)")

  await page.unroute("**/api/guardian/realms/office/data/buckets")
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*")

  // Now return one physical bucket and hold a 0-byte PUT open to verify button reads "Uploading…" (not "100%").
  let releasePut!: () => void
  const putGate = new Promise<void>((r) => {
    releasePut = r
  })
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions/*/buckets")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        json: [{ name: "empty-upload-bkt", creationDate: "2026-12-01T00:00:00.000Z", registered: true, bucketId: "b-1" }],
      })
    }
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) =>
    route.fulfill({ json: { commonPrefixes: [], contents: [], isTruncated: false } }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object*", async (route) => {
    if (route.request().method() !== "PUT") return route.continue()
    await putGate
    return route.fulfill({ json: { bucket: "empty-upload-bkt", key: "zero.txt", etag: '"d41d8cd9"' } })
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("empty-upload-bkt")
  const putStarted = page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/object?key=zero.txt"))
  await uploadS3File(page, {
    name: "zero.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(0),
  })
  await putStarted
  const uploadBtn = page.getByRole("button", { name: /Uploading/ })
  await expect(uploadBtn).toHaveText("Uploading…")
  await expect(uploadBtn).not.toContainText("100%")
  await expect(uploadBtn).toHaveAttribute("aria-disabled", "true")
  await expect(uploadBtn.locator("xpath=ancestor::span[@tabindex='0']")).toHaveCount(0)
  // Dialog closure returns focus to the trigger via pointer modality; cycle focus with keyboard so :focus-visible opens the tooltip.
  await uploadBtn.focus()
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.press("Tab")
  await expect(uploadBtn).toBeFocused()
  await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText(
    "Wait for the current upload to finish.",
  )
  releasePut()
  const readyBtn = page.getByRole("button", { name: "Upload object" })
  await expect(readyBtn).toBeVisible()
  await expect(readyBtn).toBeFocused()
  await expect(readyBtn).not.toHaveAttribute("aria-disabled", "true")
})

test("BFF enforces 2 MiB limit on POST .../complete (Content-Length & chunked) and 100 KB on POST .../uploads", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 413)
  await page.goto("/data", { waitUntil: "networkidle" })
  const statuses = await page.evaluate(async () => {
    const base = "/api/guardian/realms/office/data/s3/sessions/sess-1/buckets/ops-backups"
    const bigComplete = JSON.stringify({ pad: "a".repeat(2 * 1024 * 1024 + 1024) })
    const bigInit = JSON.stringify({ contentType: "application/octet-stream", pad: "a".repeat(120 * 1024) })
    const completeCl = await fetch(`${base}/uploads/up-1/complete?key=big.bin`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bigComplete,
    })
    const initBig = await fetch(`${base}/uploads?key=big.bin`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bigInit,
    })
    return [completeCl.status, initBig.status]
  })
  expect(statuses).toEqual([413, 413])

  // Send a >2 MiB chunked body (no Content-Length) directly via node:http to exercise BFF bodyWithin() cutoff.
  const target = new URL("/api/guardian/realms/office/data/s3/sessions/sess-1/buckets/ops-backups/uploads/up-1/complete?key=big.bin", page.url())
  const cookies = await page.context().cookies()
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ")
  const chunkedStatus = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: "POST",
        headers: {
          Origin: target.origin,
          "Content-Type": "application/json",
          "Transfer-Encoding": "chunked",
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      }
    )
    req.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNRESET" || err.code === "EPIPE") return
      reject(err)
    })
    const chunk = Buffer.alloc(64 * 1024, 0x61)
    req.write('{"pad":"')
    for (let i = 0; i < 34; i += 1) {
      if (req.destroyed) break
      req.write(chunk)
    }
    if (!req.destroyed) req.end('"}')
  })
  expect(chunkedStatus).toBe(413)
})

test("S3ExplorerPanel aborts in-flight upload on Clear saved key and displaced-session teardown", async ({ page }) => {
  await asRole(page, "admin")
  await page.clock.install()
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = false
  let abortedCount = 0
  let postCount = 0

  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    postCount += 1
    return route.fulfill({
      status: 201,
      json: {
        sessionId: `sess-abort-up-${postCount}`,
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1abort000000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNABORTKEY001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) =>
    route.fulfill({
      json: [{ name: "abort-bkt", creationDate: "2026-12-01T00:00:00.000Z", registered: true, bucketId: "b-ab" }],
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) =>
    route.fulfill({ json: { commonPrefixes: [], contents: [], isTruncated: false } }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object?*", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback()
    await new Promise((r) => setTimeout(r, 10_000))
    return route.fulfill({ json: { bucket: "abort-bkt", key: "slow.txt", etag: '"e"' } }).catch(() => undefined)
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })
  page.on("requestfailed", (req) => {
    if (req.method() === "PUT" && req.url().includes("/object?key=slow.txt")) abortedCount += 1
  })

  // (a) Abort in-flight upload on Clear saved key (onCleared)
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("abort-bkt")
  const putReq1 = page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/object?key=slow.txt"))
  await uploadS3File(page, {
    name: "slow.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello"),
  })
  await putReq1
  await page.getByRole("button", { name: "Manage key" }).click()
  const dlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await dlg.getByRole("button", { name: "Clear saved key" }).click()
  await dlg.getByRole("button", { name: "Clear saved key" }).click()
  await expect(dlg).toBeHidden()
  await expect.poll(() => abortedCount).toBe(1)

  // (b) Abort in-flight upload on displaced-session teardown when refetch removes ws-ops-01
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("abort-bkt")
  const putReq2 = page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/object?key=slow.txt"))
  await uploadS3File(page, {
    name: "slow.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello-displaced"),
  })
  await putReq2
  const delDisplaced = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/s3/sessions/sess-abort-up-2"),
    { timeout: 5_000 },
  )
  cluster.removeNodeA = true
  await page.clock.fastForward("02:00")
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "GET" && r.url().includes("/api/guardian/data/cluster")),
    page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
  ])
  await delDisplaced
  await expect(page.getByLabel("Node", { exact: true })).toHaveValue("n-ws-ops-02")
  await expect.poll(() => abortedCount).toBe(2)
})

test("DataOverview cluster card strip filters nodes and freezes reactively, resets zone/liveness filters, and avoids mobile horizontal overflow", async ({ page }) => {
  await page.goto("/data")
  await expect(page.getByRole("heading", { level: 1, name: "Data", exact: true })).toBeVisible()

  // Header shows both disambiguated S3 actions without clicking through to /data/explorer yet.
  await expect(page.getByRole("link", { name: "Open S3 browser" })).toHaveAttribute("href", "/data/explorer")
  await expect(page.getByRole("button", { name: "External S3 client" })).toBeVisible()

  // Cluster card strip renders All clusters + at-risk-first realm cards with aria-pressed.
  const strip = page.getByRole("region", { name: "Storage cluster cards" })
  await expect(strip).toBeVisible()
  const cards = strip.getByRole("button")
  await expect(cards).toHaveCount(3)
  await expect(cards.nth(0)).toContainText("All clusters")
  await expect(cards.nth(0)).toHaveAttribute("aria-pressed", "true")
  // field has rugged-01 offline (bad) so it sorts ahead of office (ok/warn).
  await expect(cards.nth(1)).toContainText("field")
  await expect(cards.nth(2)).toContainText("office")

  // Zone filter + liveness filter narrow nodes, then selecting a cluster resets both filters.
  const zoneStrip = page.getByRole("group", { name: "Filter by zone" })
  await zoneStrip.getByRole("button", { name: /site-a/ }).click()
  await expect(zoneStrip.getByRole("button", { name: /site-a/ })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("button", { name: /^Open ws-ops-01\b/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open ws-ops-02\b/ })).toHaveCount(0)

  const livenessTabs = page.getByRole("tablist", { name: "Filter by liveness" })
  await livenessTabs.getByRole("tab", { name: /Offline/ }).click()
  await expect(page.getByText("No storage nodes match.")).toBeVisible()

  // Select Field cluster card -> resets zone & liveness filters and shows rugged-01.
  await cards.nth(1).click()
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true")
  await expect(zoneStrip.getByRole("button", { name: /All zones/ })).toHaveAttribute("aria-pressed", "true")
  await expect(livenessTabs.getByRole("tab", { name: /^All/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("button", { name: /^Open rugged-01\b/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open ws-ops-01\b/ })).toHaveCount(0)

  // Cluster search and At risk | Healthy filter pills narrow the strip.
  const clusterFilter = page.getByRole("tablist", { name: "Filter storage clusters" })
  await clusterFilter.getByRole("tab", { name: /Healthy/ }).click()
  await expect(strip).toContainText("No clusters match.")
  await clusterFilter.getByRole("tab", { name: /^All/ }).click()
  const clusterSearch = page.getByRole("searchbox", { name: "Search storage clusters" })
  await clusterSearch.fill("office")
  await expect(strip.getByRole("button")).toHaveCount(2) // All clusters + Office
  await clusterSearch.fill("")

  // No page-level horizontal overflow on mobile (390px) or desktop.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  )
  expect(overflow).toBe(false)
})

test("StorageNodeSheet shows liveness, compartments, per-node metrics, direct S3 key save/clear, and redacts for auditor", async ({ page }) => {
  await asRole(page, "admin")
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as { nodes: Array<Record<string, unknown>> }
    return route.fulfill({
      json: {
        ...body,
        nodes: body.nodes.map((n) =>
          n.id === "n-ws-ops-01"
            ? { ...n, compartments: ["classified", "eu-west"], compartmentsRedacted: false }
            : n,
        ),
      },
    })
  })

  await page.goto("/data")
  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText("Online")
  await expect(sheet).toContainText("classified")
  await expect(sheet).toContainText("eu-west")
  await expect(sheet).toContainText("3,120") // objects
  await expect(sheet).toContainText("9,360") // shards
  await expect(sheet.getByRole("link", { name: "Open S3 browser" })).toHaveAttribute(
    "href",
    "/data/explorer?realm=office&node=n-ws-ops-01",
  )
  await expect(sheet.getByRole("button", { name: "External S3 client" })).toBeVisible()

  // Direct inline S3 credential save (PUT .../s3-credentials) without opening a session.
  let putBody: Record<string, unknown> | null = null
  await page.route("**/api/guardian/realms/office/data/nodes/n-ws-ops-01/s3-credentials", async (route) => {
    if (route.request().method() === "PUT") {
      putBody = route.request().postDataJSON() as Record<string, unknown>
      return route.fulfill({
        json: {
          nodeId: "n-ws-ops-01",
          dataS3AccessKeyId: "VNDIRECTKEY9999",
          hasSavedS3Credentials: true,
        },
      })
    }
    if (route.request().method() === "DELETE") {
      return route.fulfill({
        json: {
          nodeId: "n-ws-ops-01",
          dataS3AccessKeyId: null,
          hasSavedS3Credentials: false,
        },
      })
    }
    return route.continue()
  })

  await sheet.getByRole("button", { name: "Replace S3 key" }).click()
  await sheet.getByLabel("Access key ID").fill("VNDIRECTKEY9999")
  await sheet.getByLabel("Secret access key").fill("direct-secret-0123456789")
  await sheet.getByRole("button", { name: "Save sealed key" }).click()
  await expect.poll(() => putBody).toEqual({
    accessKeyId: "VNDIRECTKEY9999",
    secretAccessKey: "direct-secret-0123456789",
  })

  // Direct clear saved key confirmation.
  const delReq = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/data/nodes/n-ws-ops-01/s3-credentials"),
  )
  await sheet.getByRole("button", { name: "Clear saved key" }).click()
  await sheet.getByRole("button", { name: "Confirm clear key" }).click()
  await delReq

  // Auditor sees Redacted compartments and NO Save/Replace/Clear/Manage S3 key controls.
  await page.unroute("**/api/guardian/data/cluster*")
  await asRole(page, "auditor")
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as { nodes: Array<Record<string, unknown>> }
    return route.fulfill({
      json: {
        ...body,
        nodes: body.nodes.map((n) =>
          n.id === "n-ws-ops-01"
            ? { ...n, compartments: ["MUST-NOT-LEAK"], compartmentsRedacted: true }
            : n,
        ),
      },
    })
  })

  await page.goto("/data")
  const ws01Row = isMobile(page)
    ? page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Open ws-ops-01\b/ }) })
    : page.locator("table").getByRole("row").filter({ hasText: "ws-ops-01" })
  await expect(ws01Row).toContainText("Redacted")
  await expect(ws01Row).not.toContainText("MUST-NOT-LEAK")

  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  const audSheet = page.locator("[data-slot=sheet-content]")
  await expect(audSheet).toContainText("Compartments redacted for this role")
  await expect(audSheet).not.toContainText("MUST-NOT-LEAK")
  await expect(audSheet.getByRole("button", { name: /Save S3 key|Replace S3 key|Clear saved key|Manage S3 key/ })).toHaveCount(0)
})

test("Data navigation promotes 5 routes for Admin/Manager/Auditor and Activity only for user", async ({ page }) => {
  for (const role of ["admin", "manager", "auditor"] as const) {
    await asRole(page, role)
    await page.goto("/data")
    const links = productPages(page, "Data").getByRole("link")
    await expect(links).toHaveText(
      isMobile(page)
        ? ["Buckets", "S3 browser", "Policies & holds", "Activity"]
        : ["Overview", "Buckets", "S3 browser", "Policies & holds", "Activity"],
    )
  }

  await asRole(page, "user")
  await page.goto("/data/audit")
  if (!isMobile(page)) {
    await expect(productPages(page, "Data").getByRole("link")).toHaveText(["Activity"])
  }
  await page.goto("/data/explorer?realm=office")
  await expect(page).toHaveURL(/\/data\/audit(\?|$)/)
  await page.goto("/data/policies?realm=office")
  await expect(page).toHaveURL(/\/data\/audit(\?|$)/)

  // Direct navigation works for admin/auditor with separate headings & disambiguated S3 actions.
  await asRole(page, "admin")
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "S3 browser", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "External S3 client" })).toBeVisible()
  await page.goto("/data/policies?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Policies & holds", exact: true })).toBeVisible()
  await expect(page.getByText("Realm default access policy", { exact: true })).toBeVisible()
})

test("ResidencyPicker shows realm/taint chips with live node match, DataPolicyWizard preserves existing notAfter, and BucketSheet links to S3 browser", async ({ page }) => {
  await asRole(page, "admin")
  const existingExpiry = "2027-02-15T00:00:00.000Z"

  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as { nodes: Array<Record<string, unknown>> }
    return route.fulfill({
      json: {
        ...body,
        nodes: body.nodes.map((n, i) => ({
          ...n,
          compartments: i === 0 ? ["office", "restricted"] : ["office"],
          compartmentsRedacted: false,
        })),
      },
    })
  })

  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    const resp = await route.fetch()
    const list = (await resp.json()) as Array<{ bucket: string; spec: Record<string, unknown>; notAfter: string | null }>
    return route.fulfill({
      json: list.map((a) =>
        a.bucket === "classified-intel"
          ? {
              ...a,
              notAfter: existingExpiry,
              spec: {
                ...a.spec,
                residencyRealms: ["office"],
                residencyTaints: ["office"],
              },
            }
          : a,
      ),
    })
  })

  const savedBodies: Array<{ notAfter?: string | null; spec?: { residencyRealms?: string[]; residencyTaints?: string[] } }> = []
  await page.route("**/api/guardian/realms/office/data/acls/*", async (route) => {
    if (route.request().method() === "PUT") {
      savedBodies.push(route.request().postDataJSON() as (typeof savedBodies)[number])
      return route.fulfill({ json: { id: "acl-classified" } })
    }
    return route.continue()
  })

  // Buckets view renders pure Buckets (no inner tablist) with prefixed residency chips and BucketSheet placement section.
  await page.goto("/data/buckets?realm=office")
  await expect(page.getByRole("tablist", { name: "Buckets and policies views" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Open S3 browser" })).toBeVisible()
  await expect(page.getByRole("button", { name: "External S3 client" })).toBeVisible()
  const bucketsRegion = isMobile(page) ? page.getByRole("list", { name: "Buckets" }) : page.getByRole("table")
  await expect(bucketsRegion.getByText("realm: office").first()).toBeVisible()
  await expect(bucketsRegion.getByText("taint: office").first()).toBeVisible()

  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toContainText("Effective residency & placement")
  await expect(sheet.getByText("realm: office")).toBeVisible()
  await expect(sheet.getByText("taint: office")).toBeVisible()
  await expect(sheet).toContainText(/Matches \d+ of \d+ storage node/)
  await expect(sheet.getByRole("link", { name: "Browse in Guardian" })).toHaveAttribute(
    "href",
    "/data/explorer?realm=office&bucket=classified-intel",
  )
  await expect(sheet.getByRole("button", { name: "External S3 client" })).toBeVisible()
  await expect(sheet.getByRole("link", { name: "Edit policy" })).toHaveAttribute(
    "href",
    "/data/policies?realm=office",
  )

  // DataPolicyWizard preserves existing notAfter and renders ResidencyPicker with live match feedback.
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await sheet.getByRole("button", { name: "Edit policy" }).click()
  const pol = dialog(page, /Access policy for classified-intel/)
  await expect(pol.getByLabel("Policy expiry", { exact: true })).toHaveValue("keep")
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByRole("button", { name: "Next" }).click()
  await expect(pol).toContainText(/Matches \d+ of \d+ storage node/)
  await expect(pol.getByRole("group", { name: "Residency realm options" })).toBeVisible()
  await expect(pol.getByText("realm: office")).toBeVisible()
  await expect(pol.getByText("taint: office")).toBeVisible()

  // Narrowing to restricted matches fewer nodes and updates summary live.
  await pol.getByLabel("Residency compartments (taints)").fill("restricted")
  await pol.getByRole("button", { name: "Add", exact: true }).click()
  await expect(pol.getByText("taint: restricted")).toBeVisible()
  await pol.getByRole("button", { name: "Next" }).click()
  await pol.getByRole("button", { name: "Save policy" }).click()
  await expect(pol).toBeHidden()

  expect(savedBodies[0]?.notAfter).toBe(existingExpiry)
  expect(savedBodies[0]?.spec?.residencyRealms).toEqual(["office"])
  expect(savedBodies[0]?.spec?.residencyTaints).toEqual(["office", "restricted"])

  // Clicking Browse in Guardian navigates straight to /data/explorer with realm & bucket params.
  await sheet.getByRole("tab", { name: "Overview" }).click()
  await sheet.getByRole("link", { name: "Browse in Guardian" }).click()
  await expect(page).toHaveURL(/\/data\/explorer\?realm=office&bucket=classified-intel$/)
  await expect(page.getByRole("heading", { level: 1, name: "S3 browser", exact: true })).toBeVisible()
})

test("S3 browser shows bucket placement strip, deletes empty bucket, handles 409 non-empty, paginates, uploads user metadata, and derives encoding honestly", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/explorer?realm=office&bucket=classified-intel")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  // 1. Bucket placement strip renders eligible node count, RS(k, m), Key epoch, and Anchor-gap InfoTip.
  const placement = page.getByRole("region", { name: "Bucket placement summary" })
  await expect(placement).toBeVisible()
  await expect(placement).toContainText(/2 eligible nodes/)
  await expect(placement).toContainText("RS(1, 1)")
  await expect(placement).toContainText("Key epoch:")
  await expect(placement.getByRole("button", { name: "About per-object shard placement" })).toBeVisible()

  // 2. Non-empty Delete bucket surfaces 409 error inside ConsequenceList confirmation dialog.
  expectRefusal(page, 409)
  await placement.getByRole("button", { name: "Delete bucket" }).click()
  const delNonEmpty = dialog(page, "Delete bucket classified-intel?")
  await expect(delNonEmpty).toContainText("Fails if any objects remain in the bucket")
  await delNonEmpty.getByRole("button", { name: "Delete bucket" }).click()
  await expect(delNonEmpty.getByRole("alert")).toContainText("not empty")
  await delNonEmpty.getByRole("button", { name: "Cancel" }).click()
  await expect(delNonEmpty).toBeHidden()

  // 3. Create & delete an empty physical bucket (decoy-trap is missing on node in fixture).
  const syncStrip = page.locator("div").filter({ hasText: "Bucket sync:" }).first()
  await syncStrip.locator("span").filter({ hasText: "decoy-trap" }).getByRole("button", { name: "Create" }).click()
  await expect(syncStrip.locator("span").filter({ hasText: "decoy-trap" })).toHaveCount(0)
  await page.getByLabel("Select physical S3 bucket").selectOption("decoy-trap")
  await expect(page.getByRole("region", { name: "Bucket placement summary" })).toContainText("Key epoch:")
  await page.getByRole("region", { name: "Bucket placement summary" }).getByRole("button", { name: "Delete bucket" }).click()
  const delEmpty = dialog(page, "Delete bucket decoy-trap?")
  await delEmpty.getByRole("button", { name: "Delete bucket" }).click()
  await expect(delEmpty).toBeHidden()
  await expect(page.getByLabel("Select physical S3 bucket")).not.toHaveValue("decoy-trap")

  // 4. Upload small object with x-amz-meta-* user metadata and verify Inline encoding + metadata in S3ObjectSheet.
  await page.getByLabel("Select physical S3 bucket").selectOption("classified-intel")
  const objectList = isMobile(page) ? page.getByRole("list", { name: "S3 objects" }) : page.locator("table")
  const putMeta = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("meta-note.txt"),
  )
  await uploadS3File(
    page,
    {
      name: "meta-note.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("inline metadata test"),
    },
    [{ key: "owner", value: "secops" }],
  )
  const putMetaResp = await putMeta
  expect(putMetaResp.status()).toBe(200)
  expect(putMetaResp.request().headers()["x-amz-meta-owner"]).toBe("secops")

  await expect(objectList.getByText("meta-note.txt")).toBeVisible()
  await objectList.getByRole("button", { name: /^Open .*meta-note\.txt/ }).click()
  const inlineSheet = page.locator("[data-slot=sheet-content]")
  await expect(inlineSheet).toContainText("Derived encoding & placement")
  await expect(inlineSheet).toContainText("Inline")
  await expect(inlineSheet).toContainText("stored directly in the manifest without erasure coding")
  await expect(inlineSheet).toContainText("owner")
  await expect(inlineSheet).toContainText("secops")
  await page.keyboard.press("Escape")
  await expect(inlineSheet).toBeHidden()

  // 5. Large object (> 64 KiB) shows Erasure-coded + RS(k, m) + honest Anchor-gap note (no fake storing node IDs).
  await objectList.getByRole("button", { name: /reports\// }).click()
  await expect(objectList.getByText("2026-q4-posture.pdf")).toBeVisible()
  await objectList.getByRole("button", { name: /^Open .*2026-q4-posture\.pdf/ }).click()
  const largeSheet = page.locator("[data-slot=sheet-content]")
  await expect(largeSheet).toContainText("Erasure-coded")
  await expect(largeSheet).toContainText("RS(1, 1)")
  await expect(largeSheet).not.toContainText("Shard 0")
  await largeSheet.getByRole("button", { name: "About derived encoding and placement" }).click()
  await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Exact storing node IDs, manifest version, per-object key epoch, and live shard health are not yet exposed by Anchor's S3 gateway headers.")
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await expect(largeSheet).toBeHidden()

  // 6. "Load more" pagination appends next page via continuationToken and deduplicates overlapping keys/prefixes.
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/classified-intel/objects*", (route) => {
    const u = new URL(route.request().url())
    const token = u.searchParams.get("continuationToken")
    if (token === "1") {
      return route.fulfill({
        json: {
          name: "classified-intel",
          prefix: "",
          delimiter: "/",
          keyCount: 2,
          maxKeys: 2,
          isTruncated: false,
          nextContinuationToken: null,
          contents: [
            { key: "alpha.txt", lastModified: null, etag: null, size: 12, storageClass: "STANDARD" },
            { key: "beta.txt", lastModified: null, etag: null, size: 24, storageClass: "STANDARD" },
          ],
          commonPrefixes: ["dup-dir/"],
        },
      })
    }
    return route.fulfill({
      json: {
        name: "classified-intel",
        prefix: "",
        delimiter: "/",
        keyCount: 2,
        maxKeys: 2,
        isTruncated: true,
        nextContinuationToken: "1",
        contents: [
          { key: "alpha.txt", lastModified: null, etag: null, size: 12, storageClass: "STANDARD" },
        ],
        commonPrefixes: ["dup-dir/"],
      },
    })
  })
  await page.goto("/data/explorer?realm=office&bucket=classified-intel")
  await expect(objectList.getByText("alpha.txt")).toBeVisible()
  await expect(objectList.getByText("beta.txt")).toHaveCount(0)
  const nextPageReq = page.waitForRequest(
    (r) => r.url().includes("/buckets/classified-intel/objects") && new URL(r.url()).searchParams.get("continuationToken") === "1",
  )
  await page.getByRole("button", { name: "Load more" }).click()
  await nextPageReq
  await expect(objectList.getByText("beta.txt")).toBeVisible()
  await expect(objectList.getByText("alpha.txt")).toHaveCount(1)
  await expect(objectList.getByText("dup-dir/")).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0)
})

test("auditor on S3 browser sees read-only explanation with links to Buckets, Policies & holds, and Activity", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "S3 browser", exact: true })).toBeVisible()
  await expect(page.getByText("Opening an interactive S3 browser session requires operator write access.")).toBeVisible()
  const main = page.getByRole("main")
  await expect(main.getByRole("link", { name: "Buckets" })).toHaveAttribute("href", "/data/buckets?realm=office")
  await expect(main.getByRole("link", { name: "Policies & holds" })).toHaveAttribute("href", "/data/policies?realm=office")
  await expect(main.getByRole("link", { name: "Activity" })).toHaveAttribute("href", "/data/audit?realm=office")
})

test("admin creates, previews, and compiles IdP data-acl mappings with provenance badges and BucketSheet link", async ({ page }) => {
  // Seeded finance-readers mapping and alice@contoso.example link live on the root realm (g).
  await page.goto("/data/policies?realm=g")
  const panel = page.getByTestId("idp-policy-mappings-panel")
  await expect(panel).toBeVisible()
  const mappingsView = isMobile(page)
    ? panel.getByRole("list", { name: "IdP policy mappings" })
    : panel.getByRole("table")
  await expect(mappingsView.getByText("finance-readers")).toBeVisible()

  // Dry-run compile preview resolves node name, UPN, posture badge, and shortened AnchorID.
  const financeRow = isMobile(page)
    ? mappingsView.getByRole("listitem").filter({ hasText: "finance-readers" })
    : mappingsView.locator("tbody tr").filter({ hasText: "finance-readers" })
  await financeRow.getByRole("button", { name: "Preview" }).click()
  const preview = dialog(page, "Dry-run compile preview")
  await expect(preview).toBeVisible()
  await expect(preview.getByText("alice@contoso.example")).toBeVisible()
  await expect(preview.getByText("Compliant", { exact: true })).toBeVisible()
  await expect(preview.getByText("idp-33333333-*")).toBeVisible()
  await preview.getByRole("button", { name: "Compile now" }).click()
  await expect(preview).toBeHidden()

  // Provenance badge appears on compiled finance-ledger override row.
  const overridesView = isMobile(page)
    ? page.getByRole("list", { name: "Bucket policy overrides" })
    : page.getByRole("table").first()
  const ledgerRow = isMobile(page)
    ? overridesView.getByRole("listitem").filter({ hasText: "finance-ledger" })
    : overridesView.locator("tbody tr").filter({ hasText: "finance-ledger" })
  await expect(ledgerRow.getByText("IdP: finance-readers")).toBeVisible()

  // DataPolicyWizard Step 2 warns about overwriting idp-* rules and shows compact rule badge.
  await ledgerRow.getByRole("button", { name: "Edit policy" }).click()
  const wizard = dialog(page, /Access policy for finance-ledger/)
  await wizard.getByRole("button", { name: "Next" }).click()
  await expect(wizard.getByText("IdP: finance-readers")).toBeVisible()
  await expect(wizard.getByText(/will be overwritten the next time the IdP mapping compiles/i)).toBeVisible()
  await expect(wizard.getByText("IdP rule")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(wizard).toBeHidden()

  // Create a new mapping in office targeting ops-backups with admin op -> verifies S3 bridge admin warning.
  await page.goto("/data/policies?realm=office")
  await expect(panel).toBeVisible()
  await panel.getByRole("button", { name: "New mapping" }).click()
  const createDlg = dialog(page, "New policy mapping")
  await createDlg.getByLabel("IdP group name").fill("secops-admins")
  await createDlg.getByLabel(/Bucket name/).fill("ops-backups")
  await createDlg.getByRole("checkbox", { name: "Admin / key wrap" }).check()
  await expect(createDlg.getByText(/S3 bridge admin note/i)).toBeVisible()
  await createDlg.getByRole("button", { name: "Create mapping" }).click()
  await expect(createDlg).toBeHidden()
  const opsRow = isMobile(page)
    ? mappingsView.getByRole("listitem").filter({ hasText: "ops-backups" })
    : mappingsView.locator("tbody tr").filter({ hasText: "ops-backups" })
  await expect(opsRow).toBeVisible()
  await opsRow.getByRole("button", { name: "Compile" }).click()
  await expect(toast(page, /Compiled \d+ rule\(s\) for secops-admins/)).toBeVisible()

  // BucketSheet displays provenance + link to manage policies & IdP mappings when an ACL has provenance.
  await page.route(/\/api\/guardian\/realms\/office\/data\/acls$/, async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as Array<Record<string, unknown>>
    await route.fulfill({
      status: resp.status(),
      json: body.map((acl) =>
        acl.bucket === "ops-backups"
          ? {
              ...acl,
              idpProvenance: [
                {
                  mappingId: "33333333-3333-4333-8333-333333333333",
                  groupName: "secops-admins",
                  connectorName: "contoso-entra",
                },
              ],
            }
          : acl,
      ),
    })
  })
  await page.goto("/data/buckets?realm=office")
  const bucketsView = isMobile(page)
    ? page.getByRole("list", { name: "Buckets" })
    : page.getByRole("table")
  const opsBucketRow = isMobile(page)
    ? bucketsView.getByRole("listitem").filter({ hasText: "ops-backups" })
    : bucketsView.locator("tbody tr").filter({ hasText: "ops-backups" })
  await expect(opsBucketRow.getByText("IdP: secops-admins")).toBeVisible()
  await opsBucketRow.getByRole("button", { name: /^Open ops-backups\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await expect(sheet.getByText("IdP: secops-admins")).toBeVisible()
  await expect(sheet.getByRole("link", { name: /Manage policies & IdP mappings/i })).toHaveAttribute(
    "href",
    "/data/policies?realm=office",
  )
})

test("manager sees IdP-managed indicator and wizard warning with zero /idp requests and no group/connector leak on Data policies", async ({ page }) => {
  await asRole(page, "manager")
  const idpRequests: string[] = []
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/guardian/idp/")) {
      idpRequests.push(req.url())
    }
  })

  await page.route(/\/api\/guardian\/realms\/office\/data\/acls$/, async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue()
      return
    }
    const resp = await route.fetch()
    const body = (await resp.json()) as Array<Record<string, unknown>>
    const patched = body.map((acl) =>
      acl.bucket === "ops-backups"
        ? {
            ...acl,
            sourceIdpRuleId: null,
            idpProvenance: [],
            spec: {
              ...(acl.spec as Record<string, unknown>),
              rules: [
                {
                  id: "idp-33333333-1",
                  action: "allow",
                  peerKind: "id",
                  peerId: "anchor1dummy0000000000000000000000",
                  ops: ["get", "list"],
                  priority: 200,
                },
                ...(((acl.spec as { rules?: unknown[] }).rules) ?? []),
              ],
            },
          }
        : acl,
    )
    await route.fulfill({ status: resp.status(), json: patched })
  })

  await page.goto("/data/policies?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Policies & holds" })).toBeVisible()
  await expect(page.getByTestId("idp-policy-mappings-panel")).toHaveCount(0)

  const overridesView = isMobile(page)
    ? page.getByRole("list", { name: "Bucket policy overrides" })
    : page.getByRole("table").first()
  const opsRow = isMobile(page)
    ? overridesView.getByRole("listitem").filter({ hasText: "ops-backups" })
    : overridesView.locator("tbody tr").filter({ hasText: "ops-backups" })
  await expect(opsRow.getByText("IdP rule")).toBeVisible()
  await expect(page.getByText("finance-readers")).toHaveCount(0)
  await expect(page.getByText("contoso-entra")).toHaveCount(0)

  await opsRow.getByRole("button", { name: "Edit policy" }).click()
  const wizard = dialog(page, /Access policy for ops-backups/)
  await wizard.getByRole("button", { name: "Next" }).click()
  await expect(wizard.getByText("IdP-managed rules")).toBeVisible()
  await expect(wizard.getByText(/will be overwritten the next time the IdP mapping compiles/i)).toBeVisible()
  await expect(wizard.getByText("IdP rule")).toBeVisible()
  expect(idpRequests).toEqual([])
})

test("Data policies IdP panel shows calm disabled notice when overlay.idpConnectors is off", async ({ page }) => {
  await page.route(/\/api\/guardian\/idp\/status$/, async (route) => {
    await route.fulfill({
      status: 200,
      json: { enabled: false, connectorCount: 0, activeLinks: 0, activeMappings: 0 },
    })
  })
  await page.goto("/data/policies?realm=office")
  const panel = page.getByTestId("idp-policy-mappings-panel")
  await expect(panel).toBeVisible()
  await expect(panel.getByText(/GUARDIAN_IDP_CONNECTORS=on/)).toBeVisible()
  await expect(panel.getByText(/overlay\.idpConnectors=true/)).toBeVisible()
})

test("ResidencyPicker evaluates cross-realm field selection against full cluster", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open field-telemetry\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await sheet.getByRole("button", { name: "Set up policy wizard" }).click()

  const wiz = dialog(page, /Access policy for field-telemetry/)
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("button", { name: "Next" }).click()
  // Selecting cross-realm "field" must find rugged-01 (not 0 nodes).
  await wiz.getByRole("group", { name: "Residency realm options" }).getByRole("checkbox", { name: /^field\b/i }).click()
  await expect(wiz).toContainText(/Matches 1 of \d+ storage node/)
  await expect(wiz.locator("[aria-label='Eligible storage nodes']")).toContainText("rugged-01")
})

test("DataPolicyWizard blocks publishing an override from an inherited taintsRedacted default policy", async ({ page }) => {
  await asRole(page, "admin")
  const writeRequests: Array<{ method: string; url: string; body: unknown }> = []

  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    if (route.request().method() === "POST") {
      writeRequests.push({
        method: "POST",
        url: route.request().url(),
        body: route.request().postDataJSON(),
      })
      return route.fulfill({ status: 201, json: { id: "acl-bad" } })
    }
    const resp = await route.fetch()
    const list = (await resp.json()) as Array<{ bucket: string; spec: Record<string, unknown>; taintsRedacted: boolean }>
    const withRedactedDefault = [
      {
        id: "acl-default-redacted",
        realmId: "office",
        bucket: "",
        name: "Office default ACL",
        status: "active",
        spec: {
          id: "acl-default",
          bucket: "",
          defaultDeny: true,
          rules: [],
          residencyTaints: [],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: false,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        },
        taintsRedacted: true,
        sourceIdpRuleId: null,
        idpProvenance: [],
        notAfter: null,
        reached: 2,
        publishedAt: "2026-09-20T00:00:00.000Z",
        createdAt: "2026-09-20T00:00:00.000Z",
        updatedAt: "2026-09-20T00:00:00.000Z",
      },
      ...list.filter((a) => a.bucket !== ""),
    ]
    return route.fulfill({ json: withRedactedDefault })
  })

  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open field-telemetry\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("tab", { name: "Access policy" }).click()
  await sheet.getByRole("button", { name: "Set up policy wizard" }).click()

  const wiz = dialog(page, /Access policy for field-telemetry/)
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("button", { name: "Next" }).click()
  // Inheriting a redacted default policy (isOwn === false, taintsRedacted === true) must refuse submit.
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("button", { name: "Publish policy" }).click()
  await expect(wiz.getByText(/Cannot overwrite a policy while its residency compartments are redacted/i)).toBeVisible()
  expect(writeRequests).toEqual([])
})

test("DataPolicies shows ReadError on acls 500 instead of empty default policy state", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)
  await page.route("**/api/guardian/realms/office/data/acls", (route) =>
    route.fulfill({ status: 500, json: { message: "ACL store unavailable" } }),
  )
  await page.goto("/data/policies?realm=office")
  await expect(page.getByText("Could not load realm default policy")).toBeVisible()
  await expect(page.getByText("Could not load bucket policy overrides")).toBeVisible()
  await expect(page.getByText(/No realm default policy configured/i)).toHaveCount(0)
})

test("DataBuckets and DataExplorer surface cluster error without flashing 0 nodes / No RS", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)
  await page.route("**/api/guardian/data/cluster*", (route) =>
    route.fulfill({ status: 500, json: { message: "Cluster API unavailable" } }),
  )

  await page.goto("/data/buckets?realm=office")
  const bucketsRegion = isMobile(page) ? page.getByRole("list", { name: "Buckets" }) : page.getByRole("table")
  await expect(bucketsRegion.getByText("Cluster unavailable").first()).toBeVisible()
  await expect(bucketsRegion.getByText("0 nodes")).toHaveCount(0)
  await expect(bucketsRegion.getByText("No RS")).toHaveCount(0)

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Could not load storage cluster")).toBeVisible()
  await expect(page.getByText("0 eligible nodes")).toHaveCount(0)
})

test("S3ExplorerPanel keeps Clear filters and Load more visible when search matches 0 loaded items on truncated list", async ({ page }) => {
  await asRole(page, "admin")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/classified-intel/objects*", (route) =>
    route.fulfill({
      json: {
        name: "classified-intel",
        prefix: "",
        delimiter: "/",
        keyCount: 1,
        maxKeys: 1,
        isTruncated: true,
        nextContinuationToken: "tok-2",
        contents: [
          {
            key: "alpha.txt",
            lastModified: "2026-09-20T00:00:00.000Z",
            etag: '"e1"',
            size: 12,
            storageClass: "STANDARD",
          },
        ],
        commonPrefixes: [],
      },
    }),
  )
  await page.goto("/data/explorer?realm=office&bucket=classified-intel")
  await expect(page.getByRole("button", { name: /^Open alpha\.txt\b/ })).toBeVisible()
  await page.getByLabel("Filter S3 keys").fill("zzz-no-match")
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Load more" })).toBeVisible()
})

test("DataOverview scopes Activity tile to selected cluster, limits bucket fan-out to 1 request, and gates scoped-manager freeze action", async ({ page }) => {
  await asRole(page, "admin")
  const bucketRequests: string[] = []
  page.on("request", (req) => {
    const pathname = new URL(req.url()).pathname
    if (/^\/api\/guardian\/realms\/[^/]+\/data\/buckets$/.test(pathname)) {
      bucketRequests.push(pathname)
    }
  })

  await page.route("**/api/guardian/realms/field/data/cluster*", async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as Record<string, unknown>
    return route.fulfill({
      json: {
        ...body,
        events24h: { ops: 77, refused: 3, canaryHits: 0, bitrot: 1, repairs: 0 },
      },
    })
  })

  await page.goto("/data")
  const strip = page.getByRole("region", { name: "Storage cluster cards" })
  bucketRequests.length = 0
  await strip.getByRole("button", { name: /\bfield\b/i }).click()
  await expect(page.getByText("77").first()).toBeVisible()
  await expect.poll(() => bucketRequests.length).toBe(1)
  expect(bucketRequests[0]).toBe("/api/guardian/realms/field/data/buckets")

  // scoped-manager (manages lab, not field) selecting read-only field cluster must NOT see Apply hold or freeze.
  await asRole(page, "scoped-manager")
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as { nodes: Array<Record<string, unknown>> }
    return route.fulfill({
      json: {
        ...body,
        nodes: [
          ...body.nodes,
          {
            id: "n-field-ro-1",
            realmId: "field",
            name: "rugged-01",
            anchorId: "anchor1rugged01",
            role: "member",
            dataNode: true,
            dataZone: "field-east",
            dataS3Endpoint: "overlay:9000",
            status: "active",
            online: true,
            lastSeen: "2026-09-20T00:00:00.000Z",
            compartments: [],
            compartmentsRedacted: true,
            storedBytes: 1024,
            availableBytes: 2048,
            maxBytes: 4096,
            diskFreeBytes: 4096,
            diskTotalBytes: 8192,
            objects: 1,
            shards: 2,
            buckets: 1,
            activeStreams: 0,
          },
        ],
      },
    })
  })
  await page.unroute("**/api/guardian/realms/field/data/cluster*")
  await page.route("**/api/guardian/realms/field/data/cluster*", (route) =>
    route.fulfill({
      json: {
        prometheus: "none",
        dataNodes: 1,
        zones: [{ zone: "field-east", count: 1 }],
        nodes: [],
        metrics: {},
        activeFreezes: 0,
        wormBuckets: 0,
        buckets: 0,
        events24h: { ops: 2, refused: 0, canaryHits: 0, bitrot: 0, repairs: 0 },
      },
    }),
  )
  await page.route("**/api/guardian/realms/field/data/buckets", (route) =>
    route.fulfill({ json: [] }),
  )
  await page.goto("/data")
  const scopedStrip = page.getByRole("region", { name: "Storage cluster cards" })
  await scopedStrip.getByRole("button", { name: /\bfield\b/i }).click()
  await expect(page.getByRole("button", { name: "Apply hold or freeze" })).toHaveCount(0)
})

test("ConnectNodeS3Dialog clears secretAccessKey immediately on submit and on close", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 403)
  let releasePost = () => {}
  const postGate = new Promise<void>((resolve) => {
    releasePost = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    await postGate
    return route.fulfill({ status: 403, json: { message: "Bad secret" } })
  })

  await page.goto("/data/explorer?realm=office")
  await page.getByLabel("Node", { exact: true }).selectOption("n-ws-ops-02")
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const dlg = dialog(page, /Connect to ws-ops-02 S3 gateway/)
  await dlg.getByLabel("Access key ID").fill("VNTESTKEY")
  const sk = dlg.getByLabel("Secret access key")
  await sk.fill("super-secret-value")
  await dlg.getByRole("button", { name: "Connect for session" }).click()
  // Cleared immediately while request is still in flight
  await expect(sk).toHaveValue("")
  releasePost()
  await expect(dlg.getByText("Bad secret")).toBeVisible()

  // Close and reopen: input must be cleared on close as well.
  await sk.fill("second-secret-value")
  await dlg.getByRole("button", { name: "Cancel" }).click()
  await expect(dlg).toHaveCount(0)
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const reopened = dialog(page, /Connect to ws-ops-02 S3 gateway/)
  await expect(reopened.getByLabel("Secret access key")).toHaveValue("")
})

test("DataOverview handles bucket tile error/refresh, realm-wide WORM freeze 0, single bucket request on Freeze wizard, and maxBytes=0 Unlimited", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)
  let bucketCalls = 0
  let failBuckets = true
  const bucketUrls: string[] = []

  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as {
      nodes: Array<Record<string, unknown>>
      [k: string]: unknown
    }
    body.nodes = body.nodes.map((n, i) =>
      i === 0 ? { ...n, maxBytes: 0, dataMaxSize: null } : n,
    )
    await route.fulfill({ status: 200, json: body })
  })
  await page.route("**/api/guardian/realms/*/data/freezes", (route) =>
    route.fulfill({
      status: 200,
      json: [
        {
          id: "freeze-realm-wide-1",
          realmId: "office",
          bucket: "",
          suspect: "",
          reason: "Realm hold",
          decoyBucket: "",
          status: "active",
          notAfter: null,
          reached: 1,
          publishedAt: "2026-12-01T00:00:00.000Z",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    }),
  )
  await page.route("**/api/guardian/realms/*/data/buckets", (route) => {
    bucketUrls.push(new URL(route.request().url()).pathname)
    bucketCalls += 1
    if (failBuckets) {
      return route.fulfill({ status: 500, json: { message: "Buckets API down" } })
    }
    return route.fulfill({ status: 200, json: [{ id: "b1", realmId: "office", name: "alpha", wormLocked: false }] })
  })

  await page.goto("/data")
  // maxBytes: 0 renders "Unlimited" rather than "0 B" (in the desktop table, or the node sheet on mobile)
  if (isMobile(page)) {
    await page.getByRole("list", { name: "Storage nodes" }).getByRole("button").first().click()
    await expect(page.getByRole("dialog").getByText("Unlimited")).toBeVisible()
    await page.keyboard.press("Escape")
  } else {
    await expect(page.getByRole("table").getByText("Unlimited")).toBeVisible()
  }

  // Select office cluster -> bucket tile enters error state (not silently "ready")
  const strip = page.getByRole("region", { name: "Storage cluster cards" })
  await strip.getByRole("button", { name: /\boffice\b/i }).click()
  await expect(page.getByText("Buckets API down")).toBeVisible()

  // Refresh refetches buckets for active cluster realm; realm-wide WORM freeze yields 0 WORM-locked
  const beforeRefresh = bucketCalls
  failBuckets = false
  await page.getByRole("button", { name: "Refresh storage overview" }).click()
  await expect.poll(() => bucketCalls).toBeGreaterThan(beforeRefresh)
  await expect(page.getByText("Buckets API down")).toHaveCount(0)
  await expect(page.getByText(/0 WORM-locked/)).toBeVisible()

  // Fresh load in all-realms view: opening Freeze wizard fetches only 1 target realm's buckets, not N
  bucketUrls.length = 0
  await page.goto("/data")
  await page.getByRole("button", { name: "Apply hold or freeze" }).click()
  await expect(dialog(page, /Apply.*freeze/i)).toBeVisible()
  await expect.poll(() => bucketUrls.length).toBeGreaterThan(0)
  const requestedRealms = new Set(bucketUrls.map((u) => u.split("/")[4]))
  expect(requestedRealms.size).toBe(1)
})

test("RegisterBucketWizard and DataPolicyWizard show calm loading/unavailable state when cluster is pending or 500", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)

  let releaseCluster: (() => void) | null = null
  const clusterGate = new Promise<void>((resolve) => {
    releaseCluster = resolve
  })
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    await clusterGate
    await route.fulfill({ status: 500, json: { message: "Cluster API down" } })
  })

  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const rb = dialog(page, "Register bucket")
  await rb.getByLabel("Bucket name").fill("r2-pending-bucket")
  await rb.getByRole("button", { name: "Next" }).click()
  await rb.getByRole("button", { name: "Next" }).click()
  // Pending cluster must show calm loading skeleton, not "Matches 0 of 0 storage nodes"
  await expect(rb.getByRole("status").filter({ hasText: "Loading storage node topology" })).toBeVisible()
  await expect(rb.getByText(/Matches 0 of 0/)).toHaveCount(0)

  releaseCluster!()
  await expect(rb.getByText(/Storage node topology unavailable/)).toBeVisible()
  await expect(rb.getByText(/Matches 0 of 0/)).toHaveCount(0)
  await rb.getByRole("button", { name: "Next" }).click()
  await expect(rb.getByText("Unavailable")).toBeVisible()
  await expect(rb.getByText(/No RS \(0 eligible nodes\)/)).toHaveCount(0)
  await rb.getByRole("button", { name: "Cancel" }).click()

  // DataPolicyWizard also shows calm unavailable state (not "Matches 0 of 0") on 500 cluster
  await page.goto("/data/policies?realm=office")
  await page.getByRole("button", { name: /Edit default policy|Configure default policy/ }).click()
  const dp = dialog(page, /Access policy|default policy|policy/i)
  await dp.getByRole("button", { name: "Next" }).click()
  await dp.getByRole("button", { name: "Next" }).click()
  await expect(dp.getByText(/Storage node topology unavailable/)).toBeVisible()
  await expect(dp.getByText(/Matches 0 of 0/)).toHaveCount(0)
})

test("DataExplorer shows Loading while cluster is pending and S3ExplorerPanel shows Unavailable on registeredBucketsError", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)
  let releaseCluster: (() => void) | null = null
  const clusterGate = new Promise<void>((resolve) => {
    releaseCluster = resolve
  })
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    await clusterGate
    await route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/buckets", (route) =>
    route.fulfill({ status: 500, json: { message: "Buckets unavailable" } }),
  )

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText(/Loading storage cluster/i)).toBeVisible()
  await expect(page.getByText("No storage nodes in this realm")).toHaveCount(0)
  releaseCluster!()

  // ws-ops-01 auto-connects with saved credentials; Key epoch must show "Unavailable" (not "Unregistered")
  await expect(page.getByText(/Key epoch:\s*Unavailable/)).toBeVisible()
  await expect(page.getByText(/Key epoch:\s*Unregistered/)).toHaveCount(0)
})

test("DataOverview handles all-Unlimited cluster quota, isolates active cluster Buckets tile from ConnectS3Sheet errors, uses Loading skeleton in wizard, and passes S3 Callout contrast", async ({
  page,
  expectAccessible,
}) => {
  await asRole(page, "admin")
  await page.emulateMedia({ colorScheme: "light" })
  expectRefusal(page, 500)

  // 1. All office nodes have maxBytes: 0, dataMaxSize: null, availableBytes: null, storedBytes > 0.
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as {
      nodes: Array<Record<string, unknown>>
      metrics: Record<string, unknown>
      [k: string]: unknown
    }
    body.nodes = body.nodes.map((n) =>
      n.realmId === "office"
        ? {
            ...n,
            maxBytes: 0,
            dataMaxSize: null,
            availableBytes: null,
            storedBytes: 1024 * 1024,
          }
        : n,
    )
    if (body.metrics) {
      body.metrics = { ...body.metrics, availableBytes: null, maxBytes: 0 }
    }
    await route.fulfill({ status: 200, json: body })
  })
  // 2. office buckets succeed (200), field buckets fail (500).
  await page.route("**/api/guardian/realms/*/data/buckets", (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname.includes("/realms/office/")) {
      return route.fulfill({
        status: 200,
        json: [
          {
            id: "b-office-1",
            realmId: "office",
            name: "alpha",
            wormLocked: false,
            residencyRealms: ["office"],
            residencyTaints: [],
            keyEpoch: 1,
          },
        ],
      })
    }
    return route.fulfill({ status: 500, json: { message: "Field buckets API down" } })
  })

  await page.goto("/data")
  const strip = page.getByRole("region", { name: "Storage cluster cards" })
  const officeCard = strip.getByRole("button", { name: /\boffice\b/i })
  await expect(officeCard).toContainText("Unlimited")
  await expect(officeCard).not.toContainText("/ 0 B")

  if (isMobile(page)) {
    const nodeList = page.getByRole("list", { name: "Storage nodes" })
    await expect(nodeList.getByRole("listitem").filter({ hasText: "ws-ops-01" })).toContainText("Unlimited")
  }

  // Selecting office shows Unlimited in Storage tile (never "of 0 B").
  await officeCard.click()
  const tiles = page.getByRole("region", { name: "Data posture" })
  await expect(tiles).toContainText("Unlimited")
  await expect(tiles).not.toContainText("of 0 B")
  await expect(tiles).toContainText("1")
  await expect(tiles).not.toContainText("Field buckets API down")

  // Opening ws-ops-01 -> External S3 client keeps Buckets tile ready with office's count (isolated from field 500).
  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]").first()
  await expect(sheet).toBeVisible()
  const fieldBucketsFailed = page.waitForResponse(
    (r) => new URL(r.url()).pathname.includes("/data/buckets") && r.status() === 500,
  )
  await sheet.getByRole("button", { name: "External S3 client" }).click()
  await fieldBucketsFailed
  await expect(
    page
      .locator("[data-slot=sheet-content]")
      .filter({ hasText: "Browse, upload, and manage objects directly inside Guardian" }),
  ).toBeVisible()
  const tilesWhileOpen = page.locator('[aria-label="Data posture"]')
  await expect(tilesWhileOpen).not.toContainText("Field buckets API down")
  const bucketsTile = tilesWhileOpen.locator('[role="group"][aria-label^="Buckets"]')
  await expect(bucketsTile.locator(".tabular-nums").first()).toHaveText("1")
  await expect(bucketsTile).toContainText("0 WORM-locked")

  await page.unroute("**/api/guardian/data/cluster*")
  await page.unroute("**/api/guardian/realms/*/data/buckets")

  // 3. RegisterBucketWizard pending cluster renders <Loading> skeleton ("Loading storage node topology").
  let releaseCluster: (() => void) | null = null
  const clusterGate = new Promise<void>((resolve) => {
    releaseCluster = resolve
  })
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    await clusterGate
    await route.continue()
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const rb = dialog(page, "Register bucket")
  await rb.getByLabel("Bucket name").fill("r3-skeleton-bucket")
  await rb.getByRole("button", { name: "Next" }).click()
  await rb.getByRole("button", { name: "Next" }).click()
  const topologyLoading = rb.getByRole("status").filter({ hasText: "Loading storage node topology" })
  await expect(topologyLoading).toBeVisible()
  await expect(topologyLoading.locator('[data-slot="skeleton"]').first()).toBeVisible()
  releaseCluster!()
  await rb.getByRole("button", { name: "Cancel" }).click()
  await page.unroute("**/api/guardian/data/cluster*")

  // 4. /data/explorer?realm=office in light mode with single-node bucket Callout passes axe color-contrast.
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as {
      nodes: Array<Record<string, unknown>>
      [k: string]: unknown
    }
    body.nodes = body.nodes.filter((n) => n.realmId !== "office" || n.id === "n-ws-ops-01")
    await route.fulfill({ status: 200, json: body })
  })
  await page.route("**/api/guardian/realms/office/data/acls", async (route) => {
    await route.fulfill({
      status: 200,
      json: [
        {
          id: "acl-office-r4-single",
          realmId: "office",
          bucket: "",
          name: "Office residency default",
          status: "active",
          taintsRedacted: false,
          spec: {
            id: "acl-office-r4-single",
            bucket: "",
            defaultDeny: true,
            rules: [],
            residencyRealms: ["office"],
            residencyTaints: [],
          },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    })
  })
  await page.goto("/data/explorer?realm=office")
  const placementSummary = page.getByRole("region", { name: "Bucket placement summary" })
  await expect(placementSummary).toBeVisible()
  await expect(placementSummary).toContainText("Key epoch:")
  await expect(placementSummary).toContainText("Single eligible node")
  await expect(placementSummary).toContainText("RS(1, 0)")
  await expectAccessible('[aria-label="Bucket placement summary"]')

  // 5. /data/explorer?realm=office tone="warn" single-zone Callout passes axe color-contrast.
  await page.unroute("**/api/guardian/data/cluster*")
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as {
      nodes: Array<Record<string, unknown>>
      [k: string]: unknown
    }
    const base = body.nodes.find((n) => n.id === "n-ws-ops-01")
    if (base) {
      body.nodes = [
        ...body.nodes.filter((n) => n.realmId !== "office"),
        { ...base, id: "n-ws-ops-01", online: true, dataZone: "zone-a" },
        { ...base, id: "n-ws-ops-02-z", name: "ws-ops-02-z", online: true, dataZone: "zone-a" },
      ]
    }
    await route.fulfill({ status: 200, json: body })
  })
  await page.goto("/data/explorer?realm=office")
  const warnSummary = page.getByRole("region", { name: "Bucket placement summary" })
  await expect(warnSummary).toBeVisible()
  await expect(warnSummary).toContainText("All eligible nodes sit in a single zone.")
  await expectAccessible('[aria-label="Bucket placement summary"]')
  await page.unroute("**/api/guardian/data/cluster*")
  await page.unroute("**/api/guardian/realms/office/data/acls")
})

test("DataOverview handles mixed-quota cluster tile, live-first maxBytes precedence, and focused mobile row contrast", async ({
  page,
  expectAccessible,
}) => {
  await asRole(page, "admin")
  await page.emulateMedia({ colorScheme: "light" })

  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as {
      nodes: Array<Record<string, unknown>>
      metrics: Record<string, unknown>
      [k: string]: unknown
    }
    let officeIdx = 0
    body.nodes = body.nodes.map((n) => {
      if (n.realmId !== "office") return n
      officeIdx += 1
      if (officeIdx === 1) {
        return {
          ...n,
          maxBytes: 0,
          dataMaxSize: null,
          availableBytes: null,
          storedBytes: 1024 * 1024,
        }
      }
      return {
        ...n,
        maxBytes: 536_870_912_000,
        dataMaxSize: "1 TB",
        availableBytes: 268_435_456_000,
        storedBytes: 2048,
      }
    })
    await route.fulfill({ status: 200, json: body })
  })

  await page.goto("/data")
  const strip = page.getByRole("region", { name: "Storage cluster cards" })
  const officeCard = strip.getByRole("button", { name: /\boffice\b/i })
  await expect(officeCard).toContainText("Unlimited")
  await officeCard.click()

  const tiles = page.getByRole("region", { name: "Data posture" })
  const storageTile = tiles.getByRole("group", { name: /Stored bytes/i })
  await expect(storageTile).toContainText("Unlimited")
  await expect(storageTile).not.toContainText("available")

  if (isMobile(page)) {
    const nodeList = page.getByRole("list", { name: "Storage nodes" })
    const secondRow = nodeList.getByRole("listitem").filter({ hasNotText: "Unlimited" }).first()
    await expect(secondRow).toContainText("500 GB (1 TB)")
    const rowBtn = secondRow.getByRole("button")
    await page.keyboard.press("Tab")
    await rowBtn.focus()
    await expect.poll(() => rowBtn.evaluate((el) => el.matches(":focus-visible"))).toBe(true)
    const { rowBg, cardBg } = await rowBtn.evaluate((el) => {
      let card: Element | null = el.closest('[data-slot="card"]') ?? el.parentElement
      let bg = card ? getComputedStyle(card).backgroundColor : "rgba(0, 0, 0, 0)"
      while (card && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) {
        card = card.parentElement
        bg = card ? getComputedStyle(card).backgroundColor : "rgba(0, 0, 0, 0)"
      }
      return { rowBg: getComputedStyle(el).backgroundColor, cardBg: bg }
    })
    expect(rowBg).not.toBe("rgba(0, 0, 0, 0)")
    expect(rowBg).not.toBe(cardBg)
    await expectAccessible('[aria-label="Storage nodes"]')
  }
})

test("Round 7: ConnectNodeS3Dialog and StorageNodeSheet retain focus while submitting or clearing", async ({ page }) => {
  await asRole(page, "admin")

  // 1. StorageNodeSheet: Save sealed key and Confirm clear key stay focused while pending.
  let releasePut: (() => void) | null = null
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve
  })
  let releaseDel: (() => void) | null = null
  const delGate = new Promise<void>((resolve) => {
    releaseDel = resolve
  })
  let putCount = 0
  let delCount = 0
  await page.route("**/api/guardian/realms/office/data/nodes/n-ws-ops-01/s3-credentials", async (route) => {
    if (route.request().method() === "PUT") {
      putCount += 1
      await putGate
      return route.fulfill({
        json: { nodeId: "n-ws-ops-01", dataS3AccessKeyId: "VNROUND7KEY", hasSavedS3Credentials: true },
      })
    }
    if (route.request().method() === "DELETE") {
      delCount += 1
      await delGate
      return route.fulfill({
        json: { nodeId: "n-ws-ops-01", dataS3AccessKeyId: null, hasSavedS3Credentials: false },
      })
    }
    return route.continue()
  })

  await page.goto("/data")
  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("button", { name: "Replace S3 key" }).click()
  await sheet.getByLabel("Access key ID").fill("VNROUND7KEY")
  await sheet.getByLabel("Secret access key").fill("round7-secret-value")
  const saveKeyBtn = sheet.getByRole("button", { name: "Save sealed key" })
  await saveKeyBtn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const savingKeyBtn = sheet.getByRole("button", { name: "Saving…" })
  await expect(savingKeyBtn).toBeDisabled()
  await expect(savingKeyBtn).toBeFocused()
  await expect(savingKeyBtn).toHaveAttribute("aria-disabled", "true")
  const sheetCancelSave = sheet.getByRole("button", { name: "Cancel" })
  await expect(sheetCancelSave).toBeDisabled()
  await expect(sheetCancelSave).toHaveAttribute("aria-disabled", "true")
  await sheetCancelSave.evaluate((el) => (el as HTMLButtonElement).click())
  await expect(savingKeyBtn).toBeVisible()
  await expect.poll(() => putCount).toBe(1)
  releasePut!()
  await expect(sheet.getByRole("button", { name: "Clear saved key" })).toBeVisible()
  expect(putCount).toBe(1)

  await sheet.getByRole("button", { name: "Clear saved key" }).click()
  const confirmClearBtn = sheet.getByRole("button", { name: "Confirm clear key" })
  await confirmClearBtn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const clearingSheetBtn = sheet.getByRole("button", { name: "Clearing…" })
  await expect(clearingSheetBtn).toBeDisabled()
  await expect(clearingSheetBtn).toBeFocused()
  await expect(clearingSheetBtn).toHaveAttribute("aria-disabled", "true")
  await expect(clearingSheetBtn.locator('[data-slot="spinner"], svg.animate-spin')).toBeVisible()
  const sheetCancelClear = sheet.getByRole("button", { name: "Cancel" })
  await expect(sheetCancelClear).toBeDisabled()
  await expect(sheetCancelClear).toHaveAttribute("aria-disabled", "true")
  await sheetCancelClear.evaluate((el) => (el as HTMLButtonElement).click())
  await expect(clearingSheetBtn).toBeVisible()
  await expect.poll(() => delCount).toBe(1)
  releaseDel!()
  await expect(sheet.getByRole("button", { name: "Replace S3 key" })).toBeVisible()
  expect(delCount).toBe(1)
  await page.unroute("**/api/guardian/realms/office/data/nodes/n-ws-ops-01/s3-credentials")

  // 2. ConnectNodeS3Dialog: Connect and save and Clear saved key stay focused while pending.
  let openCount = 0
  let releaseOpen: (() => void) | null = null
  const openGate = new Promise<void>((resolve) => {
    releaseOpen = resolve
  })
  let holdManageOpen = false
  let releaseManageOpen: (() => void) | null = null
  const manageOpenGate = new Promise<void>((resolve) => {
    releaseManageOpen = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { nodeId?: string } | null
      if (body?.nodeId === "n-ws-ops-02") {
        openCount += 1
        if (holdManageOpen) {
          await manageOpenGate
        } else {
          await openGate
        }
      }
    }
    return route.continue()
  })
  let dlgDelCount = 0
  let releaseDlgDel: (() => void) | null = null
  const dlgDelGate = new Promise<void>((resolve) => {
    releaseDlgDel = resolve
  })
  await page.route("**/api/guardian/realms/office/data/nodes/n-ws-ops-02/s3-credentials", async (route) => {
    if (route.request().method() === "DELETE") {
      dlgDelCount += 1
      await dlgDelGate
    }
    return route.continue()
  })
  let holdClusterRefetch = false
  let clusterRefetchHits = 0
  let releaseClusterRefetch: (() => void) | null = null
  const clusterRefetchGate = new Promise<void>((resolve) => {
    releaseClusterRefetch = resolve
  })
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    if (route.request().method() === "GET" && holdClusterRefetch) {
      clusterRefetchHits += 1
      const res = await route.fetch()
      await clusterRefetchGate
      return route.fulfill({ response: res })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02" })
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const conn = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await conn.getByLabel("Access key ID").fill("VN00TESTKEY1234567890")
  await conn.getByLabel("Secret access key").fill("test-secret-do-not-echo")
  await conn.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  const connectSubmit = conn.getByRole("button", { name: "Connect and save" })
  await connectSubmit.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const connectingBtn = conn.getByRole("button", { name: "Connecting…" })
  await expect(connectingBtn).toBeDisabled()
  await expect(connectingBtn).toBeFocused()
  await expect(connectingBtn).toHaveAttribute("aria-disabled", "true")
  await expect.poll(() => openCount).toBe(1)
  releaseOpen!()
  await expect(conn).toBeHidden()
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  expect(openCount).toBe(1)

  await page.getByRole("button", { name: "Manage key" }).click()
  const manage = dialog(page, "Connect to ws-ops-02 S3 gateway")
  holdManageOpen = true
  const formClearBtn = manage.getByRole("button", { name: "Clear saved key" })
  await expect(formClearBtn).toBeVisible()
  await manage.getByLabel("Secret access key").fill("test-secret-do-not-echo")
  await manage.getByRole("button", { name: "Connect for session" }).click()
  const manageConnectingBtn = manage.getByRole("button", { name: "Connecting…" })
  await expect(manageConnectingBtn).toBeDisabled()
  await expect(formClearBtn).toBeDisabled()
  await expect(formClearBtn).toHaveAttribute("aria-disabled", "true")
  await formClearBtn.evaluate((el) => (el as HTMLButtonElement).click())
  await expect(manage).not.toContainText("Deletes the sealed S3 keypair stored for ws-ops-02 in Postgres.")
  await expect(manageConnectingBtn).toBeVisible()
  await expect.poll(() => openCount).toBe(2)
  releaseManageOpen!()
  holdManageOpen = false
  await expect(manage).toBeHidden()
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Manage key" }).click()
  await manage.getByRole("button", { name: "Clear saved key" }).click()
  const dlgClearBtn = manage.getByRole("button", { name: "Clear saved key" })
  await dlgClearBtn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const clearingDlgBtn = manage.getByRole("button", { name: "Clearing…" })
  await expect(clearingDlgBtn).toBeDisabled()
  await expect(clearingDlgBtn).toBeFocused()
  await expect(clearingDlgBtn).toHaveAttribute("aria-disabled", "true")
  await expect(clearingDlgBtn.locator('[data-slot="spinner"], svg.animate-spin')).toBeVisible()
  const dlgBackBtn = manage.getByRole("button", { name: "Back" })
  await expect(dlgBackBtn).toBeDisabled()
  await expect(dlgBackBtn).toHaveAttribute("aria-disabled", "true")
  await dlgBackBtn.evaluate((el) => (el as HTMLButtonElement).click())
  await page.keyboard.press("Escape")
  await expect(manage).toBeVisible()
  await expect(clearingDlgBtn).toBeVisible()
  await expect.poll(() => dlgDelCount).toBe(1)
  holdClusterRefetch = true
  releaseDlgDel!()
  await expect(manage).toBeHidden()
  expect(dlgDelCount).toBe(1)
  await expect.poll(() => clusterRefetchHits).toBeGreaterThanOrEqual(1)
  expect(openCount).toBe(2)
  releaseClusterRefetch!()
  await expect(page.getByRole("button", { name: "Reconnect saved key" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Connect with S3 key" }).first()).toBeVisible()
  expect(openCount).toBe(2)
})

test("Round 9: disconnect after save skips auto-reconnect, and double-click Reconnect/Load more fires once", async ({ page }) => {
  await asRole(page, "admin")

  // 1. Connect ws-ops-02 (starts with hasSavedS3Credentials: false) using save: true, then Disconnect.
  //    Zero POST /s3/sessions should fire after Disconnect even though the node now has a saved key.
  let openCount = 0
  let releaseReconnect: (() => void) | null = null
  const reconnectGate = new Promise<void>((resolve) => {
    releaseReconnect = resolve
  })
  let holdReconnect = false
  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { nodeId?: string } | null
      if (body?.nodeId === "n-ws-ops-02") {
        openCount += 1
        if (holdReconnect) await reconnectGate
      }
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02" })
  await page.getByRole("button", { name: "Connect with S3 key" }).first().click()
  const conn = dialog(page, "Connect to ws-ops-02 S3 gateway")
  await conn.getByLabel("Access key ID").fill("VN00R9KEY1234567890")
  await conn.getByLabel("Secret access key").fill("r9-secret-do-not-echo")
  await conn.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await conn.getByRole("button", { name: "Connect and save" }).click()
  await expect(conn).toBeHidden()
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  expect(openCount).toBe(1)

  // Wait until cluster refetch has updated ws-ops-02 option label to include "Key saved".
  await expect(page.getByLabel("Node", { exact: true }).locator("option", { hasText: /ws-ops-02.*Key saved/ })).toHaveCount(1)

  await page.getByRole("button", { name: "Disconnect" }).click()
  await expect(page.getByRole("button", { name: "Reconnect saved key" })).toBeVisible()
  // Allow React effects/microtasks to flush before asserting no auto-connect fired.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0)))))
  expect(openCount).toBe(1)

  // 2. Synchronous double-click on Reconnect saved key fires exactly 1 POST /s3/sessions.
  let loadMoreHits = 0
  let releaseLoadMore: (() => void) | null = null
  const loadMoreGate = new Promise<void>((resolve) => {
    releaseLoadMore = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/classified-intel/objects*", async (route) => {
    const u = new URL(route.request().url())
    const token = u.searchParams.get("continuationToken")
    if (token === "tok-r9-2") {
      loadMoreHits += 1
      await loadMoreGate
      return route.fulfill({
        json: {
          name: "classified-intel",
          prefix: "",
          delimiter: "/",
          keyCount: 1,
          maxKeys: 1,
          isTruncated: false,
          nextContinuationToken: null,
          contents: [
            { key: "r9-page2.txt", lastModified: null, etag: null, size: 24, storageClass: "STANDARD" },
          ],
          commonPrefixes: [],
        },
      })
    }
    return route.fulfill({
      json: {
        name: "classified-intel",
        prefix: "",
        delimiter: "/",
        keyCount: 1,
        maxKeys: 1,
        isTruncated: true,
        nextContinuationToken: "tok-r9-2",
        contents: [
          { key: "r9-page1.txt", lastModified: null, etag: null, size: 12, storageClass: "STANDARD" },
        ],
        commonPrefixes: [],
      },
    })
  })

  holdReconnect = true
  const reconnectBtn = page.getByRole("button", { name: "Reconnect saved key" })
  await reconnectBtn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  await expect(page.getByRole("button", { name: "Reconnecting…" })).toBeDisabled()
  await expect.poll(() => openCount).toBe(2)
  releaseReconnect!()
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  expect(openCount).toBe(2)

  // 3. Synchronous double-click on Load more fires exactly 1 continuation request.
  const objectList = isMobile(page) ? page.getByRole("list", { name: "S3 objects" }) : page.locator("table")
  await expect(objectList.getByText("r9-page1.txt")).toBeVisible()
  const loadMoreBtn = page.getByRole("button", { name: "Load more" })
  await loadMoreBtn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  await expect(page.getByRole("button", { name: "Loading…" })).toBeDisabled()
  await expect.poll(() => loadMoreHits).toBe(1)
  releaseLoadMore!()
  await expect(objectList.getByText("r9-page2.txt")).toBeVisible()
  expect(loadMoreHits).toBe(1)
})

test("Round 10: DeleteS3BucketDialog and DeleteS3ObjectDialog retain focus, show spinner, and guard cancel while deleting", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/explorer?realm=office&bucket=classified-intel")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  // 1. DeleteS3BucketDialog
  let delBucketCount = 0
  let releaseDelBucket: (() => void) | null = null
  const delBucketGate = new Promise<void>((resolve) => {
    releaseDelBucket = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/decoy-trap", async (route) => {
    if (route.request().method() === "DELETE") {
      delBucketCount += 1
      await delBucketGate
    }
    return route.continue()
  })

  const syncStrip = page.locator("div").filter({ hasText: "Bucket sync:" }).first()
  await syncStrip.locator("span").filter({ hasText: "decoy-trap" }).getByRole("button", { name: "Create" }).click()
  await expect(syncStrip.locator("span").filter({ hasText: "decoy-trap" })).toHaveCount(0)
  await page.getByLabel("Select physical S3 bucket").selectOption("decoy-trap")
  await page.getByRole("region", { name: "Bucket placement summary" }).getByRole("button", { name: "Delete bucket" }).click()
  const delBucketDlg = dialog(page, "Delete bucket decoy-trap?")
  await delBucketDlg.getByRole("button", { name: "Delete bucket" }).evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const deletingBucketBtn = delBucketDlg.getByRole("button", { name: "Deleting…" })
  await expect(deletingBucketBtn).toBeDisabled()
  await expect(deletingBucketBtn).toHaveAttribute("aria-disabled", "true")
  await expect(deletingBucketBtn).toBeFocused()
  await expect(deletingBucketBtn.locator('[data-slot="spinner"]')).toBeVisible()
  const bucketCancelBtn = delBucketDlg.getByRole("button", { name: "Cancel" })
  await expect(bucketCancelBtn).toBeDisabled()
  await expect(bucketCancelBtn).toHaveAttribute("aria-disabled", "true")
  await bucketCancelBtn.evaluate((el) => (el as HTMLButtonElement).click())
  await page.keyboard.press("Escape")
  await expect(delBucketDlg).toBeVisible()
  await expect.poll(() => delBucketCount).toBe(1)
  releaseDelBucket!()
  await expect(delBucketDlg).toBeHidden()
  expect(delBucketCount).toBe(1)

  // 2. DeleteS3ObjectDialog
  let delObjectCount = 0
  let releaseDelObject: (() => void) | null = null
  const delObjectGate = new Promise<void>((resolve) => {
    releaseDelObject = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/classified-intel/object*", async (route) => {
    if (route.request().method() === "DELETE") {
      delObjectCount += 1
      await delObjectGate
    }
    return route.continue()
  })

  await page.getByLabel("Select physical S3 bucket").selectOption("classified-intel")
  const objectList = isMobile(page) ? page.getByRole("list", { name: "S3 objects" }) : page.locator("table")
  await uploadS3File(page, {
    name: "r10-del.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("round 10 delete focus test", "utf8"),
  })
  await expect(objectList.getByText("r10-del.txt")).toBeVisible()
  if (isMobile(page)) {
    await objectList.getByRole("button", { name: /r10-del\.txt/ }).click()
    await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete object" }).click()
  } else {
    await objectList.getByRole("button", { name: "Delete r10-del.txt" }).click()
  }
  const delObjectDlg = dialog(page, "Delete r10-del.txt?")
  await delObjectDlg.getByRole("button", { name: "Delete object" }).evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const deletingObjectBtn = delObjectDlg.getByRole("button", { name: "Deleting…" })
  await expect(deletingObjectBtn).toBeDisabled()
  await expect(deletingObjectBtn).toHaveAttribute("aria-disabled", "true")
  await expect(deletingObjectBtn).toBeFocused()
  await expect(deletingObjectBtn.locator('[data-slot="spinner"]')).toBeVisible()
  const objectCancelBtn = delObjectDlg.getByRole("button", { name: "Cancel" })
  await expect(objectCancelBtn).toBeDisabled()
  await expect(objectCancelBtn).toHaveAttribute("aria-disabled", "true")
  await objectCancelBtn.evaluate((el) => (el as HTMLButtonElement).click())
  await page.keyboard.press("Escape")
  await expect(delObjectDlg).toBeVisible()
  await expect.poll(() => delObjectCount).toBe(1)
  releaseDelObject!()
  await expect(delObjectDlg).toBeHidden()
  expect(delObjectCount).toBe(1)
  await expect(objectList.getByText("r10-del.txt")).toHaveCount(0)
})

test("Round 11: missingOnNode Create button guards synchronous double-click and ConfirmS3DeleteDialog ignores stale settlement after cross-node retarget unmount", async ({ page }) => {
  await asRole(page, "admin")

  // 1. Synchronous double-click on missingOnNode Create fires exactly 1 POST .../buckets.
  let createBucketPosts = 0
  let releaseCreateBucket: (() => void) | null = null
  const createBucketGate = new Promise<void>((resolve) => {
    releaseCreateBucket = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "POST") {
      createBucketPosts += 1
      await createBucketGate
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office&bucket=classified-intel")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  const syncStrip = page.locator("div").filter({ hasText: "Bucket sync:" }).first()
  const createBtn = syncStrip.locator("span").filter({ hasText: "decoy-trap" }).getByRole("button", { name: "Create" })
  await expect(createBtn).toBeVisible()
  await createBtn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  await expect.poll(() => createBucketPosts).toBe(1)
  releaseCreateBucket!()
  await expect(syncStrip.locator("span").filter({ hasText: "decoy-trap" })).toHaveCount(0)
  expect(createBucketPosts).toBe(1)
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions/*/buckets")

  // 2. Cross-node retargeting unmount mid-DELETE (bucket and object): stale settlement must NOT flash or close ws-ops-02 dialog/state.
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeBHasKey = true
  let sessSeq = 0
  let releaseStaleBucketDel: (() => void) | null = null
  let staleBucketDelGate = new Promise<void>((resolve) => {
    releaseStaleBucketDel = resolve
  })
  let releaseStaleObjDel: (() => void) | null = null
  let staleObjDelGate = new Promise<void>((resolve) => {
    releaseStaleObjDel = resolve
  })

  await page.route("**/api/guardian/realms/office/data/s3/sessions", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    sessSeq += 1
    const body = route.request().postDataJSON() as { nodeId: string }
    const isB = body.nodeId === "n-ws-ops-02"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: `sess-r11-${isB ? "b" : "a"}-${sessSeq}`,
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: isB ? "anchor1r11b0000000000000000000000000000000000000000" : "anchor1r11a0000000000000000000000000000000000000000",
        targetAddr: isB ? "[fd32::2]:9000" : "[fd32::1]:9000",
        accessKeyId: isB ? "VNR11BKEY0002" : "VNR11AKEY0001",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) => {
    const isB = route.request().url().includes("sess-r11-b-")
    return route.fulfill({
      json: [
        {
          name: isB ? "bucket-b" : "bucket-a",
          creationDate: "2026-12-01T00:00:00.000Z",
          registered: false,
          bucketId: null,
        },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) => {
    const isB = route.request().url().includes("sess-r11-b-")
    return route.fulfill({
      json: {
        commonPrefixes: [],
        contents: [
          { key: isB ? "obj-b.txt" : "obj-a.txt", size: 12, etag: '"e1"', lastModified: "2026-12-01T00:00:00.000Z" },
        ],
        isTruncated: false,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object/head*", (route) => {
    const isB = route.request().url().includes("sess-r11-b-")
    return route.fulfill({
      json: {
        bucket: isB ? "bucket-b" : "bucket-a",
        key: isB ? "obj-b.txt" : "obj-a.txt",
        contentType: "text/plain",
        contentLength: 12,
        etag: '"e1"',
        lastModified: "2026-12-01T00:00:00.000Z",
        userMeta: {},
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    if (route.request().url().includes("sess-r11-a-")) {
      await staleBucketDelGate
    }
    return route.fulfill({ status: 204 })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    if (route.request().url().includes("sess-r11-a-")) {
      await staleObjDelGate
    }
    return route.fulfill({ status: 204 })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    const sid = route.request().url().split("/").pop() ?? ""
    return route.fulfill({ json: { sessionId: sid, closed: true } })
  })

  // 2a. Bucket DELETE unmount mid-flight.
  staleBucketDelGate = new Promise<void>((resolve) => {
    releaseStaleBucketDel = resolve
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("bucket-a")

  cluster.removeNodeA = true
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlgA = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlgA.getByLabel("Access key ID").fill("VNR11AKEY0001")
  await saveDlgA.getByLabel("Secret access key").fill("r11-a-secret-0123456789")
  await saveDlgA.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlgA.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlgA).toBeHidden()

  await page.getByRole("region", { name: "Bucket placement summary" }).getByRole("button", { name: "Delete bucket" }).click()
  const delBucketA = dialog(page, "Delete bucket bucket-a?")
  const staleBucketDelReq = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("sess-r11-a-") && r.url().endsWith("/buckets/bucket-a"),
  )
  await delBucketA.getByRole("button", { name: "Delete bucket" }).click()
  await staleBucketDelReq
  const staleBucketDelResp = page.waitForResponse(
    (r) => r.request().method() === "DELETE" && r.url().includes("sess-r11-a-") && r.url().endsWith("/buckets/bucket-a"),
  )

  cluster.releaseCluster()
  await expect(delBucketA).toBeHidden()
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("bucket-b")
  await page.getByRole("region", { name: "Bucket placement summary" }).getByRole("button", { name: "Delete bucket" }).click()
  const delBucketB = dialog(page, "Delete bucket bucket-b?")
  await expect(delBucketB).toBeVisible()

  releaseStaleBucketDel!()
  await settleResponse(page, staleBucketDelResp)
  await expect(delBucketB).toBeVisible()
  await expect(toast(page, "Deleted bucket bucket-a")).toHaveCount(0)

  // 2b. Object DELETE unmount mid-flight.
  cluster.removeNodeA = false
  staleObjDelGate = new Promise<void>((resolve) => {
    releaseStaleObjDel = resolve
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("bucket-a")

  cluster.removeNodeA = true
  cluster.holdCluster()
  await page.getByRole("button", { name: "Manage key" }).click()
  const saveDlgA2 = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await saveDlgA2.getByLabel("Access key ID").fill("VNR11AKEY0001")
  await saveDlgA2.getByLabel("Secret access key").fill("r11-a-secret-0123456789")
  await saveDlgA2.getByRole("checkbox", { name: "Save sealed S3 key on this storage node" }).check()
  await saveDlgA2.getByRole("button", { name: "Connect and save" }).click()
  await expect(saveDlgA2).toBeHidden()

  if (isMobile(page)) {
    await page.getByRole("button", { name: /^Open .*obj-a\.txt/ }).click()
    await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete object" }).click()
  } else {
    await page.getByRole("button", { name: "Delete obj-a.txt" }).click()
  }
  const delObjA = dialog(page, "Delete obj-a.txt?")
  const staleObjDelReq = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("sess-r11-a-") && r.url().includes("/object"),
  )
  await delObjA.getByRole("button", { name: "Delete object" }).click()
  await staleObjDelReq
  const staleObjDelResp = page.waitForResponse(
    (r) => r.request().method() === "DELETE" && r.url().includes("sess-r11-a-") && r.url().includes("/object"),
  )

  cluster.releaseCluster()
  await expect(delObjA).toBeHidden()
  await expect(page.getByLabel("Select physical S3 bucket")).toHaveValue("bucket-b")
  if (isMobile(page)) {
    await page.getByRole("button", { name: /^Open .*obj-b\.txt/ }).click()
    await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete object" }).click()
  } else {
    await page.getByRole("button", { name: "Delete obj-b.txt" }).click()
  }
  const delObjB = dialog(page, "Delete obj-b.txt?")
  await expect(delObjB).toBeVisible()

  releaseStaleObjDel!()
  await settleResponse(page, staleObjDelResp)
  await expect(delObjB).toBeVisible()
  await expect(toast(page, "Deleted obj-a.txt")).toHaveCount(0)
})

test("R12 W1/W5: ConnectNodeS3Dialog serializes clear and submit, uses plain SealService-free LabelWithInfo copy", async ({ page }) => {
  await asRole(page, "admin")
  let postCount = 0
  let delCount = 0
  let releasePost: (() => void) | null = null
  const postGate = new Promise<void>((resolve) => {
    releasePost = resolve
  })

  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId?: string; save?: boolean } | null
    if (body?.save) {
      postCount += 1
      await postGate
      return route.fulfill({
        status: 201,
        json: {
          sessionId: "sess-r12-w1",
          realmId: "office",
          nodeId: "n-ws-ops-01",
          anchorId: "anchor1r12w10000000000000000000000000000000000000000",
          targetAddr: "[fd32::1]:9000",
          accessKeyId: "VNR12W1KEY",
          expiresAt: "2026-12-30T00:00:00.000Z",
          saved: true,
        },
      })
    }
    return route.fulfill({
      status: 201,
      json: {
        sessionId: "sess-r12-w1-init",
        realmId: "office",
        nodeId: "n-ws-ops-01",
        anchorId: "anchor1r12w10000000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: "VNINITKEY",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] })
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() === "DELETE") {
      return route.fulfill({ json: { sessionId: "closed", closed: true } })
    }
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/nodes/n-ws-ops-01/s3-credentials", (route) => {
    if (route.request().method() === "DELETE") {
      delCount += 1
      return route.fulfill({
        json: { nodeId: "n-ws-ops-01", dataS3AccessKeyId: null, hasSavedS3Credentials: false },
      })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Manage key" }).click()
  const dlg = dialog(page, "Connect to ws-ops-01 S3 gateway")

  // W5: exact accessible name preserved, no inline SealService jargon
  const saveCb = dlg.getByRole("checkbox", { name: "Save sealed S3 key on this storage node", exact: true })
  await expect(saveCb).toBeVisible()
  await expect(dlg).not.toContainText("SealService")
  await expect(dlg.getByRole("button", { name: /About saving sealed S3 key/i })).toBeVisible()

  await dlg.getByLabel("Access key ID").fill("VNR12W1KEY")
  await dlg.getByLabel("Secret access key").fill("r12-secret-0123456789")
  await saveCb.check()

  // W1: same-tick Clear saved key click + form.requestSubmit() must NEVER run POST { save: true } and DELETE concurrently
  await dlg.evaluate((el) => {
    const form = el.querySelector("form")
    const clearBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Clear saved key")
    if (!form || !clearBtn) throw new Error("Missing form or Clear saved key button")
    clearBtn.click()
    form.requestSubmit()
  })
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  expect(postCount).toBe(0)
  // Now we should be in confirm-clear view; back out and verify reverse order (requestSubmit then click)
  await dlg.getByRole("button", { name: "Back" }).click()
  await dlg.getByLabel("Secret access key").fill("r12-secret-0123456789")
  await dlg.evaluate((el) => {
    const form = el.querySelector("form")
    const clearBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Clear saved key")
    if (!form || !clearBtn) throw new Error("Missing form or Clear saved key button")
    form.requestSubmit()
    clearBtn.click()
  })
  await expect.poll(() => postCount).toBe(1)
  expect(delCount).toBe(0)
  releasePost!()
  await expect(dlg).toBeHidden()
})

test("R12 W2: missingOnNode Create uses warn dot, shows Creating spinner on active pill, tooltip on sibling, and suppresses stale toast on session switch", async ({ page }) => {
  await asRole(page, "admin")
  let releaseCreate: (() => void) | null = null
  const createGate = new Promise<void>((resolve) => {
    releaseCreate = resolve
  })

  await page.route("**/api/guardian/realms/office/data/buckets", (route) => {
    if (route.request().method() !== "GET") return route.continue()
    return route.fulfill({
      json: [
        { id: "rb-1", realmId: "office", name: "missing-alpha", description: null, resilienceNote: null, hasAcl: false, aclDefaultDeny: false, wormLocked: false, activeFreezes: 0, canaryEnabled: false, lastKeyEpoch: 1, ops24h: 0, refused24h: 0 },
        { id: "rb-2", realmId: "office", name: "missing-beta", description: null, resilienceNote: null, hasAcl: false, aclDefaultDeny: false, wormLocked: false, activeFreezes: 0, canaryEnabled: false, lastKeyEpoch: 1, ops24h: 0, refused24h: 0 },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: [] })
    }
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { name?: string }
      await createGate
      return route.fulfill({ status: 201, json: { name: body.name, created: true } })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  const syncBar = page.locator("div").filter({ hasText: /^Bucket sync:/ }).first()
  await expect(syncBar).toBeVisible()
  // Warn dot (not ok accent fill)
  const dot = syncBar.locator("span[aria-hidden]").first()
  await expect(dot).toHaveClass(/bg-destructive\/60/)

  const createButtons = syncBar.getByRole("button", { name: "Create", exact: true })
  await expect(createButtons).toHaveCount(2)
  await createButtons.first().click()

  // Active button shows Creating…, sibling is disabled & focusable with tooltip reason
  await expect(syncBar.getByRole("button", { name: "Creating…" })).toBeVisible()
  const sibling = syncBar.getByRole("button", { name: "Create", exact: true })
  await expect(sibling).toBeDisabled()
  await expect(sibling).toHaveAttribute("aria-disabled", "true")
  await sibling.hover()
  await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Another bucket is being created.")

  // Disconnect/switch session before create resolves -> stale toast must be suppressed
  const createResp = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().includes("/s3/sessions/") && r.url().endsWith("/buckets"),
  )
  await page.getByRole("button", { name: "Disconnect" }).click()
  releaseCreate!()
  await settleResponse(page, createResp)
  await expect(toast(page, "Created physical bucket missing-alpha")).toHaveCount(0)
})

test("R12 W3/F7: S3 dialog/sheet snapshots ignore bucket-list refetch drops and usePutS3Object invalidates original bucket", async ({ page }) => {
  await asRole(page, "admin")
  let dropBucketA = false
  let putCalls = 0
  let releasePut: (() => void) | null = null
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve
  })
  let bucketAListCalls = 0

  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) => {
    if (route.request().method() !== "GET") return route.continue()
    const items = dropBucketA
      ? [{ name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" }]
      : [
          { name: "bucket-a", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "ba" },
          { name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" },
        ]
    return route.fulfill({ json: items })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) => {
    const url = route.request().url()
    if (url.includes("/bucket-a/objects")) {
      bucketAListCalls += 1
      return route.fulfill({
        json: {
          name: "bucket-a",
          prefix: "",
          delimiter: "/",
          keyCount: 1,
          maxKeys: 1000,
          isTruncated: false,
          nextContinuationToken: null,
          contents: [{ key: "alpha.txt", size: 12, etag: "ea", lastModified: "2026-09-20T00:00:00.000Z", storageClass: "STANDARD" }],
          commonPrefixes: [],
        },
      })
    }
    return route.fulfill({
      json: {
        name: "bucket-b",
        prefix: "",
        delimiter: "/",
        keyCount: 1,
        maxKeys: 1000,
        isTruncated: false,
        nextContinuationToken: null,
        contents: [{ key: "beta.txt", size: 12, etag: "eb", lastModified: "2026-09-20T00:00:00.000Z", storageClass: "STANDARD" }],
        commonPrefixes: [],
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object/head*", (route) => {
    const url = route.request().url()
    const b = url.includes("/bucket-a/") ? "bucket-a" : "bucket-b"
    const k = new URL(url).searchParams.get("key") ?? ""
    return route.fulfill({
      json: { bucket: b, key: k, contentType: "text/plain", contentLength: 12, etag: "e1", lastModified: "2026-09-20T00:00:00.000Z", userMeta: {} },
    })
  })
  let deletedUrl = ""
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object?*", async (route) => {
    if (route.request().method() === "DELETE") {
      deletedUrl = route.request().url()
      return route.fulfill({ json: { bucket: "bucket-a", key: "alpha.txt", deleted: true } })
    }
    if (route.request().method() === "PUT") {
      putCalls += 1
      await putGate
      return route.fulfill({ json: { bucket: "bucket-a", key: "up.txt", etag: "eu" } })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  const bucketSelect = page.getByLabel("Select physical S3 bucket")
  await expect(bucketSelect).toHaveValue("bucket-a")

  // F7: start upload against bucket-a, switch select to bucket-b mid-upload, finish -> invalidates bucket-a!
  await page.getByRole("button", { name: "Upload object" }).click()
  const upDlg = dialog(page, "Upload object to bucket-a")
  await upDlg.getByLabel("File").setInputFiles({ name: "up.txt", mimeType: "text/plain", buffer: Buffer.from("hello") })
  await upDlg.getByRole("button", { name: "Upload", exact: true }).click()
  await expect.poll(() => putCalls).toBe(1)
  const callsBeforeSwitch = bucketAListCalls
  await bucketSelect.selectOption("bucket-b")
  await expect(bucketSelect).toHaveValue("bucket-b")
  releasePut!()
  await expect(toast(page, "Uploaded up.txt")).toBeVisible()
  // Switch back to bucket-a or verify bucket-a cache entry was invalidated (refetch fires on mount/select or immediately)
  await bucketSelect.selectOption("bucket-a")
  await expect.poll(() => bucketAListCalls).toBeGreaterThan(callsBeforeSwitch)

  let releaseDroppedBuckets: (() => void) | null = null
  const droppedBucketsGate = new Promise<void>((resolve) => {
    releaseDroppedBuckets = resolve
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    if (dropBucketA) {
      await droppedBucketsGate
      return route.fulfill({
        json: [{ name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" }],
      })
    }
    return route.fulfill({
      json: [
        { name: "bucket-a", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "ba" },
        { name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" },
      ],
    })
  })
  // Trigger refetch dropping bucket-a, open DeleteS3ObjectDialog before refetch settles, then release.
  dropBucketA = true
  const bucketsRefetchStarted = page.waitForRequest(
    (r) => r.method() === "GET" && /\/s3\/sessions\/[^/]+\/buckets$/.test(new URL(r.url()).pathname),
  )
  await page.getByRole("button", { name: "Refresh S3 objects" }).click()
  await bucketsRefetchStarted
  if (isMobile(page)) {
    await page.getByRole("button", { name: /^Open .*alpha\.txt/ }).click()
    await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete object" }).click()
  } else {
    await page.getByRole("button", { name: "Delete alpha.txt" }).click()
  }
  const delDlg = dialog(page, "Delete alpha.txt?")
  await expect(delDlg).toContainText("bucket-a")
  releaseDroppedBuckets!()
  await expect(bucketSelect).toHaveValue("bucket-b")
  await expect(delDlg).toContainText("bucket-a")
  await delDlg.getByRole("button", { name: "Delete object" }).click()
  await expect(delDlg).toBeHidden()
  expect(deletedUrl).toContain("/buckets/bucket-a/object")
})

test("R12 W4: ConfirmConsequenceDialog, ConnectNodeS3Dialog, and UploadS3ObjectDialog scroll cleanly with zero horizontal overflow at narrow viewports", async ({ page }) => {
  await asRole(page, "admin")
  const longKey = `prefix/${"superlongunbrokenkeysegment".repeat(6)}.bin`
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) =>
    route.fulfill({
      json: {
        name: "classified-intel",
        prefix: "",
        delimiter: "/",
        keyCount: 1,
        maxKeys: 1000,
        isTruncated: false,
        nextContinuationToken: null,
        contents: [{ key: longKey, size: 128, etag: "elong", lastModified: "2026-09-20T00:00:00.000Z", storageClass: "STANDARD" }],
        commonPrefixes: [],
      },
    }),
  )
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object/head*", (route) =>
    route.fulfill({
      json: { bucket: "classified-intel", key: longKey, contentType: "application/octet-stream", contentLength: 128, etag: "elong", lastModified: "2026-09-20T00:00:00.000Z", userMeta: {} },
    }),
  )

  await page.setViewportSize({ width: 390, height: 640 })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  // ConfirmConsequenceDialog with long unbroken key
  await page.getByRole("button", { name: new RegExp(`^Open .*${longKey.slice(0, 12)}`) }).click()
  await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Delete object" }).click()
  const delDlg = dialog(page, `Delete ${longKey}?`)
  await expect(delDlg).toBeVisible()
  const delMetrics = await delDlg.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, bottom: r.bottom }
  })
  expect(delMetrics.scrollWidth).toBeLessThanOrEqual(delMetrics.clientWidth + 1)
  expect(delMetrics.bottom).toBeLessThanOrEqual(641)
  await delDlg.getByRole("button", { name: "Cancel" }).click()
  await expect(delDlg).toBeHidden()

  // ConnectNodeS3Dialog at 390x520
  await page.setViewportSize({ width: 390, height: 520 })
  await page.getByRole("button", { name: "Manage key" }).click()
  const connDlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await expect(connDlg).toBeVisible()
  const connMetrics = await connDlg.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const footer = el.querySelector("[data-slot=dialog-footer]")?.getBoundingClientRect()
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      bottom: r.bottom,
      footerBottom: footer?.bottom ?? 0,
    }
  })
  expect(connMetrics.scrollWidth).toBeLessThanOrEqual(connMetrics.clientWidth + 1)
  expect(connMetrics.bottom).toBeLessThanOrEqual(521)
  expect(connMetrics.footerBottom).toBeLessThanOrEqual(521)
  await connDlg.getByRole("button", { name: "Cancel" }).click()

  // UploadS3ObjectDialog with 15 metadata rows at 390x640
  await page.setViewportSize({ width: 390, height: 640 })
  await page.getByRole("button", { name: "Upload object" }).click()
  const upDlg = dialog(page, /^Upload object to /)
  await upDlg.getByRole("button", { name: /User metadata \(x-amz-meta-\*\)/ }).click()
  for (let i = 0; i < 14; i++) {
    await upDlg.getByRole("button", { name: "Add metadata" }).click()
  }
  const upMetrics = await upDlg.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const footer = el.querySelector("[data-slot=dialog-footer]")?.getBoundingClientRect()
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      bottom: r.bottom,
      footerBottom: footer?.bottom ?? 0,
    }
  })
  expect(upMetrics.scrollWidth).toBeLessThanOrEqual(upMetrics.clientWidth + 1)
  expect(upMetrics.bottom).toBeLessThanOrEqual(641)
  expect(upMetrics.footerBottom).toBeLessThanOrEqual(641)
  await upDlg.getByRole("button", { name: "Cancel" }).click()
})

test("R12 F6: cross-node retarget mid-DELETE s3-credentials preserves ws-ops-02 session and suppresses stale toast", async ({ page }) => {
  await page.clock.install()
  await asRole(page, "admin")
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeAHasKey = true
  cluster.nodeBHasKey = true
  let releaseDel!: () => void
  const delGate = new Promise<void>((resolve) => {
    releaseDel = resolve
  })

  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId?: string }
    const isB = body.nodeId === "n-ws-ops-02"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: isB ? "sess-f6-b" : "sess-f6-a",
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: "anchor1f60000000000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: isB ? "VNKEYB" : "VNKEYA",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] })
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() === "DELETE") return route.fulfill({ json: { sessionId: "closed", closed: true } })
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/nodes/n-ws-ops-01/s3-credentials", async (route) => {
    if (route.request().method() === "DELETE") {
      await delGate
      return route.fulfill({ json: { nodeId: "n-ws-ops-01", dataS3AccessKeyId: null, hasSavedS3Credentials: false } })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Manage key" }).click()
  const dlg = dialog(page, "Connect to ws-ops-01 S3 gateway")
  await dlg.getByRole("button", { name: "Clear saved key" }).click()
  const delStarted = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().includes("/nodes/n-ws-ops-01/s3-credentials"),
  )
  const delResp = page.waitForResponse(
    (r) => r.request().method() === "DELETE" && r.url().includes("/nodes/n-ws-ops-01/s3-credentials"),
  )
  cluster.holdCluster()
  await dlg.getByRole("button", { name: "Clear saved key" }).click()
  await delStarted

  // Drop node A from cluster via held cluster refetch -> explorer retargets to ws-ops-02 and connects sess-f6-b
  const clusterReq = page.waitForRequest(
    (r) => r.method() === "GET" && r.url().includes("/data/cluster"),
  )
  await page.clock.fastForward("02:00")
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")))
  await clusterReq
  cluster.removeNodeA = true
  cluster.releaseCluster()
  await expect(page.getByText("VNKEYB")).toBeVisible()

  releaseDel()
  await settleResponse(page, delResp)
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByText("VNKEYB")).toBeVisible()
  await expect(toast(page, "Cleared saved S3 key on ws-ops-01")).toHaveCount(0)
})

test("R12 F8/F9: LiftFreezeDialog and RegisterBucketWizard block dismissal and duplicate submits while pending", async ({ page }) => {
  await asRole(page, "admin")
  let liftCount = 0
  let releaseLift!: () => void
  const liftGate = new Promise<void>((resolve) => {
    releaseLift = resolve
  })
  await page.route("**/api/guardian/realms/office/data/freezes/*", async (route) => {
    if (route.request().method() === "DELETE") {
      liftCount += 1
      await liftGate
      return route.fulfill({ json: { deleted: true } })
    }
    return route.continue()
  })

  await page.goto("/data/policies?realm=office")
  const liftBtn = page.getByRole("button", { name: "Lift", exact: true }).first()
  await expect(liftBtn).toBeVisible()
  await liftBtn.click()
  const liftDlg = dialog(page, /^Lift freeze on /)
  const confirmLift = liftDlg.getByRole("button", { name: "Lift freeze" })
  await confirmLift.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.click()
    b.click()
  })
  await expect(liftDlg.getByRole("button", { name: "Lifting…" })).toBeDisabled()
  await expect.poll(() => liftCount).toBe(1)
  await page.keyboard.press("Escape")
  await expect(liftDlg).toBeVisible()
  releaseLift()
  await expect(liftDlg).toBeHidden()
  expect(liftCount).toBe(1)

  // RegisterBucketWizard blocks dismissal while create POST is pending
  let createCount = 0
  let releaseCreate!: () => void
  const createGate = new Promise<void>((resolve) => {
    releaseCreate = resolve
  })
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() === "POST") {
      createCount += 1
      await createGate
      return route.fulfill({
        status: 201,
        json: { id: "b-new-r12", realmId: "office", name: "r12-guard-bucket", description: null, resilienceNote: null, hasAcl: false, aclDefaultDeny: false, wormLocked: false, activeFreezes: 0, canaryEnabled: false, lastKeyEpoch: 1, ops24h: 0, refused24h: 0 },
      })
    }
    return route.continue()
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const wiz = dialog(page, "Register bucket")
  await wiz.getByLabel("Bucket name").fill("r12-guard-bucket")
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("radio", { name: /Configure policy later|Inherit realm default/ }).click()
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("button", { name: "Next" }).click()
  const submitWiz = wiz.getByRole("button", { name: "Register and publish" })
  await submitWiz.click()
  await expect.poll(() => createCount).toBe(1)
  await page.keyboard.press("Escape")
  await expect(wiz).toBeVisible()
  releaseCreate()
  await expect(dialog(page, "r12-guard-bucket registered")).toBeVisible()
})

test("R12 ResidencyPicker enforces shared TAINT regex (65-char rejected, = and # accepted)", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: "Register bucket" }).click()
  const wiz = dialog(page, "Register bucket")
  await wiz.getByLabel("Bucket name").fill("taint-check-bucket")
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("button", { name: "Next" }).click()
  const taintInput = wiz.getByLabel("Residency compartments (taints)")
  const addBtn = wiz.getByRole("button", { name: "Add", exact: true })

  await taintInput.fill("a".repeat(65))
  await addBtn.click()
  await expect(wiz.getByRole("alert")).toBeVisible()

  await taintInput.fill("tier=gold#1")
  await addBtn.click()
  await expect(wiz.getByRole("alert")).toHaveCount(0)
  await expect(wiz.getByLabel("Selected residency compartments")).toContainText("taint: tier=gold#1")
})

test("R13: stale mutation errors clear on reopen/cancel in BucketSheet, ConnectNodeS3Dialog, and NodeS3CredentialsSection", async ({ page }) => {
  await asRole(page, "admin")
  expectRefusal(page, 500)

  // 1. BucketSheet delete error clears on close + reopen
  await page.route("**/api/guardian/realms/office/data/buckets", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    return route.fulfill({
      json: [
        {
          id: "b-err-1",
          realmId: "office",
          name: "err-bucket",
          description: null,
          resilienceNote: null,
          hasAcl: false,
          aclDefaultDeny: false,
          wormLocked: false,
          activeFreezes: 0,
          canaryEnabled: false,
          lastKeyEpoch: 1,
          ops24h: 0,
          refused24h: 0,
        },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/buckets/b-err-1", (route) => {
    if (route.request().method() === "DELETE") {
      return route.fulfill({ status: 500, json: { message: "Delete bucket boom" } })
    }
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/acls", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue(),
  )
  await page.route("**/api/guardian/realms/office/data/freezes", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue(),
  )

  await page.goto("/data/buckets?realm=office")
  if (isMobile(page)) {
    await page.getByRole("button", { name: /^Open .*err-bucket/ }).click()
  } else {
    await page.getByRole("cell", { name: /err-bucket/ }).click()
  }
  const bSheet = page.locator("[data-slot=sheet-content]")
  await expect(bSheet).toBeVisible()
  await bSheet.getByRole("button", { name: "Delete bucket" }).click()
  const bDlg = dialog(page, "Delete bucket err-bucket?")
  await bDlg.getByRole("button", { name: "Delete bucket" }).click()
  await expect(bDlg).toContainText("Delete bucket boom")
  await bDlg.getByRole("button", { name: "Cancel" }).click()
  await expect(bDlg).toBeHidden()
  await bSheet.getByRole("button", { name: "Delete bucket" }).click()
  const bDlg2 = dialog(page, "Delete bucket err-bucket?")
  await expect(bDlg2).not.toContainText("Delete bucket boom")
  await bDlg2.getByRole("button", { name: "Cancel" }).click()

  // 2. ConnectNodeS3Dialog clear error clears on Back + reopen
  await page.route("**/api/guardian/realms/office/data/nodes/*/s3-credentials", (route) => {
    if (route.request().method() === "DELETE") {
      return route.fulfill({ status: 500, json: { message: "Clear key boom" } })
    }
    return route.continue()
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Manage key" }).click()
  const cDlg = dialog(page, /^Connect to .* S3 gateway$/)
  await cDlg.getByRole("button", { name: "Clear saved key" }).click()
  await cDlg.getByRole("button", { name: "Clear saved key" }).click()
  await expect(cDlg).toContainText("Clear key boom")
  await cDlg.getByRole("button", { name: "Back" }).click()
  await cDlg.getByRole("button", { name: "Clear saved key" }).click()
  await expect(cDlg).not.toContainText("Clear key boom")
  await cDlg.getByRole("button", { name: "Back" }).click()
  await cDlg.getByRole("button", { name: "Cancel" }).click()

  // 3. NodeS3CredentialsSection clear error clears on Cancel + reopen
  await page.goto("/data?realm=office")
  const nodeRow = isMobile(page)
    ? page.getByRole("button", { name: /^Open .*ws-ops-01/ }).first()
    : page.getByRole("cell", { name: /ws-ops-01/ }).first()
  await expect(nodeRow).toBeVisible()
  await nodeRow.click()
  const nSheet = page.locator("[data-slot=sheet-content]")
  await expect(nSheet).toBeVisible()
  await nSheet.getByRole("button", { name: "Clear saved key" }).click()
  await nSheet.getByRole("button", { name: "Confirm clear key" }).click()
  await expect(nSheet).toContainText("Clear key boom")
  await nSheet.getByRole("button", { name: "Cancel" }).click()
  await nSheet.getByRole("button", { name: "Clear saved key" }).click()
  await expect(nSheet).not.toContainText("Clear key boom")
})

test("R13: creatingBucket is scoped by sessionId across nodes", async ({ page }) => {
  await asRole(page, "admin")
  const cluster = await installClusterRetargetMock(page)
  cluster.nodeAHasKey = true
  cluster.nodeBHasKey = true
  let releaseCreate!: () => void
  const createGate = new Promise<void>((resolve) => {
    releaseCreate = resolve
  })

  await page.route("**/api/guardian/realms/office/data/s3/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const body = route.request().postDataJSON() as { nodeId?: string }
    const isB = body.nodeId === "n-ws-ops-02"
    return route.fulfill({
      status: 201,
      json: {
        sessionId: isB ? "sess-cb-b" : "sess-cb-a",
        realmId: "office",
        nodeId: body.nodeId,
        anchorId: isB ? "anchorb000000000000000000000000000000000000000000000" : "anchora000000000000000000000000000000000000000000000",
        targetAddr: "[fd32::1]:9000",
        accessKeyId: isB ? "VNKEYB" : "VNKEYA",
        expiresAt: "2026-12-30T00:00:00.000Z",
        saved: true,
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/buckets", (route) => {
    if (route.request().method() !== "GET") return route.continue()
    return route.fulfill({
      json: [
        { id: "rb-shared", realmId: "office", name: "shared-missing", description: null, resilienceNote: null, hasAcl: false, aclDefaultDeny: false, wormLocked: false, activeFreezes: 0, canaryEnabled: false, lastKeyEpoch: 1, ops24h: 0, refused24h: 0 },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*", (route) => {
    if (route.request().method() === "DELETE") return route.fulfill({ json: { sessionId: "closed", closed: true } })
    return route.continue()
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] })
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { name?: string }
      await createGate
      return route.fulfill({ status: 201, json: { name: body.name, created: true } })
    }
    return route.continue()
  })

  await page.goto("/data/explorer?realm=office")
  const syncBar = page.locator("div").filter({ hasText: /^Bucket sync:/ }).first()
  await expect(syncBar).toBeVisible()
  await syncBar.getByRole("button", { name: "Create", exact: true }).click()
  await expect(syncBar.getByRole("button", { name: "Creating…" })).toBeVisible()

  // Switch to node B while node A create is still pending -> node B must NOT show Creating…
  await page.getByLabel("Node", { exact: true }).selectOption({ label: "ws-ops-02 · Key saved" })
  await expect(page.getByText("VNKEYB")).toBeVisible()
  const syncBarB = page.locator("div").filter({ hasText: /^Bucket sync:/ }).first()
  await expect(syncBarB.getByRole("button", { name: "Creating…" })).toHaveCount(0)
  await expect(syncBarB.getByRole("button", { name: "Create", exact: true })).toBeDisabled()

  releaseCreate()
  await expect(syncBarB.getByRole("button", { name: "Create", exact: true })).toBeEnabled()
})

test("R13: S3ObjectSheet and UploadS3ObjectDialog pin residency to target bucket after refetch drops bucket-a", async ({ page }) => {
  await asRole(page, "admin")
  let dropBucketA = false
  let releaseDrop!: () => void
  const dropGate = new Promise<void>((resolve) => {
    releaseDrop = resolve
  })

  await page.route("**/api/guardian/realms/office/data/acls", (route) => {
    if (route.request().method() !== "GET") return route.continue()
    return route.fulfill({
      json: [
        {
          id: "acl-ba",
          realmId: "office",
          bucket: "bucket-a",
          name: "bucket-a-acl",
          status: "active",
          spec: {
            id: "bucket-a-acl",
            bucket: "bucket-a",
            defaultDeny: true,
            rules: [],
            residencyTaints: [],
            residencyRealms: ["no-such-realm"],
            canaryBucket: false,
            canaryPrefixes: [],
            requireJitDekWrap: false,
            opsPerSec: 0,
            maxConcurrentStreams: 0,
          },
          sourceIdpRuleId: null,
          notAfter: null,
          reached: 1,
          publishedAt: "2026-09-20T00:00:00.000Z",
          createdAt: "2026-09-20T00:00:00.000Z",
          updatedAt: "2026-09-20T00:00:00.000Z",
        },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    if (dropBucketA) {
      await dropGate
      return route.fulfill({
        json: [{ name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" }],
      })
    }
    return route.fulfill({
      json: [
        { name: "bucket-a", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "ba" },
        { name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" },
      ],
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/objects*", (route) => {
    const isA = route.request().url().includes("/bucket-a/")
    return route.fulfill({
      json: {
        name: isA ? "bucket-a" : "bucket-b",
        prefix: "",
        delimiter: "/",
        keyCount: 1,
        maxKeys: 1000,
        isTruncated: false,
        nextContinuationToken: null,
        contents: [{ key: isA ? "alpha.txt" : "beta.txt", size: 128 * 1024, etag: "e1", lastModified: "2026-09-20T00:00:00.000Z", storageClass: "STANDARD" }],
        commonPrefixes: [],
      },
    })
  })
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets/*/object/head*", (route) =>
    route.fulfill({
      json: { bucket: "bucket-a", key: "alpha.txt", contentType: "text/plain", contentLength: 128 * 1024, etag: "e1", lastModified: "2026-09-20T00:00:00.000Z", userMeta: {} },
    }),
  )

  await page.goto("/data/explorer?realm=office")
  const bucketSelect = page.getByLabel("Select physical S3 bucket")
  await expect(bucketSelect).toHaveValue("bucket-a")

  // Trigger refetch that drops bucket-a, open S3ObjectSheet for alpha.txt before it settles
  dropBucketA = true
  const refetchReq = page.waitForRequest(
    (r) => r.method() === "GET" && /\/s3\/sessions\/[^/]+\/buckets$/.test(new URL(r.url()).pathname),
  )
  await page.getByRole("button", { name: "Refresh S3 objects" }).click()
  await refetchReq
  if (isMobile(page)) {
    await page.getByRole("button", { name: /^Open .*alpha\.txt/ }).click()
  } else {
    await page.getByRole("cell", { name: "Open alpha.txt" }).click()
  }
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toContainText("No RS")
  releaseDrop()
  await expect(bucketSelect).toHaveValue("bucket-b")
  // S3ObjectSheet must remain pinned to bucket-a's residency (No RS / 0 eligible), not bucket-b's!
  await expect(sheet).toContainText("No RS")
  await expect(sheet).toContainText("0 eligible nodes")
  await page.keyboard.press("Escape")
  await expect(sheet).toBeHidden()

  // Verify UploadS3ObjectDialog also pins residency to bucket-a across refetch dropping bucket-a
  dropBucketA = false
  let releaseDrop2!: () => void
  const dropGate2 = new Promise<void>((resolve) => {
    releaseDrop2 = resolve
  })
  await page.unroute("**/api/guardian/realms/office/data/s3/sessions/*/buckets")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    if (dropBucketA) {
      await dropGate2
      return route.fulfill({
        json: [{ name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" }],
      })
    }
    return route.fulfill({
      json: [
        { name: "bucket-a", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "ba" },
        { name: "bucket-b", creationDate: "2026-09-20T00:00:00.000Z", registered: true, bucketId: "bb" },
      ],
    })
  })
  await page.getByRole("button", { name: "Refresh S3 objects" }).click()
  await expect(bucketSelect).toHaveValue("bucket-a")
  dropBucketA = true
  const refetchReq2 = page.waitForRequest(
    (r) => r.method() === "GET" && /\/s3\/sessions\/[^/]+\/buckets$/.test(new URL(r.url()).pathname),
  )
  await page.getByRole("button", { name: "Refresh S3 objects" }).click()
  await refetchReq2
  await page.getByRole("button", { name: "Upload object" }).click()
  const upDlg = dialog(page, "Upload object to bucket-a")
  await upDlg.getByLabel("File").setInputFiles({
    name: "big.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(128 * 1024, 1),
  })
  await expect(upDlg).toContainText("Erasure-coded (No RS)")
  releaseDrop2()
  await expect(bucketSelect).toHaveValue("bucket-b")
  await expect(upDlg).toContainText("Erasure-coded (No RS)")
  await upDlg.getByRole("button", { name: "Cancel" }).click()
})

test("R13: UploadS3ObjectDialog Remove metadata row 1 has tooltip and >=44x44 target on mobile", async ({ page }) => {
  await asRole(page, "admin")
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Upload object" }).click()
  const upDlg = dialog(page, /^Upload object to /)
  await upDlg.getByRole("button", { name: /User metadata \(x-amz-meta-\*\)/ }).click()
  const rmBtn = upDlg.getByRole("button", { name: "Remove metadata row 1" })
  await expect(rmBtn).toBeVisible()
  if (isMobile(page)) {
    const box = await rmBtn.boundingBox()
    expect(box!.width).toBeGreaterThanOrEqual(44)
    expect(box!.height).toBeGreaterThanOrEqual(44)
  } else {
    await rmBtn.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Remove metadata row 1")
  }
})

test("All clusters card shows 1 unknown when a storage node reports unknown liveness", async ({ page }) => {
  await page.route("**/api/guardian/data/cluster*", async (route) => {
    const resp = await route.fetch()
    const body = (await resp.json()) as { nodes: Array<Record<string, unknown>> }
    return route.fulfill({
      response: resp,
      json: {
        ...body,
        nodes: body.nodes.map((n, i) => (i === 0 ? { ...n, online: null } : n)),
      },
    })
  })
  await page.goto("/data")
  const strip = page.getByRole("region", { name: "Storage cluster cards" })
  const allClustersCard = strip.getByRole("button", { name: /All clusters/ })
  await expect(allClustersCard).toBeVisible()
  await expect(allClustersCard).toContainText("1 unknown")
})

test("Upload object stays focusable with tooltip when no physical buckets exist", async ({ page }) => {
  await asRole(page, "admin")
  await page.route("**/api/guardian/realms/office/data/s3/sessions/*/buckets", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] })
    return route.continue()
  })
  await page.goto("/data/explorer?realm=office")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByText("No buckets on this node")).toBeVisible()
  const uploadBtn = page.getByRole("button", { name: "Upload object" })
  await expect(uploadBtn).toBeVisible()
  await expect(uploadBtn).toHaveAttribute("aria-disabled", "true")
  await expect(uploadBtn.locator("xpath=ancestor::span[@tabindex='0']")).toHaveCount(0)
  await uploadBtn.focus()
  await expect(uploadBtn).toBeFocused()
  await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText(
    "Create or select a bucket first.",
  )
})

test("PageHeader mobile action layout keeps equal row-1 buttons and full-width trailing/single actions", async ({ page }) => {
  await asRole(page, "admin")
  for (const size of [
    { width: 390, height: 844 },
    { width: 600, height: 800 },
  ]) {
    await page.setViewportSize(size)
    await page.goto("/data/buckets?realm=office")
    const openLink = page.getByRole("link", { name: "Open S3 browser" })
    const extBtn = page.getByRole("button", { name: "External S3 client" })
    const regBtn = page.getByRole("button", { name: "Register bucket" })
    await expect(openLink).toBeVisible()
    await expect(extBtn).toBeVisible()
    await expect(regBtn).toBeVisible()

    const b1 = (await openLink.boundingBox())!
    const b2 = (await extBtn.boundingBox())!
    const b3 = (await regBtn.boundingBox())!
    expect(Math.abs(b1.y - b2.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(b1.width - b2.width)).toBeLessThanOrEqual(1)
    expect(b3.y).toBeGreaterThan(b1.y + b1.height - 1)
    expect(Math.abs(b3.x - b1.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(b3.width - (b2.x + b2.width - b1.x))).toBeLessThanOrEqual(1)

    await page.goto("/data/explorer?realm=office")
    const explorerExt = page.getByRole("button", { name: "External S3 client" })
    await expect(explorerExt).toBeVisible()
    const eBox = (await explorerExt.boundingBox())!
    const headerRowWidth = await explorerExt.evaluate((el) => {
      const header = el.parentElement!.parentElement!
      const cs = getComputedStyle(header)
      return header.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    })
    expect(Math.abs(eBox.width - headerRowWidth)).toBeLessThanOrEqual(1)

    await page.goto("/network/policies?realm=office")
    const testAccessBtn = page.getByRole("button", { name: "Test access" })
    const newRuleBtn = page.getByRole("button", { name: "New access rule" })
    await expect(testAccessBtn).toBeVisible()
    await expect(newRuleBtn).toBeVisible()
    const a = (await testAccessBtn.boundingBox())!
    const b = (await newRuleBtn.boundingBox())!
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1)
  }
})
