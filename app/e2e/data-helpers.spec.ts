import { expect, test } from "@playwright/test"

import {
  dataS3DownloadHref,
  fetchS3ObjectsPage,
  uploadS3Object,
  type S3UploadProgress,
} from "@/hooks/use-data-s3"
import { TAINT } from "@/lib/guardian/taints"
import {
  evaluateBucketResidency,
  formatResidencySummary,
  idpMappingPrefixFromRuleId,
  INLINE_THRESHOLD_BYTES,
  isIdpRuleId,
  resolveRealmName,
  rsProfileForEligibleCount,
} from "@/lib/guardian/residency"
import { proxyErrorResponseStatus } from "@/lib/server/api"
import {
  cliS3Export,
  cliS3Rotate,
  cliStartS3GatewayLines,
  dataAuditCsvHref,
  erasureProfileForNodes,
  policyGrantsBridgeAdmin,
  realmAnchorPath,
  resolveS3Endpoint,
  S3_CREDENTIALS_PATH,
  sortDataAclRules,
  summarizeDataAclRule,
  validateS3UserMeta,
} from "@/lib/guardian/data"
import { isServiceUnavailable, jsonBody, read } from "@/lib/query"
import { createFixtureS3 } from "@/lib/server/fixture-s3"
import { overlayIpv6FromRealmAndAnchor } from "@/lib/server/overlay-ipv6"

// Pure helpers, not a screen: run once on desktop project.
test.skip(({ isMobile }) => isMobile, "pure helper tests")

const ML_DSA_87_VECTOR = {
  realmId: "realmu2bskwkpaxef6oynobry5rmivwmwoot6ow54p2kcftff46vnt6uq",
  anchorId: "anchor2rrelghdwwodlgyonjvtwwlgcfl2n6wvieuklz6j77b7mtivyk4q",
  overlayIpv6: "fd78:cee2:d50e:7201:7cad:bded:6f5d:7937",
}

const ML_DSA_65_VECTOR = {
  realmId: "realmqiaqgek6qnnrdc6hwiq4xtzzntlls5atsgrp2vlmzjp2vfz6z5vq",
  anchorId: "anchorh4bxosvr3y4v7ot5zbclh7qygvnriw6keqvrwhs2wemzp7mxcgga",
  overlayIpv6: "fdc3:d1e4:6465:fe7b:55b8:e848:faf4:e90",
}

test("resolveS3Endpoint handles dual-stack overlay, host IP, and unconfigured hints", () => {
  expect(resolveS3Endpoint("overlay:9000", "fd78::1", "10.64.0.12")).toEqual({
    configured: true,
    mode: "overlay",
    port: 9000,
    overlayUrl: "http://[fd78::1]:9000",
    overlayIpv4Url: "http://10.64.0.12:9000",
    directUrl: null,
    loopbackUrl: "http://127.0.0.1:9000",
  })

  expect(resolveS3Endpoint("192.0.2.10:9443", "fd78::2", "10.64.0.13")).toEqual({
    configured: true,
    mode: "host",
    port: 9443,
    overlayUrl: "http://[fd78::2]:9443",
    overlayIpv4Url: "http://10.64.0.13:9443",
    directUrl: "http://192.0.2.10:9443",
    loopbackUrl: "http://127.0.0.1:9443",
  })

  expect(resolveS3Endpoint(null, "fd78::3", null)).toEqual({
    configured: false,
    mode: "unconfigured",
    port: 9000,
    overlayUrl: "http://[fd78::3]:9000",
    overlayIpv4Url: null,
    directUrl: null,
    loopbackUrl: "http://127.0.0.1:9000",
  })
})

test("overlayIpv6FromRealmAndAnchor matches frozen anchor ML-DSA-87 and ML-DSA-65 KAT vectors", () => {
  expect(overlayIpv6FromRealmAndAnchor(ML_DSA_87_VECTOR.realmId, ML_DSA_87_VECTOR.anchorId)).toBe(
    ML_DSA_87_VECTOR.overlayIpv6
  )
  expect(overlayIpv6FromRealmAndAnchor(ML_DSA_65_VECTOR.realmId, ML_DSA_65_VECTOR.anchorId)).toBe(
    ML_DSA_65_VECTOR.overlayIpv6
  )
  expect(overlayIpv6FromRealmAndAnchor("bad", ML_DSA_87_VECTOR.anchorId)).toBeNull()
  // Reject non-canonical base32 trailing padding bits on the final char ('q' = 10000 -> 'r' = 10001).
  const nonCanonicalAnchor = `${ML_DSA_87_VECTOR.anchorId.slice(0, -1)}r`
  expect(overlayIpv6FromRealmAndAnchor(ML_DSA_87_VECTOR.realmId, nonCanonicalAnchor)).toBeNull()
  const nonCanonicalRealm = `${ML_DSA_87_VECTOR.realmId.slice(0, -1)}r`
  expect(overlayIpv6FromRealmAndAnchor(nonCanonicalRealm, ML_DSA_87_VECTOR.anchorId)).toBeNull()
})

test("overlayIpv6FromRealmAndAnchor rejects non-ASCII Kelvin sign U+212A before lowercasing", () => {
  const kelvinAnchor = ML_DSA_87_VECTOR.anchorId.replace("k", "\u212a")
  expect(kelvinAnchor).not.toBe(ML_DSA_87_VECTOR.anchorId)
  expect(overlayIpv6FromRealmAndAnchor(ML_DSA_87_VECTOR.realmId, kelvinAnchor)).toBeNull()

  const kelvinRealm = ML_DSA_87_VECTOR.realmId.replace("k", "\u212a")
  expect(kelvinRealm).not.toBe(ML_DSA_87_VECTOR.realmId)
  expect(overlayIpv6FromRealmAndAnchor(kelvinRealm, ML_DSA_87_VECTOR.anchorId)).toBeNull()
})

test("erasureProfileForNodes maps node counts 1, 2, 3, 4, and 6 to expected canonical RS profiles", () => {
  expect(erasureProfileForNodes(1)).toMatchObject({ k: 1, m: 0, label: "RS(1, 0)" })
  expect(erasureProfileForNodes(2)).toMatchObject({ k: 1, m: 1, label: "RS(1, 1)" })
  expect(erasureProfileForNodes(3)).toMatchObject({ k: 2, m: 1, label: "RS(2, 1)" })
  expect(erasureProfileForNodes(4)).toMatchObject({ k: 2, m: 2, label: "RS(2, 2)" })
  expect(erasureProfileForNodes(6)).toMatchObject({ k: 4, m: 2, label: "RS(4, 2)" })
})

test("cliStartS3GatewayLines emits --data-max-size, --s3-listen, and conflux s3 export", () => {
  const lines = cliStartS3GatewayLines({
    zone: "eu-west-1a",
    maxSize: "2TB",
    s3Listen: "overlay:9000",
  })
  expect(lines).toContain(`sudo conflux s3 export ${S3_CREDENTIALS_PATH}`)
  expect(lines.some((l) => l.includes("--data-max-size 2TB") && l.includes("--s3-listen overlay:9000"))).toBe(true)
})

test("cliStartS3GatewayLines POSIX single-quotes zone, maxSize, and s3Listen with spaces or metacharacters", () => {
  const lines = cliStartS3GatewayLines({
    zone: "zone$(id); 'bad'",
    maxSize: "10 GiB; rm -rf /",
    s3Listen: "overlay:9000`whoami`",
  })
  const cmd = lines.find((l) => l.includes("conflux datanode")) ?? ""
  expect(cmd).toContain("--data-zone 'zone$(id); '\\''bad'\\'''")
  expect(cmd).toContain("--data-max-size '10 GiB; rm -rf /'")
  expect(cmd).toContain("--s3-listen 'overlay:9000`whoami`'")
})

test("cliS3Export and cliS3Rotate point to /var/lib/conflux-s3/s3.ini", () => {
  expect(cliS3Export()).toBe("sudo conflux s3 export /var/lib/conflux-s3/s3.ini")
  expect(cliS3Rotate()).toBe("sudo conflux s3 rotate --out /var/lib/conflux-s3/s3.ini")
})

test("dataAuditCsvHref and dataS3DownloadHref encode parameters and omit pagination", () => {
  expect(
    dataAuditCsvHref("all", {
      bucket: "audit logs",
      outcome: "refused",
      limit: 50,
      cursor: "abc",
    })
  ).toBe("/api/guardian/data/audit.csv?bucket=audit+logs&outcome=refused")

  expect(
    dataAuditCsvHref("realm/1", {
      op: "PUT",
      from: "2026-12-01T00:00:00.000Z",
    })
  ).toBe("/api/guardian/realms/realm%2F1/data/audit.csv?op=PUT&from=2026-12-01T00%3A00%3A00.000Z")

  expect(dataS3DownloadHref("r-1", "s-2", "logs", "dir/a b.txt")).toBe(
    "/api/guardian/realms/r-1/data/s3/sessions/s-2/buckets/logs/object?key=dir%2Fa+b.txt"
  )
})

test("read() surfaces clean gateway error for non-JSON 502/503/504 HTML bodies and jsonBody sends Accept: application/json", async () => {
  expect(jsonBody({ ok: true }).headers).toEqual({
    Accept: "application/json",
    "Content-Type": "application/json",
  })

  for (const status of [502, 503, 504]) {
    const htmlRes = new Response("<html><title>Bad gateway</title></html>", {
      status,
      headers: { "content-type": "text/html; charset=UTF-8" },
    })
    await expect(read(htmlRes)).rejects.toMatchObject({
      status,
      message: `The upstream gateway returned HTTP ${status} (no JSON error body). Try again in a moment.`,
    })
  }

  const jsonRes = new Response(JSON.stringify({ message: "Bridge dial failed" }), {
    status: 503,
    headers: { "content-type": "application/json" },
  })
  await expect(read(jsonRes)).rejects.toMatchObject({
    status: 503,
    message: "Bridge dial failed",
  })

  expect(proxyErrorResponseStatus(502, "application/json; charset=utf-8")).toEqual({
    status: 503,
    upstreamStatus: "502",
  })
  expect(proxyErrorResponseStatus(502, "application/problem+json")).toEqual({
    status: 503,
    upstreamStatus: "502",
  })
  expect(proxyErrorResponseStatus(502, "text/html")).toEqual({ status: 502 })
  expect(proxyErrorResponseStatus(502, null)).toEqual({ status: 502 })
  expect(proxyErrorResponseStatus(504, "application/json")).toEqual({
    status: 503,
    upstreamStatus: "504",
  })
  expect(proxyErrorResponseStatus(500, "application/json")).toEqual({ status: 500 })

  // read() restores ApiError.status from X-Guardian-Upstream-Status so isServiceUnavailable stays false.
  const remapped502 = new Response(JSON.stringify({ message: "Bridge dial failed" }), {
    status: 503,
    headers: { "content-type": "application/json", "X-Guardian-Upstream-Status": "502" },
  })
  try {
    await read(remapped502)
    throw new Error("expected read() to throw")
  } catch (err) {
    expect(err).toMatchObject({ status: 502, message: "Bridge dial failed" })
    expect(isServiceUnavailable(err)).toBe(false)
  }

  const real503 = new Response(JSON.stringify({ message: "Prometheus down" }), {
    status: 503,
    headers: { "content-type": "application/json" },
  })
  try {
    await read(real503)
    throw new Error("expected read() to throw")
  } catch (err) {
    expect(isServiceUnavailable(err)).toBe(true)
  }
})

test("policyGrantsBridgeAdmin handles realmPath, deny overrides, and taint/id exclusions; realmAnchorPath walks ancestors; summarizeDataAclRule formats redacted taints", () => {
  const realms = [
    { id: "root", parent: null, anchorRealmId: "realm1root" },
    { id: "office", parent: "root", anchorRealmId: "realm1office" },
    { id: "field", parent: "root", anchorRealmId: "realm1field" },
  ]
  const officePath = realmAnchorPath(realms, "office")
  expect(officePath).toEqual(["realm1office", "realm1root"])

  expect(policyGrantsBridgeAdmin({ defaultDeny: false, rules: [] }, officePath)).toBe(true)
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: false,
        rules: [{ id: "deny-all", action: "deny", peerKind: "any", ops: ["admin"], priority: 200 }],
      },
      officePath
    )
  ).toBe(false)
  expect(policyGrantsBridgeAdmin({ defaultDeny: true, rules: [] }, officePath)).toBe(false)
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: true,
        rules: [{ id: "r1", action: "allow", peerKind: "id", peerId: "anchor1abc", ops: ["admin"], priority: 100 }],
      },
      officePath
    )
  ).toBe(false)
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: true,
        rules: [{ id: "r1", action: "allow", peerKind: "realm", realmId: "realm1field", ops: ["admin"], priority: 100 }],
      },
      officePath
    )
  ).toBe(false)
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: true,
        rules: [{ id: "r1", action: "allow", peerKind: "taint", taint: "ops", ops: ["admin"], priority: 100 }],
      },
      officePath
    )
  ).toBe(false)
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: true,
        rules: [
          { id: "d1", action: "deny", peerKind: "any", ops: ["admin"], priority: 200 },
          { id: "r1", action: "allow", peerKind: "realm", realmId: "realm1office", ops: ["admin"], priority: 100 },
        ],
      },
      officePath
    )
  ).toBe(false)
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: true,
        rules: [
          { id: "r1", action: "allow", peerKind: "realm", realmId: "realm1root", ops: ["get", "admin"], priority: 100 },
        ],
      },
      officePath
    )
  ).toBe(true)
  // Equal-priority tie-break: deny beats allow.
  expect(
    policyGrantsBridgeAdmin(
      {
        defaultDeny: false,
        rules: [
          { id: "a1", action: "allow", peerKind: "realm", realmId: "realm1office", ops: ["admin"], priority: 100 },
          { id: "d1", action: "deny", peerKind: "any", ops: ["admin"], priority: 100 },
        ],
      },
      officePath
    )
  ).toBe(false)
  expect(
    sortDataAclRules([
      { id: "low-any", action: "deny", peerKind: "any", ops: ["admin"], priority: 100 },
      { id: "tie-allow", action: "allow", peerKind: "realm", realmId: "realm1office", ops: ["get"], priority: 200 },
      { id: "tie-deny", action: "deny", peerKind: "id", peerId: "anchor1a", ops: ["get"], priority: 200 },
      { id: "high-id", action: "deny", peerKind: "id", peerId: "anchor1b", ops: ["admin"], priority: 300 },
    ]).map((r) => r.id)
  ).toEqual(["high-id", "tie-deny", "tie-allow", "low-any"])

  const realmMap = new Map([["realm1office", "office"]])
  const nodeMap = new Map([["anchor1abc", "ws-ops-01"]])
  expect(
    summarizeDataAclRule(
      { id: "r1", action: "allow", peerKind: "realm", realmId: "realm1office", ops: ["get", "admin"], priority: 100 },
      realmMap,
      nodeMap
    )
  ).toBe("Allow realm office: get, admin")
  expect(
    summarizeDataAclRule(
      { id: "r2", action: "deny", peerKind: "id", peerId: "anchor1abc", keyPrefix: "canary/", ops: ["delete"], priority: 200 },
      realmMap,
      nodeMap
    )
  ).toBe("Deny node ws-ops-01 (canary/): delete")
  expect(
    summarizeDataAclRule(
      { id: "r3", action: "allow", peerKind: "taint", taint: "", ops: ["get"], priority: 100 },
      realmMap,
      nodeMap
    )
  ).toBe("Allow Compartment (redacted): get")
})

test("uploadS3Object handles single-PUT, multipart progress+complete, abort-on-failure, session-expiry rewrite, and AbortSignal skip", async () => {
  // 1. Single-PUT (<= threshold)
  const singleCalls: { method: string; url: string }[] = []
  const singleProgress: S3UploadProgress[] = []
  const smallFile = new File(["hello"], "small.txt", { type: "text/plain" })
  const singleOut = await uploadS3Object(
    "office",
    "s-1",
    "logs",
    {
      key: "dir/small.txt",
      file: smallFile,
      multipartThresholdBytes: 10,
      onProgress: (p) => singleProgress.push(p),
    },
    async (input, init) => {
      singleCalls.push({ method: init?.method ?? "GET", url: String(input) })
      return new Response(JSON.stringify({ bucket: "logs", key: "dir/small.txt", etag: '"s1"' }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
  )
  expect(singleOut.etag).toBe('"s1"')
  expect(singleCalls).toEqual([
    { method: "PUT", url: "/api/guardian/realms/office/data/s3/sessions/s-1/buckets/logs/object?key=dir%2Fsmall.txt" },
  ])
  expect(singleProgress).toEqual([
    { loaded: 0, total: 5, part: 1, totalParts: 1 },
    { loaded: 5, total: 5, part: 1, totalParts: 1 },
  ])

  // 2. Multipart (> threshold): initiate -> 3 sequential sliced PUTs -> complete with progress
  const mpCalls: { method: string; url: string; bodyLen?: number; bodyText?: string }[] = []
  const mpProgress: S3UploadProgress[] = []
  const bigFile = new File([new Uint8Array(10)], "big.msi", { type: "application/x-msdownload" })
  const mpOut = await uploadS3Object(
    "office",
    "s-1",
    "logs",
    {
      key: "big.msi",
      file: bigFile,
      multipartThresholdBytes: 4,
      partSizeBytes: 4,
      onProgress: (p) => mpProgress.push(p),
    },
    async (input, init) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      const bodyLen = init?.body instanceof Blob ? init.body.size : undefined
      const bodyText = typeof init?.body === "string" ? init.body : undefined
      mpCalls.push({ method, url, bodyLen, bodyText })
      if (method === "POST" && url.includes("/uploads?")) {
        return new Response(JSON.stringify({ bucket: "logs", key: "big.msi", uploadId: "up-1" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        })
      }
      if (method === "PUT" && url.includes("/parts/")) {
        const pn = Number(url.match(/\/parts\/(\d+)/)?.[1])
        return new Response(JSON.stringify({ partNumber: pn, etag: `"e-${pn}"` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ bucket: "logs", key: "big.msi", etag: '"final"' }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
  )
  expect(mpOut.etag).toBe('"final"')
  expect(mpCalls.map((c) => c.method)).toEqual(["POST", "PUT", "PUT", "PUT", "POST"])
  expect(mpCalls.slice(1, 4).map((c) => c.bodyLen)).toEqual([4, 4, 2])
  expect(JSON.parse(mpCalls[4].bodyText ?? "{}")).toEqual({
    parts: [
      { partNumber: 1, etag: '"e-1"' },
      { partNumber: 2, etag: '"e-2"' },
      { partNumber: 3, etag: '"e-3"' },
    ],
  })
  expect(mpProgress).toEqual([
    { loaded: 0, total: 10, part: 1, totalParts: 3 },
    { loaded: 4, total: 10, part: 1, totalParts: 3 },
    { loaded: 8, total: 10, part: 2, totalParts: 3 },
    { loaded: 10, total: 10, part: 3, totalParts: 3 },
  ])

  // 3. Mid-upload session expiry triggers best-effort DELETE abort and rewrites message
  const abortCalls: string[] = []
  await expect(
    uploadS3Object(
      "office",
      "s-1",
      "logs",
      { key: "big.msi", file: bigFile, multipartThresholdBytes: 4, partSizeBytes: 5 },
      async (input, init) => {
        const url = String(input)
        const method = init?.method ?? "GET"
        if (method === "POST") {
          return new Response(JSON.stringify({ bucket: "logs", key: "big.msi", uploadId: "up-exp" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          })
        }
        if (method === "PUT") {
          return new Response(JSON.stringify({ message: "S3 session expired." }), {
            status: 404,
            headers: { "content-type": "application/json" },
          })
        }
        abortCalls.push(`${method} ${url}`)
        return new Response(null, { status: 204 })
      }
    )
  ).rejects.toMatchObject({
    status: 404,
    message: "S3 session expired during upload. Reconnect and retry the upload.",
  })
  expect(abortCalls).toEqual([
    "DELETE /api/guardian/realms/office/data/s3/sessions/s-1/buckets/logs/uploads/up-exp?key=big.msi",
  ])

  // 4. Aborted AbortSignal skips doomed DELETE abort
  const ac = new AbortController()
  const abortedDeletes: string[] = []
  await expect(
    uploadS3Object(
      "office",
      "s-1",
      "logs",
      { key: "big.msi", file: bigFile, multipartThresholdBytes: 4, partSizeBytes: 5, signal: ac.signal },
      async (input, init) => {
        const method = init?.method ?? "GET"
        if (method === "POST") {
          return new Response(JSON.stringify({ bucket: "logs", key: "big.msi", uploadId: "up-ab" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          })
        }
        if (method === "PUT") {
          ac.abort()
          throw new DOMException("Aborted", "AbortError")
        }
        abortedDeletes.push(String(input))
        return new Response(null, { status: 204 })
      }
    )
  ).rejects.toThrow()
  expect(abortedDeletes).toEqual([])
})

test("rsProfileForEligibleCount matches anchor erasure.ProfileForNodes across 0..12", () => {
  expect(INLINE_THRESHOLD_BYTES).toBe(64 * 1024)
  expect(rsProfileForEligibleCount(0)).toBeNull()
  expect(rsProfileForEligibleCount(-2)).toBeNull()
  expect(rsProfileForEligibleCount(1)).toEqual({ data: 1, parity: 0, total: 1, label: "RS(1, 0)", tolerance: 0 })
  expect(rsProfileForEligibleCount(2)).toEqual({ data: 1, parity: 1, total: 2, label: "RS(1, 1)", tolerance: 1 })
  expect(rsProfileForEligibleCount(3)).toEqual({ data: 2, parity: 1, total: 3, label: "RS(2, 1)", tolerance: 1 })
  expect(rsProfileForEligibleCount(4)).toEqual({ data: 2, parity: 2, total: 4, label: "RS(2, 2)", tolerance: 2 })
  expect(rsProfileForEligibleCount(5)).toEqual({ data: 2, parity: 2, total: 4, label: "RS(2, 2)", tolerance: 2 })
  expect(rsProfileForEligibleCount(6)).toEqual({ data: 4, parity: 2, total: 6, label: "RS(4, 2)", tolerance: 2 })
  expect(rsProfileForEligibleCount(12)).toEqual({ data: 4, parity: 2, total: 6, label: "RS(4, 2)", tolerance: 2 })
})

test("evaluateBucketResidency enforces OR within realms/taints, AND between both, redaction, and warnings", () => {
  const realms = [
    { id: "office", name: "Office", anchorRealmId: "realm1office" },
    { id: "field", name: "Field", anchorRealmId: "realm1field" },
    { id: "lab", name: "Lab", anchorRealmId: "realm1lab" },
  ]
  const mkNode = (overrides: Record<string, unknown>) =>
    ({
      id: "n-1",
      realmId: "office",
      name: "n-1",
      anchorId: "anchor1n1",
      role: "member",
      dataNode: true,
      dataZone: "zone-a",
      dataS3Endpoint: "overlay:9000",
      status: "active",
      online: true,
      lastSeen: "2026-09-24T00:00:00Z",
      compartments: [],
      compartmentsRedacted: false,
      storedBytes: 100,
      availableBytes: 1000,
      maxBytes: 1100,
      diskFreeBytes: 2000,
      diskTotalBytes: 4000,
      objects: 10,
      shards: 20,
      buckets: 1,
      activeStreams: 0,
      ...overrides,
    }) as Parameters<typeof evaluateBucketResidency>[0][number]

  const nodes = [
    mkNode({ id: "n1", realmId: "office", dataZone: "zone-a", compartments: ["finance", "prod"], online: true }),
    mkNode({ id: "n2", realmId: "office", dataZone: "zone-b", compartments: ["ops"], online: true }),
    mkNode({ id: "n3", realmId: "field", dataZone: "zone-c", compartments: ["finance"], online: false }),
    mkNode({ id: "n4", realmId: "lab", dataZone: "zone-d", compartments: ["dev"], online: true }),
    mkNode({ id: "n5", realmId: "office", dataZone: "zone-a", compartments: ["finance"], status: "revoked" }),
    mkNode({ id: "n6", realmId: "office", dataZone: "zone-a", compartments: ["finance"], dataNode: false }),
  ]

  // Empty policy matches all 4 active data nodes across 4 zones
  const all = evaluateBucketResidency(nodes, realms, {})
  expect(all.eligibleNodes.map((n) => n.id)).toEqual(["n1", "n2", "n3", "n4"])
  expect(all.onlineEligibleCount).toBe(3)
  expect(all.zones).toEqual(["zone-a", "zone-b", "zone-c", "zone-d"])
  expect(all.rsProfile?.label).toBe("RS(2, 2)")
  expect(all.redacted).toBe(false)
  expect(all.warningTone).toBe("ok")
  expect(all.warningText).toBeNull()

  // OR within realms
  const byRealm = evaluateBucketResidency(nodes, realms, {
    residencyRealms: ["realm1office", "realm1field"],
  })
  expect(byRealm.eligibleNodes.map((n) => n.id)).toEqual(["n1", "n2", "n3"])

  // OR within taints
  const byTaint = evaluateBucketResidency(nodes, realms, {
    residencyTaints: ["finance", "dev"],
  })
  expect(byTaint.eligibleNodes.map((n) => n.id)).toEqual(["n1", "n3", "n4"])

  // AND between realms and taints (also covers offline < k warning when 2 nodes RS(1,1) -> wait 2 nodes has k=1, so use 3 nodes with 1 online vs k=2)
  const realmAndTaint = evaluateBucketResidency(nodes, realms, {
    residencyRealms: ["realm1office", "realm1field"],
    residencyTaints: ["finance"],
  })
  expect(realmAndTaint.eligibleNodes.map((n) => n.id)).toEqual(["n1", "n3"])
  expect(realmAndTaint.onlineEligibleCount).toBe(1)
  expect(realmAndTaint.rsProfile?.label).toBe("RS(1, 1)")
  expect(realmAndTaint.warningTone).toBe("ok")

  // 0 eligible -> bad
  const none = evaluateBucketResidency(nodes, realms, {
    residencyRealms: ["realm1lab"],
    residencyTaints: ["finance"],
  })
  expect(none.eligibleNodes).toEqual([])
  expect(none.rsProfile).toBeNull()
  expect(none.warningTone).toBe("bad")
  expect(none.warningText).toBe("No active storage nodes match this residency policy.")

  // 1 eligible -> bad
  const one = evaluateBucketResidency(nodes, realms, {
    residencyRealms: ["realm1lab"],
  })
  expect(one.eligibleNodes.map((n) => n.id)).toEqual(["n4"])
  expect(one.rsProfile?.label).toBe("RS(1, 0)")
  expect(one.warningTone).toBe("bad")
  expect(one.warningText).toBe("Single eligible node (RS(1, 0)): zero node failure tolerance.")

  // Single zone >= 2 -> warn
  const singleZone = evaluateBucketResidency(
    [
      mkNode({ id: "z1", dataZone: "site-a", online: true }),
      mkNode({ id: "z2", dataZone: "site-a", online: true }),
    ],
    realms,
    {}
  )
  expect(singleZone.zones).toEqual(["site-a"])
  expect(singleZone.warningTone).toBe("warn")
  expect(singleZone.warningText).toBe("All eligible nodes sit in a single zone.")

  // Fewer online than k -> warn (3 nodes -> RS(2,1) requires k=2 online)
  const underK = evaluateBucketResidency(
    [
      mkNode({ id: "o1", dataZone: "z1", online: true }),
      mkNode({ id: "o2", dataZone: "z2", online: false }),
      mkNode({ id: "o3", dataZone: "z3", online: null }),
    ],
    realms,
    {}
  )
  expect(underK.rsProfile?.data).toBe(2)
  expect(underK.onlineEligibleCount).toBe(1)
  expect(underK.warningTone).toBe("warn")
  expect(underK.warningText).toBe("Fewer eligible nodes are currently online than required data shards.")

  // taintsRedacted on spec -> never guesses, sets redacted: true
  const specRedacted = evaluateBucketResidency(nodes, realms, {
    residencyRealms: ["realm1office"],
    taintsRedacted: true,
  })
  expect(specRedacted.redacted).toBe(true)
  expect(specRedacted.eligibleNodes.map((n) => n.id)).toEqual(["n1", "n2"])
  expect(specRedacted.warningText).toMatch(/redacted/i)

  // compartmentsRedacted on realm-matching nodes when residencyTaints is non-empty -> redacted: true
  const nodeRedacted = evaluateBucketResidency(
    [
      mkNode({ id: "r1", realmId: "office", dataZone: "z1", compartments: [], compartmentsRedacted: true }),
      mkNode({ id: "r2", realmId: "office", dataZone: "z2", compartments: [], compartmentsRedacted: true }),
    ],
    realms,
    { residencyRealms: ["realm1office"], residencyTaints: ["finance"] }
  )
  expect(nodeRedacted.redacted).toBe(true)
  expect(nodeRedacted.warningText).toMatch(/redacted/i)
})

test("evaluateBucketResidency walks hierarchical realmPath ancestry and guards against parent cycles", () => {
  const realms = [
    { id: "g", name: "Root", anchorRealmId: "realm1root", parent: null },
    { id: "office", name: "Office", anchorRealmId: "realm1office", parent: "g" },
    { id: "eng", name: "Engineering", anchorRealmId: "realm1eng", parent: "office" },
    { id: "cycle-a", name: "Cycle A", anchorRealmId: "realm1cyclea", parent: "cycle-b" },
    { id: "cycle-b", name: "Cycle B", anchorRealmId: "realm1cycleb", parent: "cycle-a" },
  ]
  const mkNode = (id: string, realmId: string, dataZone: string) =>
    ({
      id,
      realmId,
      name: id,
      anchorId: `anchor1${id}`,
      role: "member",
      dataNode: true,
      dataZone,
      dataS3Endpoint: "overlay:9000",
      status: "active",
      online: true,
      lastSeen: "2026-09-24T00:00:00Z",
      compartments: [],
      compartmentsRedacted: false,
      storedBytes: 100,
      availableBytes: 1000,
      maxBytes: 1100,
      diskFreeBytes: 2000,
      diskTotalBytes: 4000,
      objects: 10,
      shards: 20,
      buckets: 1,
      activeStreams: 0,
    }) as Parameters<typeof evaluateBucketResidency>[0][number]

  const nodes = [
    mkNode("n-eng", "eng", "z1"),
    mkNode("n-office", "office", "z2"),
    mkNode("n-cycle", "cycle-a", "z3"),
  ]

  // Root anchorRealmId matches descendants via parent chain (matches anchor slices.Contains(realmPath, want))
  const rootMatch = evaluateBucketResidency(nodes, realms, { residencyRealms: ["realm1root"] })
  expect(rootMatch.eligibleNodes.map((n) => n.id)).toEqual(["n-eng", "n-office"])

  // Mid-level parent realm matches descendant
  const parentMatch = evaluateBucketResidency(nodes, realms, { residencyRealms: ["realm1office"] })
  expect(parentMatch.eligibleNodes.map((n) => n.id)).toEqual(["n-eng", "n-office"])

  // Cycle terminates cleanly and matches cycle members without hanging
  const cycleMatch = evaluateBucketResidency(nodes, realms, { residencyRealms: ["realm1cycleb"] })
  expect(cycleMatch.eligibleNodes.map((n) => n.id)).toEqual(["n-cycle"])

  const cycleMiss = evaluateBucketResidency(nodes, realms, { residencyRealms: ["realm1nonexistent"] })
  expect(cycleMiss.eligibleNodes).toEqual([])
})

test("resolveRealmName and formatResidencySummary resolve anchorRealmId and id consistently", () => {
  const realms = [
    { id: "office", name: "Office", anchorRealmId: "realm1office0000000000" },
    { id: "field", name: "Field", anchorRealmId: "realm1field00000000000" },
  ]
  expect(resolveRealmName(realms, "realm1office0000000000")).toBe("Office")
  expect(resolveRealmName(realms, "field")).toBe("Field")
  expect(resolveRealmName(realms, "realm1unknown00000000000000")).toMatch(/^realm1/)

  expect(formatResidencySummary(realms, [], [])).toBe("Any storage node")
  expect(formatResidencySummary(realms, ["realm1office0000000000"], ["restricted"])).toBe(
    "realm: Office, taint: restricted"
  )
  expect(
    formatResidencySummary(realms, ["office"], ["restricted"], { taintsRedacted: true })
  ).toBe("Redacted (read-only)")
})

test("isIdpRuleId and idpMappingPrefixFromRuleId parse lowercase idp-<8hex>-* identifiers strictly", () => {
  expect(isIdpRuleId("idp-33333333-1")).toBe(true)
  expect(isIdpRuleId("IDP-AABBCCDD-rule")).toBe(false)
  expect(isIdpRuleId("idp-AABBCCDD-rule")).toBe(false)
  expect(isIdpRuleId("idp-1234567-1")).toBe(false)
  expect(isIdpRuleId("allow-office-read")).toBe(false)
  expect(isIdpRuleId(null)).toBe(false)
  expect(isIdpRuleId(undefined)).toBe(false)

  expect(idpMappingPrefixFromRuleId("idp-33333333-1")).toBe("33333333")
  expect(idpMappingPrefixFromRuleId("IDP-AABBCCDD-rule")).toBeNull()
  expect(idpMappingPrefixFromRuleId("idp-AABBCCDD-rule")).toBeNull()
  expect(idpMappingPrefixFromRuleId("idp-xyz12345-1")).toBeNull()
  expect(idpMappingPrefixFromRuleId(null)).toBeNull()
})

test("uploadS3Object sends sanitized x-amz-meta-* headers on single and multipart uploads and rejects invalid keys", async () => {
  const seenHeaders: Array<{ method: string; headers: Headers }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const method = init?.method ?? "GET"
    seenHeaders.push({ method, headers: new Headers(init?.headers) })
    const url = String(input)
    if (method === "POST" && url.includes("/uploads?")) {
      return new Response(JSON.stringify({ bucket: "b", key: "k", uploadId: "u1" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      })
    }
    if (method === "PUT" && url.includes("/parts/")) {
      return new Response(JSON.stringify({ partNumber: 1, etag: '"e1"' }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return new Response(JSON.stringify({ bucket: "b", key: "k", etag: '"ok"' }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }

  const small = new File(["hi"], "hi.txt", { type: "text/plain" })
  await uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { Owner: "secops", "env-tag": "prod" } }, fakeFetch)
  expect(seenHeaders[0].method).toBe("PUT")
  expect(seenHeaders[0].headers.get("x-amz-meta-owner")).toBe("secops")
  expect(seenHeaders[0].headers.get("x-amz-meta-env-tag")).toBe("prod")

  seenHeaders.length = 0
  const big = new File(["abcdef"], "big.bin")
  await uploadS3Object(
    "office",
    "s-1",
    "b",
    { key: "big.bin", file: big, multipartThresholdBytes: 2, partSizeBytes: 6, userMeta: { Classification: "internal" } },
    fakeFetch
  )
  expect(seenHeaders[0].method).toBe("POST")
  expect(seenHeaders[0].headers.get("x-amz-meta-classification")).toBe("internal")

  // Invalid keys fail client-side before fetch is called
  seenHeaders.length = 0
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { "": "x" } }, fakeFetch)
  ).rejects.toThrow(/metadata key/i)
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { "bad key": "x" } }, fakeFetch)
  ).rejects.toThrow(/metadata key/i)
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { ok: "bad\nval" } }, fakeFetch)
  ).rejects.toThrow(/control/i)

  // Limit, duplicate, and Latin-1 ByteString checks before fetch is called
  const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "v"]))
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: tooMany }, fakeFetch)
  ).rejects.toThrow(/32/)
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { ["a".repeat(129)]: "v" } }, fakeFetch)
  ).rejects.toThrow(/128/)
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { ok: "x".repeat(1025) } }, fakeFetch)
  ).rejects.toThrow(/1024/)
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { Owner: "a", owner: "b" } }, fakeFetch)
  ).rejects.toThrow(/duplicate/i)
  await expect(
    uploadS3Object("office", "s-1", "b", { key: "hi.txt", file: small, userMeta: { dash: "a—b" } }, fakeFetch)
  ).rejects.toThrow(/latin-1|bytestring/i)
  expect(seenHeaders).toEqual([])
})

test("fetchS3ObjectsPage passes maxKeys and continuationToken query params", async () => {
  let calledUrl = ""
  await fetchS3ObjectsPage(
    "office",
    "s-1",
    "classified-intel",
    "reports/",
    { maxKeys: 2, continuationToken: "2" },
    async (input) => {
      calledUrl = String(input)
      return new Response(
        JSON.stringify({
          name: "classified-intel",
          prefix: "reports/",
          delimiter: "/",
          keyCount: 0,
          maxKeys: 2,
          isTruncated: false,
          nextContinuationToken: null,
          contents: [],
          commonPrefixes: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
  )
  expect(calledUrl).toBe(
    "/api/guardian/realms/office/data/s3/sessions/s-1/buckets/classified-intel/objects?prefix=reports%2F&delimiter=%2F&maxKeys=2&continuationToken=2"
  )
})

test("validateS3UserMeta accepts valid positive and boundary inputs", () => {
  expect(validateS3UserMeta(undefined)).toEqual({ ok: true, entries: {} })
  expect(validateS3UserMeta({})).toEqual({ ok: true, entries: {} })

  // Exactly 32 headers, key length 128, value length 1024, Latin-1 upper bound (0xFF), lowercase normalization
  const exact32 = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`Key-${i}`, `val-${i}`]))
  const res32 = validateS3UserMeta(exact32)
  expect(res32.ok).toBe(true)
  if (res32.ok) {
    expect(Object.keys(res32.entries)).toHaveLength(32)
    expect(res32.entries["key-0"]).toBe("val-0")
  }

  const maxKey = "a".repeat(128)
  const maxVal = "v".repeat(1024)
  expect(validateS3UserMeta({ [maxKey]: maxVal, latin1: "caf\u00e9-\u00ff" })).toEqual({
    ok: true,
    entries: { [maxKey]: maxVal, latin1: "caf\u00e9-\u00ff" },
  })
})

test("createFixtureS3 returns 404 NoSuchBucket on missing bucket delete and isolates sessions across realms", () => {
  const nodes = [
    {
      id: "n-office-1",
      realmId: "office",
      name: "ws-ops-01",
      status: "active",
      dataNode: true,
      hasSavedS3Credentials: true,
      dataS3AccessKeyId: "VN00OFFICE",
      overlayIpv6: "fd78::1",
      dataS3Endpoint: "overlay:9000",
    },
    {
      id: "n-field-1",
      realmId: "field",
      name: "ws-field-01",
      status: "active",
      dataNode: true,
      hasSavedS3Credentials: true,
      dataS3AccessKeyId: "VN00FIELD",
      overlayIpv6: "fd78::2",
      dataS3Endpoint: "overlay:9000",
    },
  ] as Parameters<typeof createFixtureS3>[0]["nodes"] extends () => infer T ? T : never

  const s3 = createFixtureS3({
    nodes: () => nodes,
    updateNode: () => {},
    buckets: () => [],
    refusal: (status, message) => Object.assign(new Error(message), { status }),
  })

  const officeSession = s3.openSession("office", { nodeId: "n-office-1" })
  expect(() => s3.deleteBucket("office", officeSession.sessionId, "does-not-exist")).toThrow(
    expect.objectContaining({ status: 404, message: expect.stringMatching(/NoSuchBucket/) })
  )

  // Cross-realm isolation: office session cannot be used against "field" realm
  expect(() => s3.listBuckets("field", officeSession.sessionId)).toThrow(
    expect.objectContaining({ status: 404 })
  )
  expect(() => s3.listObjects("field", officeSession.sessionId, "classified-intel")).toThrow(
    expect.objectContaining({ status: 404 })
  )
  expect(() => s3.headObject("field", officeSession.sessionId, "classified-intel", "index.json")).toThrow(
    expect.objectContaining({ status: 404 })
  )
  expect(() => s3.putObject("field", officeSession.sessionId, "classified-intel", "x.txt", 1, "text/plain")).toThrow(
    expect.objectContaining({ status: 404 })
  )
  expect(() => s3.deleteObject("field", officeSession.sessionId, "classified-intel", "index.json")).toThrow(
    expect.objectContaining({ status: 404 })
  )
  expect(() => s3.closeSession("field", officeSession.sessionId)).toThrow(
    expect.objectContaining({ status: 404 })
  )

  // Opening a session with a node from another realm is refused
  expect(() => s3.openSession("field", { nodeId: "n-office-1" })).toThrow(
    expect.objectContaining({ status: 404 })
  )

  // Revoked node rejects saveCredentials and openSession with 409 Conflict
  const revokedS3 = createFixtureS3({
    nodes: () => [
      {
        id: "n-revoked-1",
        realmId: "office",
        name: "ws-revoked-01",
        anchorId: "anchor1revoked0000000000000000000000000000000000000",
        role: "storage",
        status: "revoked",
        dataNode: true,
        hasSavedS3Credentials: true,
        dataS3AccessKeyId: "VNREVOKEDKEY",
      } as never,
    ],
    updateNode: () => {},
    buckets: () => [],
    refusal: (status, message) => Object.assign(new Error(message), { status }),
  })
  expect(() =>
    revokedS3.saveCredentials("office", "n-revoked-1", { accessKeyId: "VNA", secretAccessKey: "SK" })
  ).toThrow(expect.objectContaining({ status: 409 }))
  expect(() => revokedS3.openSession("office", { nodeId: "n-revoked-1" })).toThrow(
    expect.objectContaining({ status: 409 })
  )
  // Non-string credential fields are rejected instead of coerced via String(...)
  expect(() =>
    s3.saveCredentials("office", "n-office-1", { accessKeyId: 12345 as unknown, secretAccessKey: "ok" })
  ).toThrow(expect.objectContaining({ status: 400 }))
  expect(() =>
    s3.saveCredentials("office", "n-office-1", { accessKeyId: "VNA", secretAccessKey: {} as unknown })
  ).toThrow(expect.objectContaining({ status: 400 }))
})

test("TAINT regex enforces 64-char limit and allows = and # while rejecting spaces, commas, + and @", () => {
  expect(TAINT.test("a".repeat(64))).toBe(true)
  expect(TAINT.test("a".repeat(65))).toBe(false)
  expect(TAINT.test("tier=gold")).toBe(true)
  expect(TAINT.test("rack#1")).toBe(true)
  expect(TAINT.test("has space")).toBe(false)
  expect(TAINT.test("a,b")).toBe(false)
  expect(TAINT.test("a+b")).toBe(false)
  expect(TAINT.test("a@b")).toBe(false)
})
