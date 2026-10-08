#!/usr/bin/env node
// Fetches the anchord pair the API image bakes in -- anchord-linux-amd64 and
// anchorctl-linux-amd64 -- from the `shelf` release of veil-net/anchor into bin/,
// verified against that release's manifest. What CI uses; by hand:
//
//   ANCHOR_RELEASE_TOKEN=$(gh auth token) node ci/anchor-bins.mjs
//
// The shelf serves anchor's newest pinned build: compiled for the genesis realm,
// so it refuses to handshake with any other tree. Copying the pair into bin/ by
// hand works as well as ever; this is the same pair, with its digests checked.
//
// anchor is private and GitHub has no releases-only scope, so the token needs
// Contents: read on veil-net/anchor. CI mints a one-hour one from the org's
// GitHub App (.github/actions/anchor-bins). It is read from the environment and
// never taken as an argument, where every user on the machine could see it.
//
// Every request starts from the constants below, and binaries are found by asset
// name within the one release -- nothing in a downloaded document decides where
// the next request goes. Each binary is checked against the manifest's size and
// SHA-256 in memory, before anything in bin/ is replaced; a failure is fatal and
// leaves bin/ as it was.
import { createHash } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const API = "https://api.github.com"
const REPO = "veil-net/anchor"
const TAG = "shelf"
const WANT = ["anchord-linux-amd64", "anchorctl-linux-amd64"]
// The manifest shape this understands. Another number means the two sides have
// moved apart, which is said rather than guessed at.
const FORMAT = 1
const DEST = join(dirname(fileURLToPath(import.meta.url)), "..", "bin")

function fail(message) {
  console.error(`anchor-bins: ${message}`)
  process.exit(1)
}

const token = process.env.ANCHOR_RELEASE_TOKEN
if (!token) {
  fail(
    "ANCHOR_RELEASE_TOKEN is not set, and anchor is a private repository. It needs a " +
      "token with Contents: read on veil-net/anchor -- locally, `gh auth token` is one.",
  )
}

async function get(path, accept = "application/vnd.github+json") {
  const res = await fetch(`${API}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "guardian-anchor-bins",
    },
  })
  if (!res.ok) {
    fail(
      `${res.status} from ${path}` +
        (res.status === 404 ? ` -- no such release, or this token cannot read ${REPO}` : ""),
    )
  }
  return res
}

const asset = (id) => get(`/repos/${REPO}/releases/assets/${id}`, "application/octet-stream")

const release = await (await get(`/repos/${REPO}/releases/tags/${TAG}`)).json()

// The shelf moves with anchor's main branch and this repository's proto lock
// moves when it is synced, so the two can differ for a while. Said, not fatal:
// the pinned pair is what a deployment runs, and the maintenance pass is what
// brings the lock forward.
const lock = JSON.parse(
  await readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "api", "proto", "anchor.lock.json"), "utf8"),
)
if (release.target_commitish !== lock.commit) {
  console.log(
    `::warning::the shelf is at anchor ${release.target_commitish} and api/proto/anchor.lock.json at ` +
      `${lock.commit}; the pinned pair is newer or older than the contract this API was generated from`,
  )
}
const attached = new Map(release.assets.map((a) => [a.name, a]))

const manifestAsset = attached.get("manifest.json")
if (!manifestAsset) fail(`${REPO}@${TAG} carries no manifest.json`)
const manifest = JSON.parse(await (await asset(manifestAsset.id)).text())

if (manifest.formatVersion !== FORMAT) {
  fail(`the shelf speaks manifest format ${manifest.formatVersion} and this understands ${FORMAT}`)
}
if (!manifest.pin) fail("the manifest carries no genesis pin, so nothing says which realm these are for")
// anchoradmin mints realm roots. It has no business on the shelf, and none here.
if (manifest.binaries.some((b) => b.program === "anchoradmin" || b.name.startsWith("anchoradmin"))) {
  fail("the manifest describes anchoradmin, which mints realm roots; refusing the whole release")
}

const fetched = []
for (const name of WANT) {
  const entry = manifest.binaries.find((b) => b.name === name)
  if (!entry) fail(`${name} is not in the manifest`)
  const file = attached.get(name)
  if (!file) fail(`${name} is in the manifest but not attached to the release`)
  const bytes = Buffer.from(await (await asset(file.id)).arrayBuffer())
  if (bytes.length !== entry.bytes) fail(`${name} is ${bytes.length} bytes; the manifest says ${entry.bytes}`)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  if (sha256 !== entry.sha256) fail(`${name} has digest ${sha256}; the manifest says ${entry.sha256}`)
  fetched.push({ name, bytes, sha256 })
}

// All verified before any is written, and each written beside its final name and
// renamed into place, so bin/ never holds a half-written or unverified binary.
await mkdir(DEST, { recursive: true })
for (const { name, bytes } of fetched) {
  const part = join(DEST, `.${name}.part`)
  await writeFile(part, bytes, { mode: 0o755 })
  await rename(part, join(DEST, name))
}

console.log(`anchor-bins: ${REPO}@${TAG}, genesis ${manifest.pin.slice(0, 16)}…, into bin/:`)
for (const { name, sha256 } of fetched) console.log(`  ${name}  sha256:${sha256}`)
