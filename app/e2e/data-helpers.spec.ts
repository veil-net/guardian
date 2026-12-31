import { expect, test } from "@playwright/test"

import { dataS3DownloadHref, uploadS3Object, type S3UploadProgress } from "@/hooks/use-data-s3"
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
} from "@/lib/guardian/data"
import { isServiceUnavailable, jsonBody, read } from "@/lib/query"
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

test("erasureProfileForNodes maps node counts 1, 2, 3, 4, and 6 to expected RS profiles", () => {
  expect(erasureProfileForNodes(1)).toMatchObject({ k: 1, m: 0, label: "RS(1,0)" })
  expect(erasureProfileForNodes(2)).toMatchObject({ k: 1, m: 1, label: "RS(1,1)" })
  expect(erasureProfileForNodes(3)).toMatchObject({ k: 2, m: 1, label: "RS(2,1)" })
  expect(erasureProfileForNodes(4)).toMatchObject({ k: 2, m: 2, label: "RS(2,2)" })
  expect(erasureProfileForNodes(6)).toMatchObject({ k: 4, m: 2, label: "RS(4,2)" })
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
