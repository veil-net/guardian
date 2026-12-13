import { readFileSync } from "node:fs"
import path from "node:path"

import { expect, test } from "@playwright/test"

// A file, not a screen: one project reads it.
test.skip(({ isMobile }) => isMobile, "the same file on every screen")

/**
 * The MCP server stays on the edge (docs/architecture.md): `mcp` is on
 * `guardian-edge` alone, so it reaches PostgreSQL and Prometheus only through
 * the API, holds neither the seal key nor the database's address, and
 * publishes no port, so clients reach it through caddy. Read from
 * `docker-compose.yml` itself, since the app has no YAML parser: a service's
 * block by its indentation, comments skipped, with every block it merges
 * (`<<: *name`), and a key in either of YAML's forms (a list below it, or
 * `[…]` inline).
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

/** A service's lines, and those of each anchor it merges, as the service's own keys. */
function service(lines: string[], name: string): string[] {
  const start = lines.indexOf(`  ${name}:`)
  expect(start, `docker-compose.yml has no ${name} service`).toBeGreaterThan(-1)
  const own = blockAt(lines, start)
  const merged = own.flatMap((l) => {
    const anchor = /^ {4}<<: \*(\S+)\s*$/.exec(l)?.[1]
    if (!anchor) return []
    const at = lines.findIndex((x) => new RegExp(`: &${anchor}\\s*$`).test(x))
    expect(at, `docker-compose.yml has no anchor ${anchor}`).toBeGreaterThan(-1)
    // An anchor's keys sit one level in from it; read them as the service's.
    return blockAt(lines, at).map((x) => `  ${x}`)
  })
  return [...own, ...merged]
}

/** A key's items under the service, in either form, or null where it has none. */
function listOf(block: string[], key: string): string[] | null {
  const at = block.findIndex((l) => new RegExp(`^ {4}${key}\\s*:`).test(l))
  if (at < 0) return null
  const inline = /:\s*\[(.*)\]\s*(#.*)?$/.exec(block[at])
  if (inline)
    return inline[1]
      .split(",")
      .map((x) => x.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean)
  const items: string[] = []
  for (const line of block.slice(at + 1)) {
    if (!/^ {6}/.test(line)) break
    // A list item, or a key of a map (`networks:` given as names with settings).
    const item = /^ {6}(?:- )?["']?([^"':\s]+)["']?\s*:?/.exec(line)
    if (item && /^ {6}\S/.test(line)) items.push(item[1])
  }
  return items
}

test("the MCP server is on the edge network alone, holds no secret of the API's, and publishes no port", () => {
  const mcp = service(compose(), "mcp")
  expect(listOf(mcp, "networks")).toEqual(["guardian-edge"])
  expect(listOf(mcp, "ports") ?? []).toEqual([])
  expect(mcp.some((l) => /^ {4}(network_mode|expose)\s*:/.test(l))).toBe(false)
  const secrets = listOf(mcp, "secrets") ?? []
  for (const secret of ["guardian_seal_key", "guardian_database_url"]) expect(secrets).not.toContain(secret)
})
