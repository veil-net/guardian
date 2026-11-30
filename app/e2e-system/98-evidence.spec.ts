import { spawnSync } from "node:child_process"
import { createHash, createPublicKey } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { call } from "./support/bff"
import { evidence, expect, test } from "./support/fixtures"
import { unzip } from "./support/zip"

/**
 * Evidence for an auditor, from the stack every spec before this one built:
 * one item on its own, recorded, and a whole pack, whose manifest names every
 * file by hash and whose signature openssl checks with the key guardian lists.
 * Nothing from a pack is attached to the run: it holds people and addresses.
 */

test.describe.configure({ mode: "serial" })

interface Manifest {
  pack: string
  files: { path: string; sha256: string; bytes: number }[]
  keys: { algorithm: string; id: string; file: string }[]
  items: { id: string; asOf: string }[]
  unavailable: { id: string; reason: string }[]
}

test("one item downloads on its own, as the record of the fleet", async ({ as }) => {
  const auditor = await as("mgr")
  const items = (await call(auditor, "GET", "/audit/evidence")).body as { id: string; available: boolean }[]
  expect(items.find((i) => i.id === "machine-inventory")?.available).toBe(true)

  const file = await auditor.request.get("/api/guardian/audit/evidence/machine-inventory")
  expect(file.status()).toBe(200)
  expect(file.headers()["content-disposition"]).toMatch(/^attachment; filename="machine-inventory-start-to-\d{4}-\d{2}-\d{2}\.csv"$/)
  const lines = (await file.text()).trim().split("\r\n")
  expect(lines[0]).toBe(
    "realm,node,role,kind,status,address,anchor_id,owner,commissioned_by,commissioned_at,credential_not_after,last_renewed_at,revoked_by,revoked_at"
  )
  expect(lines.length).toBeGreaterThan(1)

  // The console offers it as a link, for the period and realm on screen.
  await auditor.goto("/audit/evidence")
  await expect(auditor.getByRole("link", { name: "Download Node inventory" })).toHaveAttribute("href", "/api/guardian/audit/evidence/machine-inventory?")
})

test("a pack verifies: every file by its hash, the manifest by openssl, the key by guardian", async ({ as }) => {
  const auditor = await as("mgr")
  const res = await auditor.request.get("/api/guardian/audit/packs/new?frameworks=soc2,iso27001")
  expect(res.status()).toBe(200)
  expect(res.headers()["content-type"]).toBe("application/zip")
  const files = unzip(await res.body())

  const manifestBytes = files.get("manifest.json")!
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as Manifest
  for (const f of manifest.files) {
    const body = files.get(f.path)
    expect(body, f.path).toBeDefined()
    expect(createHash("sha256").update(body!).digest("hex"), f.path).toBe(f.sha256)
  }
  expect(manifest.items.map((i) => i.id)).toContain("machine-inventory")
  expect(manifest.unavailable.map((u) => u.id)).toEqual(["access-review"])

  // The key in the pack is one guardian lists to the auditor's own account.
  const keys = (await call(auditor, "GET", "/audit/signing-keys")).body as { id: string; algorithm: string }[]
  const es384 = manifest.keys.find((k) => k.algorithm === "ES384")!
  expect(keys.map((k) => k.id)).toContain(es384.id)
  const pem = files.get(es384.file)!
  expect(
    createHash("sha256").update(createPublicKey(pem.toString()).export({ type: "spki", format: "der" })).digest("hex")
  ).toBe(es384.id)

  // openssl, as VERIFY.txt tells an auditor to run it.
  const dir = mkdtempSync(join(tmpdir(), "pack-"))
  try {
    writeFileSync(join(dir, "manifest.json"), manifestBytes)
    writeFileSync(join(dir, "manifest.json.es384.sig"), files.get("manifest.json.es384.sig")!)
    writeFileSync(join(dir, "key.pem"), pem)
    const ok = spawnSync("openssl", ["dgst", "-sha384", "-verify", "key.pem", "-signature", "manifest.json.es384.sig", "manifest.json"], { cwd: dir, encoding: "utf8" })
    expect(ok.stdout.trim()).toBe("Verified OK")
    writeFileSync(join(dir, "manifest.json"), Buffer.concat([manifestBytes, Buffer.from(" ")]))
    const tampered = spawnSync("openssl", ["dgst", "-sha384", "-verify", "key.pem", "-signature", "manifest.json.es384.sig", "manifest.json"], { cwd: dir, encoding: "utf8" })
    expect(tampered.status).not.toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // The record holds the pack, complete, with the very manifest it signed.
  const packs = (await call(auditor, "GET", "/audit/packs")).body as { id: string; status: string; builtBy: string }[]
  expect(packs.find((p) => p.id === manifest.pack)).toMatchObject({ status: "complete", builtBy: "mgr" })
  const held = await auditor.request.get(`/api/guardian/audit/packs/${manifest.pack}/manifest.json`)
  expect(Buffer.from(await held.body()).equals(manifestBytes)).toBe(true)

  // The console's record of it: complete, by whom, its manifest and ES384 signature as links, and the key it lists.
  await auditor.goto("/audit/evidence")
  const packCard = auditor.locator("[data-slot=card]").filter({ has: auditor.getByRole("heading", { name: "Evidence packs", exact: true }) })
  const row = packCard.getByRole("row").filter({ has: auditor.locator(`a[href="/api/guardian/audit/packs/${manifest.pack}/manifest.json"]`) })
  await expect(row).toContainText("Complete")
  await expect(row).toContainText("by mgr")
  await expect(row).toContainText("SOC 2, ISO 27001")
  await expect(row.locator(`a[href="/api/guardian/audit/packs/${manifest.pack}/signatures/es384"]`)).toBeVisible()
  // The key that signed it is listed, and in use. The role matrix (80-roles) has
  // rotated the keys once by now, so the one it retired is listed beside it.
  const signer = auditor.getByRole("list", { name: "Signing keys" }).getByRole("listitem").filter({ hasText: es384.id })
  await expect(signer.getByLabel("ES384 key fingerprint", { exact: true })).toHaveText(es384.id)
  await expect(signer).toContainText("Active")
  await evidence(auditor, "98-pack-verified")
})
