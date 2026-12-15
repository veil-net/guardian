import { fixtureCsv, fixtureCsvName, fixturePage } from "@/lib/server/fixture-paging"
import type {
  ApiAuthority,
  ApiAuthorityTier,
  ApiCertificate,
  ApiCertificateDetail,
  ApiCertRequest,
  ApiEndpoint,
  ApiIssued,
  ApiPkiEvent,
  ApiProbeReport,
  CertProfile,
  CertStatus,
  KeyAlgorithm,
} from "@/lib/guardian/api-types"
import { certificatesCsvName, csvLine } from "@/lib/guardian/exports"
import { DAY, getNow, h32 } from "@/lib/guardian/format"
import type { Attachment } from "@/lib/server/fixture-inventory"
import { FixtureRefusal } from "@/lib/server/fixture-refusal"

/**
 * The certificate service as the fixtures answer it: two authorities of the
 * fixture deployment, the certificates they issued to its fleet's names, and the
 * endpoints it probes, with dates around `FIXTURE_NOW`. What the API's conflux
 * would compute — a fingerprint, a chain check — is made up here, stable per name.
 */

/** `GET /pki/certificates/export.csv`'s columns, as the API names them (`pki.controller.ts` `certificatesCsv`). */
const CERTIFICATES_CSV_HEADER = [
  "serial",
  "common_name",
  "names",
  "used_by",
  "key",
  "key_class",
  "authentication",
  "issuer",
  "not_before",
  "not_after",
  "status",
  "revoked_at",
  "revocation_reason",
  "key_origin",
  "issued_at",
  "issued_by",
  "served_on",
]

/** A file to save. */
export class PkiFile {
  constructor(readonly file: Attachment) {}
}

const API = "https://guardian.example.gov"
const EXPIRING = 30 * DAY

/** `n` bytes as conflux prints a serial or a digest, stable for a seed. */
const colonHex = (seed: string, n: number) =>
  Array.from(h32(seed, n), (c, i) => ((c.charCodeAt(0) * 37 + i * 11) % 256).toString(16).padStart(2, "0").toUpperCase()).join(":")

const at = (days: number, hour = 9, minute = 12) => {
  const d = new Date(getNow() + days * DAY)
  d.setUTCHours(hour, minute, 0, 0)
  return d.toISOString()
}

/** A time as conflux writes one: RFC 3339 in UTC, to the second. */
const utc = (iso: string) => iso.replace(/\.\d{3}Z$/, "Z")

const ALG: Record<KeyAlgorithm, { name: string; class: "pqc" | "classical" }> = {
  "ml-dsa-44": { name: "ML-DSA-44", class: "pqc" },
  "ml-dsa-65": { name: "ML-DSA-65", class: "pqc" },
  "ml-dsa-87": { name: "ML-DSA-87", class: "pqc" },
  "ecdsa-p256": { name: "ECDSA P-256", class: "classical" },
  "ecdsa-p384": { name: "ECDSA P-384", class: "classical" },
  "ecdsa-p521": { name: "ECDSA P-521", class: "classical" },
  "rsa-2048": { name: "RSA 2048", class: "classical" },
  "rsa-3072": { name: "RSA 3072", class: "classical" },
  "rsa-4096": { name: "RSA 4096", class: "classical" },
  ed25519: { name: "Ed25519", class: "classical" },
}

function tier(role: "root" | "issuing", subject: string, algorithm: string, signature: string, from: number, years: number, pathLen: number): ApiAuthorityTier {
  return {
    role,
    subject,
    serial: colonHex(subject, 16),
    algorithm,
    keyClass: "pqc",
    signature,
    notBefore: at(from, 9, 0),
    notAfter: at(from + years * 365, 9, 0),
    pathLen,
  }
}

function seedAuthorities(): ApiAuthority[] {
  return [
    {
      id: "a7c1e2d4-5b6f-4a81-9c0d-1e2f3a4b5c01",
      name: "Northern Command",
      slug: "northern-command",
      organization: "Northern Command",
      purpose: null,
      intermediate: true,
      issuer: "Northern Command Issuing CA",
      tiers: [
        tier("root", "CN=Northern Command Root CA,O=Northern Command", "ML-DSA-87", "ML-DSA-87", -111, 10, 1),
        tier("issuing", "CN=Northern Command Issuing CA,O=Northern Command", "ML-DSA-65", "ML-DSA-87", -111, 5, 0),
      ],
      pqcThroughout: true,
      leafDays: 90,
      crlDays: 7,
      crl: { number: 14, publishedAt: at(-1, 9, 51), nextUpdate: at(6, 9, 51), revoked: 2, url: `${API}/ca/northern-command/ca.crl`, rootUrl: `${API}/ca/northern-command/root.crl` },
      counts: { issued: 0, valid: 0, revoked: 0, expired: 0 },
      createdAt: at(-111, 9, 0),
      createdBy: "r.okafor",
    },
    {
      id: "a7c1e2d4-5b6f-4a81-9c0d-1e2f3a4b5c02",
      name: "Lab",
      slug: "lab",
      organization: null,
      purpose: "for the test bench",
      intermediate: false,
      issuer: "Lab Root CA",
      tiers: [tier("root", "CN=Lab Root CA", "ML-DSA-87", "ML-DSA-87", -83, 5, 0)],
      pqcThroughout: true,
      leafDays: 30,
      crlDays: 7,
      crl: { number: 3, publishedAt: at(0, 3, 0), nextUpdate: at(7, 3, 0), revoked: 0, url: `${API}/ca/lab/ca.crl`, rootUrl: null },
      counts: { issued: 0, valid: 0, revoked: 0, expired: 0 },
      createdAt: at(-83, 16, 20),
      createdBy: "m.hale",
    },
  ]
}

type Seed = {
  cn: string
  names?: string[]
  profile: CertProfile
  alg: KeyAlgorithm
  ca: 0 | 1
  /** Days from now it was issued, and it lasts. */
  issued: number
  days: number
  by?: string
  origin?: "request" | "generated"
  revoked?: { days: number; reason: string }
  serial?: string
}

const SEEDS: Seed[] = [
  { cn: "intranet.office.example.gov", names: ["intranet.office.example.gov", "10.20.0.40"], profile: "server", alg: "ml-dsa-65", ca: 0, issued: -2, days: 90, serial: "41:24:71:9C:0E:5B:AA:13:7F:22:C8:61:D0:4E:9A:AB" },
  { cn: "nexus.office.example.gov", profile: "server", alg: "ml-dsa-65", ca: 0, issued: -76, days: 90 },
  { cn: "pkg.office.example.gov", profile: "server", alg: "ml-dsa-87", ca: 0, issued: -26, days: 90 },
  { cn: "ldap.office.example.gov", profile: "server", alg: "ecdsa-p384", ca: 0, issued: -65, days: 90 },
  { cn: "git.office.example.gov", profile: "server", alg: "ml-dsa-65", ca: 0, issued: -81, days: 90, by: "m.hale" },
  { cn: "wiki.office.example.gov", profile: "server", alg: "ml-dsa-65", ca: 0, issued: -40, days: 90, by: "m.hale" },
  { cn: "printer.office.example.gov", names: ["printer.office.example.gov", "10.20.0.60"], profile: "server", alg: "ecdsa-p256", ca: 0, issued: -30, days: 365, origin: "generated" },
  { cn: "gateway-1", profile: "client", alg: "ml-dsa-44", ca: 0, issued: -2, days: 120, origin: "generated" },
  { cn: "gateway-2", profile: "client", alg: "ml-dsa-44", ca: 0, issued: -2, days: 120, origin: "generated" },
  { cn: "ws-ops-01", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -20, days: 90, by: "m.hale" },
  { cn: "ws-ops-02", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -20, days: 90, by: "m.hale" },
  { cn: "ws-ops-03", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -19, days: 90, by: "m.hale" },
  { cn: "ws-ops-04", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -19, days: 90, by: "m.hale" },
  { cn: "rugged-01", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -50, days: 180 },
  { cn: "rugged-02", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -50, days: 180 },
  { cn: "rugged-03", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -49, days: 180 },
  { cn: "rugged-04", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -49, days: 180 },
  { cn: "rugged-05", profile: "client", alg: "ml-dsa-65", ca: 0, issued: -48, days: 180 },
  { cn: "uplink-1", profile: "server+client", alg: "ml-dsa-87", ca: 0, issued: -10, days: 180 },
  { cn: "mail.example.gov", profile: "server", alg: "ml-dsa-65", ca: 0, issued: -60, days: 90, revoked: { days: -6, reason: "superseded" } },
  { cn: "vpn.office.example.gov", profile: "server", alg: "ecdsa-p256", ca: 0, issued: -90, days: 365, revoked: { days: -45, reason: "keyCompromise" } },
  { cn: "staging.office.example.gov", profile: "server", alg: "ml-dsa-65", ca: 0, issued: -100, days: 90 },
  { cn: "bench-1.lab.example.gov", profile: "server", alg: "ml-dsa-65", ca: 1, issued: -33, days: 30, by: "m.hale" },
  { cn: "bench-2.lab.example.gov", profile: "server", alg: "ml-dsa-65", ca: 1, issued: -4, days: 60, by: "r.okafor" },
]

const statusOf = (c: Pick<ApiCertificate, "revokedAt" | "notAfter">): CertStatus => {
  if (c.revokedAt) return "revoked"
  const left = new Date(c.notAfter).getTime() - getNow()
  if (left <= 0) return "expired"
  return left <= EXPIRING ? "expiring" : "valid"
}

/** The fixture fleet's certificate service, one per browser session. */
export function createFixturePki() {
  const authorities = seedAuthorities()
  const certs: ApiCertificate[] = []
  const details = new Map<string, Pick<ApiCertificateDetail, "sha256" | "spkiSha256" | "sourceAddr">>()
  const events: ApiPkiEvent[] = []
  let eventSeq = 0

  const record = (action: string, serial: string | null, actor: string | null, when: string, details: Record<string, unknown> = {}) => {
    events.push({ id: `e-${++eventSeq}`, at: when, actor, action, outcome: "done", authorityId: null, serial, details, message: null, sourceAddr: actor ? "10.4.0.12" : null })
  }

  const issue = (s: Seed): ApiCertificate => {
    const a = authorities[s.ca]
    const issuedAt = at(s.issued, 9, 12)
    const cert: ApiCertificate = {
      serial: s.serial ?? colonHex(s.cn, 16),
      authorityId: a.id,
      issuer: a.issuer,
      commonName: s.cn,
      subject: `CN=${s.cn}`,
      names: s.names ?? (s.profile === "client" ? [] : [s.cn]),
      profile: s.profile,
      keyAlgorithm: ALG[s.alg].name,
      keyClass: ALG[s.alg].class,
      signature: a.intermediate ? "ML-DSA-65" : "ML-DSA-87",
      authentication: ALG[s.alg].class,
      notBefore: new Date(new Date(issuedAt).getTime() - 5 * 60_000).toISOString(),
      notAfter: at(s.issued + s.days, 9, 17),
      status: "valid",
      revokedAt: s.revoked ? at(s.revoked.days, 14, 30) : null,
      revocationReason: s.revoked?.reason ?? null,
      keyOrigin: s.origin ?? "request",
      issuedAt,
      issuedBy: s.by ?? "r.okafor",
      replaces: null,
      replacedBy: null,
      servedOn: [],
      mayChange: true,
    }
    cert.status = statusOf(cert)
    details.set(cert.serial, { sha256: colonHex(`${s.cn}:sha256`, 32), spkiSha256: colonHex(`${s.cn}:spki`, 32), sourceAddr: "10.4.0.12" })
    record("issued", cert.serial, cert.issuedBy, issuedAt, { keyOrigin: cert.keyOrigin, profile: cert.profile })
    if (cert.revokedAt) record("revoked", cert.serial, "r.okafor", cert.revokedAt, { reason: cert.revocationReason })
    return cert
  }
  for (const s of SEEDS) certs.push(issue(s))

  const certBy = (cn: string) => certs.find((c) => c.commonName === cn)!

  const probe = (outcome: ApiEndpoint["outcome"], report: ApiProbeReport) => ({ outcome, report })
  /**
   * The leaf a server sent, as the probe dates and names it whether or not its
   * chain verified: given to the two endpoints serving a certificate from
   * elsewhere, one within 30 days of its end and one comfortable. One watched
   * later is unreachable, and dated by nothing.
   */
  const leaf = (issuer: string, from: number, until: number): ApiProbeReport => ({
    leafNotBefore: utc(at(from, 0, 0)),
    leafNotAfter: utc(at(until, 23, 59)),
    leafIssuer: issuer,
  })
  /** And a certificate from here, which the probe dates too: as its record does, by its issuing CA's name. */
  const leafFromHere = (c: ApiCertificate): ApiProbeReport => ({
    leafNotBefore: utc(c.notBefore),
    leafNotAfter: utc(c.notAfter),
    leafIssuer: authorities.find((a) => a.id === c.authorityId)!.tiers.at(-1)!.subject,
  })
  const endpoints: ApiEndpoint[] = [
    { host: "intranet.office.example.gov", port: 443, cn: "intranet.office.example.gov", origin: "issued" as const, ...probe("holds", { version: "TLS 1.3", cipher: "TLS_AES_128_GCM_SHA256", group: "X25519MLKEM768", groupClass: "hybrid", signature: "ML-DSA-65", signatureClass: "pqc", presentedClass: "pqc", chainValid: true, authentication: "pqc" }) },
    { host: "pkg.office.example.gov", port: 443, cn: "pkg.office.example.gov", origin: "issued" as const, ...probe("holds", { version: "TLS 1.3", cipher: "TLS_AES_256_GCM_SHA384", group: "SecP384r1MLKEM1024", groupClass: "hybrid", signature: "ML-DSA-87", signatureClass: "pqc", presentedClass: "pqc", chainValid: true, authentication: "pqc" }) },
    { host: "nexus.office.example.gov", port: 8443, cn: "nexus.office.example.gov", origin: "operator" as const, ...probe("fails", { version: "TLS 1.3", cipher: "TLS_AES_128_GCM_SHA256", group: "P-384", groupClass: "classical", signature: "ML-DSA-65", signatureClass: "pqc", presentedClass: "pqc", chainValid: true, authentication: "pqc", problem: "classical key exchange: P-384" }) },
    { host: "ldap.office.example.gov", port: 636, cn: "ldap.office.example.gov", origin: "operator" as const, ...probe("fails", { version: "TLS 1.2", cipher: "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384", group: "P-256", groupClass: "classical", signature: "ECDSA P-384", signatureClass: "classical", presentedClass: "classical", chainValid: true, authentication: "classical", problem: "classical key exchange: P-256" }) },
    { host: "mail.example.gov", port: 443, cn: null, origin: "operator" as const, ...probe("fails", { version: "TLS 1.2", cipher: "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256", group: "P-256", groupClass: "classical", signature: "RSA 2048", signatureClass: "classical", presentedClass: "classical", chainValid: false, ...leaf("CN=Example TLS RSA CA,O=Example Trust Services,C=US", -61, 304), problem: "classical key exchange: P-256" }) },
    { host: "guardian.example.gov", port: 443, cn: null, origin: "operator" as const, ...probe("holds", { version: "TLS 1.3", cipher: "TLS_AES_128_GCM_SHA256", group: "X25519MLKEM768", groupClass: "hybrid", signature: "ECDSA P-256", signatureClass: "classical", presentedClass: "classical", chainValid: false, ...leaf("CN=Guardian Internal CA,OU=Internal PKI,O=Guardian Control Plane", -807, 18) }) },
  ].map((e, i) => {
    const served = e.cn ? certBy(e.cn) : null
    const report = served
      ? { ...e.report, peer: `10.20.0.${40 + i}:${e.port}`, leafSerial: served.serial, ...leafFromHere(served) }
      : { ...e.report, peer: `10.20.0.${40 + i}:${e.port}` }
    const endpoint: ApiEndpoint = {
      id: `e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f40${String(i + 10)}`,
      host: e.host,
      port: e.port,
      serverName: null,
      origin: e.origin,
      addedAt: at(-30, 10, 0),
      addedBy: "r.okafor",
      probedAt: at(0, 3 + (i % 2), 42),
      outcome: e.outcome,
      report,
      served: served ? { serial: served.serial, commonName: served.commonName } : null,
    }
    if (served) {
      // Who watched the endpoint when it was said, as the API keeps it on each entry (`details.watchedBy`).
      const watchedBy = endpoint.addedBy
      record("served", served.serial, null, at(-2, 9, 40), { host: e.host, port: e.port, replacing: "ECDSA P-256", watchedBy })
      record(e.outcome === "holds" ? "probe-held" : "probe-failed", served.serial, null, at(-1, 9, 42), { host: e.host, port: e.port, group: report.group, watchedBy })
    }
    return endpoint
  })

  const authorityView = (a: ApiAuthority): ApiAuthority => {
    const mine = certs.filter((c) => c.authorityId === a.id).map((c) => ({ ...c, status: statusOf(c) }))
    const revoked = mine.filter((c) => c.status === "revoked").length
    const expired = mine.filter((c) => c.status === "expired").length
    return {
      ...a,
      crl: { ...a.crl, revoked },
      counts: { issued: mine.length, valid: mine.length - revoked - expired, revoked, expired },
    }
  }

  const certificateView = (c: ApiCertificate): ApiCertificate => ({
    ...c,
    status: statusOf(c),
    replacedBy: certs.find((x) => x.replaces === c.serial)?.serial ?? null,
    servedOn: endpoints
      .filter((e) => e.served?.serial === c.serial)
      .map((e) => ({ id: e.id, host: e.host, port: e.port, serverName: e.serverName })),
    // As the API's: either signs with its authority's key, so anyone but an admin may only for one they issued from an
    // authority they made, judged as the writer (authorship alone: the routes still need the write privileges).
    mayChange: changer === null || (c.issuedBy === changer && authorityOf(c.authorityId).createdBy === changer),
  })
  /** Every certificate as `GET /pki/certificates` lists it: the soonest to end first. */
  const listed = () => [...certs].sort((x, y) => x.notAfter.localeCompare(y.notAfter)).map(certificateView)

  const authorityOf = (id: string) => {
    const a = authorities.find((x) => x.id === id)
    if (!a) throw new FixtureRefusal(404, "Certificate authority not found.")
    return a
  }
  const certOf = (serial: string) => {
    const hex = serial.replace(/:/g, "").toUpperCase()
    const c = certs.find((x) => x.serial.replace(/:/g, "") === hex)
    if (!c) throw new FixtureRefusal(404, "No certificate has that serial number.")
    return c
  }
  const endpointOf = (id: string) => {
    const e = endpoints.find((x) => x.id === id)
    if (!e) throw new FixtureRefusal(404, "Endpoint not found.")
    return e
  }

  /** Who asks: the name a change is recorded under, and a manager's name when they reach only what they made. */
  let actor = "r.okafor"
  let only: string | null = null
  /** Whose renewals and revocations are taken: everyone's (null) for an admin, else the caller's own. */
  let changer: string | null = null
  const mineA = (a: { createdBy: string }) => only === null || a.createdBy === only
  const mineC = (c: { issuedBy: string }) => only === null || c.issuedBy === only
  const mineE = (e: { addedBy: string }) => only === null || e.addedBy === only
  /** As the API's `PkiController` refuses another person's to a manager: not found, as their list never showed it. */
  const ownAuthority = (id: string) => {
    const a = authorityOf(id)
    if (!mineA(a)) throw new FixtureRefusal(404, "Certificate authority not found.")
    return a
  }
  const ownCert = (serial: string) => {
    const c = certOf(serial)
    if (!mineC(c)) throw new FixtureRefusal(404, "No certificate has that serial number.")
    return c
  }
  /** What an endpoint's probe said: a manager reads it of the endpoints they watched when it was said (the API's `ENDPOINT_ACTIONS`). */
  const ENDPOINT_ACTIONS: ReadonlySet<string> = new Set([
    "endpoint-added",
    "endpoint-removed",
    "served",
    "probe-held",
    "probe-failed",
    "probe-unreachable",
  ])
  const watchedBy = (e: ApiPkiEvent) => (e.details as { watchedBy?: unknown } | null)?.watchedBy
  /** Whether a manager sees an event of a certificate's record: one they did, or anything but what another's endpoint said (`endpointEventSeen`). */
  const endpointEventSeen = (e: ApiPkiEvent) => only === null || e.actor === only || !ENDPOINT_ACTIONS.has(e.action) || watchedBy(e) === only
  const ownEndpoint = (id: string) => {
    const e = endpointOf(id)
    if (!mineE(e)) throw new FixtureRefusal(404, "Endpoint not found.")
    return e
  }

  const detail = (c: ApiCertificate): ApiCertificateDetail => {
    const view = certificateView(c)
    const a = authorityOf(c.authorityId)
    const status = view.status
    const problem =
      status === "revoked"
        ? `CN=${c.commonName} is revoked (${c.revocationReason}, ${c.revokedAt!.slice(0, 19).replace("T", " ")})`
        : status === "expired"
          ? `x509: certificate has expired or is not yet valid: current time ${new Date(getNow()).toISOString().slice(0, 19)}Z is after ${c.notAfter.slice(0, 19)}Z`
          : null
    const chainLinks = [
      { subject: c.subject, serial: c.serial, algorithm: c.keyAlgorithm, signature: c.signature, notAfter: c.notAfter, root: false },
      ...[...a.tiers].reverse().map((t) => ({ subject: t.subject, serial: t.serial, algorithm: t.algorithm, signature: t.signature, notAfter: t.notAfter, root: t.role === "root" })),
    ]
    const usage =
      c.profile === "server" ? ["serverAuth"] : c.profile === "client" ? ["clientAuth"] : ["serverAuth", "clientAuth"]
    return {
      ...view,
      ...details.get(c.serial)!,
      keyUsage: c.keyClass === "classical" && c.keyAlgorithm.startsWith("RSA") ? ["digitalSignature", "keyEncipherment"] : ["digitalSignature"],
      extKeyUsage: usage,
      crlUrls: [a.crl.url],
      verification: {
        at: new Date(getNow()).toISOString(),
        valid: problem === null,
        problem,
        name: c.profile !== "client" && c.names.length ? c.names[0] : null,
        purpose: c.profile === "server" ? "server" : c.profile === "client" ? "client" : "any",
        authentication: c.authentication,
        chain: problem && status === "expired" ? [] : chainLinks,
        revocation: chainLinks.slice(0, -1).map((l) => ({
          subject: l.subject,
          status: status === "revoked" && l.serial === c.serial ? "revoked" : "good",
          crlNumber: String(a.crl.number),
        })),
      },
      endpoints: endpoints.filter((e) => e.served?.serial === c.serial),
      events: events.filter((e) => e.serial === c.serial && endpointEventSeen(e)).sort((x, y) => y.at.localeCompare(x.at)),
    }
  }

  const pem = (label: string, seed: string) =>
    `-----BEGIN ${label}-----\n${btoa(h32(seed, 48)).match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`

  const newCert = (ask: {
    authorityId: string
    commonName: string
    names: string[]
    profile: CertProfile
    algorithm: string
    keyClass: "pqc" | "classical"
    origin: "request" | "generated"
    days: number
    replaces: string | null
  }): ApiCertificate => {
    const a = authorityOf(ask.authorityId)
    const issuedAt = new Date(getNow()).toISOString()
    const serial = colonHex(`${ask.commonName}:${issuedAt}:${certs.length}`, 16)
    const names = ask.names.length || ask.profile === "client" ? ask.names : [ask.commonName]
    const cert: ApiCertificate = {
      serial,
      authorityId: a.id,
      issuer: a.issuer,
      commonName: ask.commonName,
      subject: `CN=${ask.commonName}`,
      names,
      profile: ask.profile,
      keyAlgorithm: ask.algorithm,
      keyClass: ask.keyClass,
      signature: a.intermediate ? "ML-DSA-65" : "ML-DSA-87",
      authentication: ask.keyClass === "pqc" && a.pqcThroughout ? "pqc" : "classical",
      notBefore: new Date(getNow() - 5 * 60_000).toISOString(),
      notAfter: new Date(getNow() + ask.days * DAY).toISOString(),
      status: "valid",
      revokedAt: null,
      revocationReason: null,
      keyOrigin: ask.origin,
      issuedAt,
      issuedBy: actor,
      replaces: ask.replaces,
      replacedBy: null,
      servedOn: [],
      mayChange: true,
    }
    certs.push(cert)
    details.set(serial, { sha256: colonHex(`${serial}:sha256`, 32), spkiSha256: colonHex(`${serial}:spki`, 32), sourceAddr: "10.4.0.12" })
    record(ask.replaces ? "renewed" : "issued", serial, actor, issuedAt, { keyOrigin: ask.origin, profile: ask.profile })
    return cert
  }

  /** A server's certificate is watched on its own name, at 443. */
  const watchFor = (c: ApiCertificate): ApiIssued["watching"] => {
    if (c.profile === "client" || c.commonName.includes("*") || !c.names.includes(c.commonName)) return null
    let e = endpoints.find((x) => x.host === c.commonName && x.port === 443)
    if (!e) {
      e = {
        id: `e1f2a3b4-c5d6-4e7f-8a9b-${String(endpoints.length).padStart(12, "0")}`,
        host: c.commonName,
        port: 443,
        serverName: null,
        origin: "issued",
        addedAt: c.issuedAt,
        addedBy: actor,
        probedAt: null,
        outcome: null,
        report: null,
        served: null,
      }
      endpoints.push(e)
    }
    return { id: e.id, host: e.host, port: e.port, serverName: e.serverName }
  }

  const p12 = (seed: string) => btoa(h32(seed, 600))

  /** `/pki/…`, as the API answers it. */
  function route(
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    who: { name: string; mine: boolean; writesAll: boolean } = { name: "r.okafor", mine: false, writesAll: true }
  ): unknown {
    const [, a, id, b, c] = parts
    actor = who.name
    only = who.mine ? who.name : null
    changer = who.writesAll ? null : who.name

    if (a === "toolkit" && method === "GET") return { available: true, reason: null, conflux: "1.1.0" }

    if (a === "authorities") {
      if (!id && method === "GET") return authorities.filter(mineA).map(authorityView)
      if (!id && method === "POST") {
        const ask = body as { name: string; organization?: string; purpose?: string; intermediate: boolean; rootAlgorithm?: KeyAlgorithm; issuingAlgorithm?: KeyAlgorithm; leafDays: number; crlDays: number }
        if (typeof ask.name !== "string" || !ask.name.trim()) throw new FixtureRefusal(400, "name must be a string")
        if (authorities.some((x) => x.name === ask.name)) throw new FixtureRefusal(409, `A certificate authority named ${ask.name} already exists.`)
        const slug = caSlug(ask.name, authorities.map((x) => x.slug))
        const o = ask.organization ? `,O=${ask.organization}` : ""
        const root = ALG[ask.rootAlgorithm ?? "ml-dsa-87"].name
        const issuing = ALG[ask.issuingAlgorithm ?? "ml-dsa-65"].name
        const made: ApiAuthority = {
          id: `a7c1e2d4-5b6f-4a81-9c0d-${String(authorities.length + 1).padStart(12, "0")}`,
          name: ask.name,
          slug,
          organization: ask.organization ?? null,
          purpose: ask.purpose || null,
          intermediate: ask.intermediate,
          issuer: `${ask.name} ${ask.intermediate ? "Issuing CA" : "Root CA"}`,
          tiers: ask.intermediate
            ? [tier("root", `CN=${ask.name} Root CA${o}`, root, root, 0, 10, 1), tier("issuing", `CN=${ask.name} Issuing CA${o}`, issuing, root, 0, 5, 0)]
            : [tier("root", `CN=${ask.name} Root CA${o}`, root, root, 0, 10, 0)],
          pqcThroughout: root.startsWith("ML-DSA") && (!ask.intermediate || issuing.startsWith("ML-DSA")),
          leafDays: ask.leafDays,
          crlDays: ask.crlDays,
          crl: {
            number: 1,
            publishedAt: new Date(getNow()).toISOString(),
            nextUpdate: new Date(getNow() + ask.crlDays * DAY).toISOString(),
            revoked: 0,
            url: `${API}/ca/${slug}/ca.crl`,
            rootUrl: ask.intermediate ? `${API}/ca/${slug}/root.crl` : null,
          },
          counts: { issued: 0, valid: 0, revoked: 0, expired: 0 },
          createdAt: new Date(getNow()).toISOString(),
          createdBy: actor,
        }
        made.tiers.forEach((t) => (t.keyClass = t.algorithm.startsWith("ML-DSA") ? "pqc" : "classical"))
        authorities.push(made)
        return authorityView(made)
      }
      const auth = id ? ownAuthority(id) : null
      if (auth && !b && method === "GET") return authorityView(auth)
      if (auth && !b && method === "PATCH") {
        const change = body as { purpose?: string | null; leafDays?: number; crlDays?: number }
        if (change.purpose !== undefined) auth.purpose = change.purpose || null
        if (change.leafDays !== undefined) auth.leafDays = change.leafDays
        if (change.crlDays !== undefined) auth.crlDays = change.crlDays
        return authorityView(auth)
      }
      if (auth && b === "crl" && method === "POST") {
        const now = new Date(getNow())
        auth.crl = { ...auth.crl, number: auth.crl.number + 1, publishedAt: now.toISOString(), nextUpdate: new Date(now.getTime() + auth.crlDays * DAY).toISOString() }
        record("crl-published", null, actor, now.toISOString(), { number: auth.crl.number })
        return authorityView(auth)
      }
      if (auth && b === "files" && c && method === "GET") {
        if (c === "chain") return new PkiFile({ type: "application/x-pem-file", filename: `${auth.slug}-ca.pem`, text: auth.tiers.map((t) => pem("CERTIFICATE", t.subject)).reverse().join("") })
        if (c === "root") return new PkiFile({ type: "application/x-pem-file", filename: `${auth.slug}-root.pem`, text: pem("CERTIFICATE", auth.tiers[0].subject) })
        if (c === "crl" || c === "root-crl") return new PkiFile({ type: "application/pkix-crl", filename: `${auth.slug}${c === "crl" ? "" : "-root"}.crl`, text: h32(`${auth.slug}:${c}:${auth.crl.number}`, 64) })
      }
    }

    if (a === "requests" && method === "POST") {
      const text = String((body as { request?: string }).request ?? "")
      if (!text.includes("BEGIN CERTIFICATE REQUEST")) {
        throw new FixtureRefusal(400, "conflux rejected the request: the file is not a certificate signing request")
      }
      const out: ApiCertRequest = {
        subject: "CN=new.office.example.gov",
        commonName: "new.office.example.gov",
        key: { algorithm: "ML-DSA-65", class: "pqc" },
        names: ["new.office.example.gov"],
        verifies: true,
        problem: null,
      }
      return out
    }

    if (a === "certificates") {
      if (!id && method === "GET") return listed().filter(mineC)
      // As the API writes it: a line per certificate in the list's order, every cell escaped.
      if (id === "export.csv" && method === "GET") {
        const rows = listed().filter(mineC).map((x) => [
          x.serial,
          x.commonName,
          x.names.join(" "),
          x.profile,
          x.keyAlgorithm,
          x.keyClass,
          x.authentication,
          x.issuer,
          x.notBefore,
          x.notAfter,
          x.status,
          x.revokedAt,
          x.revocationReason,
          x.keyOrigin,
          x.issuedAt,
          x.issuedBy,
          x.servedOn.map((e) => `${e.host}:${e.port}`).join(" "),
        ])
        const text = [CERTIFICATES_CSV_HEADER, ...rows].map(csvLine).join("")
        return new PkiFile({ type: "text/csv; charset=utf-8", filename: certificatesCsvName(), text })
      }
      if (!id && method === "POST") {
        const ask = body as { authorityId: string; request?: string; algorithm?: KeyAlgorithm; passphrase?: string; commonName?: string; names?: string[]; profile: CertProfile; days?: number }
        const a = ownAuthority(ask.authorityId)
        const generated = ask.algorithm !== undefined
        if (generated && (!ask.commonName || !ask.passphrase)) {
          throw new FixtureRefusal(400, "A key generated by guardian requires a common name and a passphrase to protect the key file.")
        }
        if (!generated && !String(ask.request ?? "").includes("BEGIN CERTIFICATE REQUEST")) {
          throw new FixtureRefusal(400, "conflux rejected the request: the file is not a certificate signing request")
        }
        const days = ask.days ?? a.leafDays
        const issuing = a.tiers.at(-1)!
        const most = Math.floor((new Date(issuing.notAfter).getTime() - getNow()) / DAY)
        if (days > most) throw new FixtureRefusal(400, `conflux rejected the request: a certificate may not outlive its issuer: it can be valid for at most ${most} days`)
        const key = generated ? ALG[ask.algorithm!] : { name: "ML-DSA-65", class: "pqc" as const }
        const cert = newCert({
          authorityId: a.id,
          commonName: ask.commonName ?? "new.office.example.gov",
          names: ask.names ?? [],
          profile: ask.profile,
          algorithm: key.name,
          keyClass: key.class,
          origin: generated ? "generated" : "request",
          days,
          replaces: null,
        })
        const out: ApiIssued = { certificate: certificateView(cert), pkcs12: generated ? p12(cert.serial) : null, watching: watchFor(cert) }
        return out
      }
      const cert = id ? ownCert(id) : null
      if (cert && !b && method === "GET") return detail(cert)
      if (cert && b === "files" && c && method === "GET") {
        const base = cert.commonName.toLowerCase().replace(/[^a-z0-9.-]+/g, "-")
        const leaf = pem("CERTIFICATE", cert.serial)
        const a = authorityOf(cert.authorityId)
        if (c === "pem") return new PkiFile({ type: "application/x-pem-file", filename: `${base}.pem`, text: leaf })
        if (c === "chain") return new PkiFile({ type: "application/x-pem-file", filename: `${base}-chain.pem`, text: leaf + (a.intermediate ? pem("CERTIFICATE", a.tiers[1].subject) : "") })
        if (c === "der") return new PkiFile({ type: "application/pkix-cert", filename: `${base}.der`, text: h32(cert.serial, 64) })
        if (c === "ca") return new PkiFile({ type: "application/x-pem-file", filename: `${a.slug}-ca.pem`, text: a.tiers.map((t) => pem("CERTIFICATE", t.subject)).reverse().join("") })
      }
      // As the API's `fromOwnAuthority`: either signs with its authority's key, which is its maker's.
      if (cert && (b === "renew" || b === "revoke") && method === "POST" && !mineA(authorityOf(cert.authorityId)))
        throw new FixtureRefusal(403, "Only whoever made its authority, or an admin, renews or revokes this certificate.")
      if (cert && b === "renew" && method === "POST") {
        const ask = body as { passphrase?: string; days?: number }
        if (cert.revokedAt) throw new FixtureRefusal(409, `${cert.serial} is revoked. Issue a new certificate instead of renewing it.`)
        if (cert.keyOrigin === "generated" && !ask.passphrase) {
          throw new FixtureRefusal(400, "This certificate's key was generated by guardian, so renewal generates a new key. Provide a passphrase to protect the key file.")
        }
        const next = newCert({
          authorityId: cert.authorityId,
          commonName: cert.commonName,
          names: cert.names,
          profile: cert.profile,
          algorithm: cert.keyAlgorithm,
          keyClass: cert.keyClass,
          origin: cert.keyOrigin,
          days: ask.days ?? authorityOf(cert.authorityId).leafDays,
          replaces: cert.serial,
        })
        const out: ApiIssued = { certificate: certificateView(next), pkcs12: cert.keyOrigin === "generated" ? p12(next.serial) : null, watching: null }
        return out
      }
      if (cert && b === "revoke" && method === "POST") {
        if (cert.revokedAt) throw new FixtureRefusal(409, `${cert.serial} is already revoked.`)
        const reason = (body as { reason: string }).reason
        cert.revokedAt = new Date(getNow()).toISOString()
        cert.revocationReason = reason
        const auth = authorityOf(cert.authorityId)
        auth.crl = { ...auth.crl, number: auth.crl.number + 1, publishedAt: cert.revokedAt, nextUpdate: new Date(getNow() + auth.crlDays * DAY).toISOString() }
        record("revoked", cert.serial, actor, cert.revokedAt, { reason, crlNumber: auth.crl.number })
        return certificateView(cert)
      }
    }

    if (a === "endpoints") {
      const watched = () => endpoints.filter(mineE).sort((x, y) => x.host.localeCompare(y.host) || x.port - y.port)
      if (!id && method === "GET") return watched()
      if (id === "probe" && !b && method === "POST") {
        for (const e of watched()) e.probedAt = new Date(getNow()).toISOString()
        return watched()
      }
      if (!id && method === "POST") {
        const ask = body as { host: string; port: number; serverName?: string }
        if (!/^[A-Za-z0-9.:-]+$/.test(ask.host ?? "")) throw new FixtureRefusal(400, "host must be a DNS name or an IP address, not a URL")
        const existing = endpoints.find((e) => e.host === ask.host.toLowerCase() && e.port === ask.port)
        if (existing) {
          throw new FixtureRefusal(
            409,
            only !== null && existing.addedBy !== only
              ? `${ask.host}:${ask.port} is already watched by someone else; an admin sees what it serves.`
              : `${ask.host}:${ask.port} is already watched.`
          )
        }
        const e: ApiEndpoint = {
          id: `e1f2a3b4-c5d6-4e7f-8a9b-${String(endpoints.length + 100).padStart(12, "0")}`,
          host: ask.host.toLowerCase(),
          port: ask.port,
          serverName: ask.serverName ?? null,
          origin: "operator",
          addedAt: new Date(getNow()).toISOString(),
          addedBy: actor,
          probedAt: new Date(getNow()).toISOString(),
          outcome: "unreachable",
          report: { problem: `dial tcp ${ask.host}:${ask.port}: connect: connection refused` },
          served: null,
        }
        endpoints.push(e)
        return e
      }
      const e = id ? ownEndpoint(id) : null
      if (e && b === "probe" && method === "POST") {
        e.probedAt = new Date(getNow()).toISOString()
        return e
      }
      if (e && !b && method === "DELETE") {
        endpoints.splice(endpoints.indexOf(e), 1)
        return {}
      }
    }

    // A manager's: what they did, and what befell the authorities and certificates they made.
    const recorded = () =>
      only === null
        ? events
        : events.filter(
            (e) =>
              e.actor === only ||
              (ENDPOINT_ACTIONS.has(e.action) && watchedBy(e) === only) ||
              authorities.some((x) => x.id === e.authorityId && mineA(x)) ||
              (!ENDPOINT_ACTIONS.has(e.action) && certs.some((x) => x.serial === e.serial && mineC(x)))
          )
    if (a === "events" && method === "GET") return fixturePage(recorded(), query)
    if (a === "events.csv" && method === "GET") {
      return new PkiFile({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName("certificate-events", query),
        text: fixtureCsv(
          ["at", "actor", "action", "outcome", "authority_id", "serial", "details", "message", "source_addr"],
          recorded(),
          query,
          (e) => [e.at, e.actor, e.action, e.outcome, e.authorityId, e.serial, JSON.stringify(e.details), e.message, e.sourceAddr]
        ),
      })
    }

    throw new FixtureRefusal(404, `No fixture for ${method} /${parts.join("/")}.`)
  }

  return route
}

/**
 * An authority's slug, its address under `/ca/`, as the API makes one
 * (`pki.service.ts` `slugOf` and `freeSlug`): the name decomposed, lower case,
 * dashes, at most 40 characters, and `-2`, `-3`… on a slug already taken.
 */
function caSlug(name: string, taken: string[]): string {
  const base =
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "ca"
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`
    if (!taken.includes(slug)) return slug
  }
}
