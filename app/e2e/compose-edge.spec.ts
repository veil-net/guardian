import { readFileSync } from "node:fs"
import path from "node:path"

import { expect, test } from "@playwright/test"

// A file, not a screen: one project reads it.
test.skip(({ isMobile }) => isMobile, "the same file on every screen")

/**
 * The MCP server stays on the edge (docs/architecture.md): `mcp` is on
 * `guardian-edge` alone, so it reaches PostgreSQL and Prometheus only through
 * the API, holds none of the API's secrets (the seal key, the database's
 * address, its clients' secrets) by a secret, a volume of the secrets
 * directory or an environment entry, and publishes no port, so clients reach
 * it through caddy. Read from `docker-compose.yml` itself, since the app has
 * no YAML parser: a service's block by its indentation, comments skipped, with
 * every block it merges (`<<: *name` or `<<: [*a, *b]`) and every block those
 * merge, and a key in either of YAML's forms (a list below it, or `[…]`
 * inline). A secret is the API's by its name or by the file the top-level
 * `secrets:` reads it from. What it cannot follow fails rather than being
 * skipped: a merge in another form or inside a key, an alias where a key's
 * entries would be, a mounted secret whose file it cannot find or cannot
 * follow (a variable, a path out of the project or an absolute one), and an
 * `extends`, `env_file` or `configs`, whose contents it does not look into.
 */
function compose(): string[] {
  const file = path.resolve(test.info().project.testDir, "../../docker-compose.yml")
  return readFileSync(file, "utf8").split("\n")
}

/** The lines under the line `head`, up to the next at its indentation or less; comments and blank lines skipped. */
function blockAt(lines: string[], head: number): string[] {
  const indent = /^ */.exec(lines[head])![0].length
  const body: string[] = []
  for (const line of lines.slice(head + 1)) {
    if (/^\s*(#|$)/.test(line)) continue
    if (/^ */.exec(line)![0].length <= indent) break
    body.push(line)
  }
  return body
}

/** A service's lines, and those of each block it merges, as the service's own keys. */
function service(lines: string[], name: string): string[] {
  const start = lines.indexOf(`  ${name}:`)
  expect(start, `docker-compose.yml has no ${name} service`).toBeGreaterThan(-1)
  return withMerges(lines, name, blockAt(lines, start), [])
}

/**
 * A block's own keys, then those of each block it merges, in YAML's order of
 * precedence (its own first, then each merge in the order named), so the first
 * of a key is the one compose takes. `seen`: the anchors it is merged from.
 */
function withMerges(lines: string[], name: string, block: string[], seen: string[]): string[] {
  const own: string[] = []
  const merged: string[] = []
  for (const l of block) {
    const merge = /^ {4}<<\s*:\s*(.*?)\s*(#.*)?$/.exec(l)?.[1]
    if (merge === undefined) {
      const nested = /^\s*(- )?<<\s*:/.test(l)
      expect(nested, `${name} merges inside a key (${l.trim()}), which this reader does not follow`).toBe(false)
      own.push(l)
      continue
    }
    const anchors = /^\*[\w-]+$/.test(merge)
      ? [merge.slice(1)]
      : /^\[\s*\*[\w-]+(\s*,\s*\*[\w-]+)*\s*\]$/.test(merge)
        ? merge
            .slice(1, -1)
            .split(",")
            .map((x) => x.trim().slice(1))
        : null
    expect(anchors, `${name} merges ${merge}, which this reader does not follow`).not.toBeNull()
    for (const anchor of anchors!) {
      expect(seen, `${name} merges ${anchor} within itself`).not.toContain(anchor)
      const at = lines.findIndex((x) => new RegExp(`: &${anchor}\\s*$`).test(x))
      expect(at, `docker-compose.yml has no anchor ${anchor}`).toBeGreaterThan(-1)
      // An anchor's keys sit one level in from it, wherever it is: read them at a service's own keys' indentation.
      const body = blockAt(lines, at)
      const indent = /^ */.exec(body[0] ?? "")![0].length
      const keys = body.map((x) => `    ${x.slice(indent)}`)
      merged.push(...withMerges(lines, name, keys, [...seen, anchor]))
    }
  }
  return [...own, ...merged]
}

/** A key's entries under the service, each its lines (an item and what is nested in it), or null where it has none. */
function entriesOf(block: string[], key: string): string[][] | null {
  const at = block.findIndex((l) => new RegExp(`^ {4}${key}\\s*:`).test(l))
  if (at < 0) return null
  const end = block.findIndex((l, i) => i > at && !/^ {6}/.test(l))
  // An alias as the key's value or as one of its entries hands over a block this reader does not look into.
  const alias = block
    .slice(at, end < 0 ? undefined : end)
    .find((l) => /(^|[:[,-])\s*\*[\w-]+\s*([\],].*)?(#.*)?$/.test(l))
  expect(alias, `${key} names an alias (${alias?.trim()}), which this reader does not follow`).toBeUndefined()
  const inline = /:\s*\[(.*)\]\s*(#.*)?$/.exec(block[at])
  if (inline)
    return inline[1]
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => [`      - ${x}`])
  const entries: string[][] = []
  for (const line of block.slice(at + 1, end < 0 ? undefined : end)) {
    if (/^ {6}\S/.test(line)) entries.push([line])
    else entries[entries.length - 1]?.push(line)
  }
  return entries
}

const unquote = (x: string) => x.trim().replace(/^["']|["']$/g, "")

/** A key's items under the service, in either form, each named by its first word (a list item, or a map's key). */
function listOf(block: string[], key: string): string[] | null {
  return (
    entriesOf(block, key)?.map((lines) => /^ {6}(?:- )?["']?([^"':\s]+)["']?\s*:?/.exec(lines[0])?.[1] ?? "") ?? null
  )
}

/** The secrets a service mounts: `- name`, or the long form's `source: name`. */
function secretsOf(block: string[]): string[] {
  return (entriesOf(block, "secrets") ?? []).map((lines) => {
    const source = lines.map((l) => /^\s*(?:- )?source\s*:\s*(.+?)\s*$/.exec(l)?.[1]).find((x) => x !== undefined)
    return unquote(source ?? lines[0].replace(/^ {6}- /, ""))
  })
}

/**
 * The file a secret is read from, as the top-level `secrets:` names it, or
 * null where it names none: relative to the project, a leading `${PWD}/` or
 * `$PWD/` read as `./`, and normalised (`secrets/x`). One that still names a
 * variable, leaves the project or is absolute is answered as written, and is
 * one this reader cannot follow (`unfollowable`).
 */
function fileOf(lines: string[], secret: string): string | null {
  const top = lines.indexOf("secrets:")
  if (top < 0) return null
  const block = blockAt(lines, top)
  const at = block.findIndex((l) => new RegExp(`^ {2}["']?${secret}["']?\\s*:\\s*(#.*)?$`).test(l))
  if (at < 0) return null
  for (const l of block.slice(at + 1)) {
    if (!/^ {4}/.test(l)) break
    const file = /^ {4}file\s*:\s*(.+?)\s*(#.*)?$/.exec(l)?.[1]
    if (file !== undefined) return path.posix.normalize(unquote(file).replace(/^\$(\{PWD\}|PWD)\//, "./"))
  }
  return null
}

/** A secret's file this reader cannot compare with the API's: it names a variable, leaves the project or is absolute. */
const unfollowable = (file: string) => file.includes("$") || file.split("/").includes("..") || file.startsWith("/")

/**
 * What hands a service any of the API's secrets: a secret the API mounts, by
 * its name or its file, a volume of a secrets directory (by any path) or of
 * the whole project, or an environment entry naming the database's address,
 * the seal key or a mounted secret's file; and what this reader cannot look
 * into: a secret whose file it cannot find or follow, an `extends`,
 * `env_file` or `configs`.
 */
function apiSecretsIn(lines: string[], name: string): string[] {
  const api = new Set(secretsOf(service(lines, "api")))
  expect(api.has("guardian_seal_key") && api.has("guardian_database_url"), "the API's secrets are read").toBe(true)
  const apiFiles = new Set([...api].map((s) => fileOf(lines, s)).filter((f) => f !== null))
  const block = service(lines, name)
  const found: string[] = []
  for (const s of secretsOf(block)) {
    const file = fileOf(lines, s)
    if (api.has(s)) found.push(`secret ${s}`)
    else if (file === null) found.push(`secret ${s}, whose file this reader cannot find`)
    else if (unfollowable(file)) found.push(`secret ${s}, from ${file}, which this reader cannot follow`)
    else if (apiFiles.has(file)) found.push(`secret ${s}, from the API's ${file}`)
  }
  for (const lines of entriesOf(block, "volumes") ?? []) {
    const text = lines.join(" ")
    if (/(^|[\s"'/])secrets(?=[/:\s"']|$)|(^|[\s"'])(\.{1,2}|\$\{?PWD\}?)\/?(?=[:\s"']|$)/.test(text))
      found.push(`volume ${text.trim()}`)
  }
  for (const lines of entriesOf(block, "environment") ?? []) {
    const text = lines.join(" ").replace(/^ {6}(- )?/, "")
    if (/DATABASE_URL|SEAL_KEY|\/run\/secrets\//.test(text)) found.push(`environment ${text.trim()}`)
  }
  for (const key of ["extends", "env_file", "configs"])
    if (entriesOf(block, key) !== null) found.push(`${key}, which this reader does not look into`)
  return found
}

test("the MCP server is on the edge network alone, holds no secret of the API's, and publishes no port", () => {
  const lines = compose()
  const mcp = service(lines, "mcp")
  expect(listOf(mcp, "networks")).toEqual(["guardian-edge"])
  expect(listOf(mcp, "ports") ?? []).toEqual([])
  expect(mcp.some((l) => /^ {4}(network_mode|expose)\s*:/.test(l))).toBe(false)
  expect(apiSecretsIn(lines, "mcp")).toEqual([])
  // The API's secrets' files are found, so a secret of another name over one of them is seen.
  expect(fileOf(lines, "guardian_seal_key")).toBe("secrets/guardian_seal_key")
})

test("the secrets check sees a secret in each form it reads, and fails on what it cannot follow", () => {
  // The API's block, its merges read in, then services handed the API's secrets in each form this reader reads.
  const api = service(compose(), "api")
  const lines = [
    "x-s: &s",
    "  secrets: [guardian_seal_key]",
    "x-base: &base",
    "  <<: *s",
    "x-dbenv: &dbenv",
    "  DATABASE_URL_FILE: /run/secrets/guardian_database_url",
    "x-a: &a",
    "  restart: unless-stopped",
    "x-b: &b",
    "  secrets:",
    "    - guardian_seal_key",
    "services:",
    "  api:",
    ...api,
    "  mcp:",
    "    <<: [*a, *b]",
    "    environment:",
    "      SEAL_KEY_FILE: /run/secrets/guardian_seal_key",
    "    volumes:",
    "      - ./secrets:/run/secrets:ro",
    "  mcp-long:",
    "    secrets:",
    "      - source: guardian_database_url",
    "        target: db",
    "    environment:",
    "      - DATABASE_URL=postgres://x",
    "    volumes:",
    "      - type: bind",
    "        source: ./secrets",
    "        target: /srv/s",
    "  mcp-nested:",
    "    <<: *base",
    "    volumes:",
    "      - ${PWD}/secrets:/srv/s:ro",
    "      - .:/srv/all:ro",
    "  mcp-files:",
    "    env_file: ./secrets/.env",
    "    configs:",
    "      - seal",
    "  mcp-under-key:",
    "    environment:",
    "      <<: *dbenv",
    "  mcp-alias:",
    "    environment: *dbenv",
    "  mcp-renamed:",
    "    secrets: [seal_copy, mcp_own]",
    "  mcp-extends:",
    "    extends:",
    "      service: api",
    "  mcp-spelled:",
    "    secrets: [seal_pwd, seal_far, seal_var, seal_abs]",
    "secrets:",
    "  guardian_seal_key:",
    "    file: ./secrets/guardian_seal_key",
    "  seal_copy:",
    '    file: "secrets/guardian_seal_key"',
    "  mcp_own:",
    "    environment: MCP_OWN",
    "  seal_pwd:",
    "    file: ${PWD}/secrets//./guardian_seal_key",
    "  seal_far:",
    "    file: ../guardian/secrets/guardian_seal_key",
    "  seal_var:",
    "    file: ${SECRETS_DIR}/guardian_seal_key",
    "  seal_abs:",
    "    file: /srv/guardian/secrets/guardian_seal_key",
  ]
  expect(apiSecretsIn(lines, "mcp")).toEqual([
    "secret guardian_seal_key",
    "volume - ./secrets:/run/secrets:ro",
    "environment SEAL_KEY_FILE: /run/secrets/guardian_seal_key",
  ])
  expect(apiSecretsIn(lines, "mcp-long")).toEqual([
    "secret guardian_database_url",
    "volume - type: bind         source: ./secrets         target: /srv/s",
    "environment DATABASE_URL=postgres://x",
  ])
  // A merge within a merged block is followed too.
  expect(apiSecretsIn(lines, "mcp-nested")).toEqual([
    "secret guardian_seal_key",
    "volume - ${PWD}/secrets:/srv/s:ro",
    "volume - .:/srv/all:ro",
  ])
  expect(apiSecretsIn(lines, "mcp-files")).toEqual([
    "env_file, which this reader does not look into",
    "configs, which this reader does not look into",
  ])
  // Another name over the API's file is the API's secret; one read from elsewhere than a file cannot be followed.
  expect(apiSecretsIn(lines, "mcp-renamed")).toEqual([
    "secret seal_copy, from the API's secrets/guardian_seal_key",
    "secret mcp_own, whose file this reader cannot find",
  ])
  expect(apiSecretsIn(lines, "mcp-extends")).toEqual(["extends, which this reader does not look into"])
  // The API's file spelled another way is still its file; a path that leaves the project or names a variable
  // cannot be followed.
  expect(apiSecretsIn(lines, "mcp-spelled")).toEqual([
    "secret seal_pwd, from the API's secrets/guardian_seal_key",
    "secret seal_far, from ../guardian/secrets/guardian_seal_key, which this reader cannot follow",
    "secret seal_var, from ${SECRETS_DIR}/guardian_seal_key, which this reader cannot follow",
    "secret seal_abs, from /srv/guardian/secrets/guardian_seal_key, which this reader cannot follow",
  ])
  // What this reader cannot follow fails, rather than leaving its keys out: a merge in another form or inside a
  // key, and an alias where a key's entries would be.
  expect(() => service(["  odd:", "    <<: *a, *b"], "odd")).toThrow(/does not follow/)
  expect(() => apiSecretsIn(lines, "mcp-under-key")).toThrow(/does not follow/)
  expect(() => apiSecretsIn(lines, "mcp-alias")).toThrow(/does not follow/)
})
