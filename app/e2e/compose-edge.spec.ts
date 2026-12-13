import { readFileSync } from "node:fs"
import path from "node:path"

import { expect, test } from "@playwright/test"

// A file, not a screen: one project reads it.
test.skip(({ isMobile }) => isMobile, "the same file on every screen")

/**
 * The MCP server stays on the edge (docs/architecture.md): `mcp` is on
 * `guardian-edge` alone, so it reaches PostgreSQL, Prometheus and the seal key
 * only through the API, and it publishes no port, so clients reach it through
 * caddy. Read from `docker-compose.yml` itself, a service's block by its
 * indentation, since the app has no YAML parser.
 */
function service(name: string): string[] {
  const file = path.resolve(test.info().project.testDir, "../../docker-compose.yml")
  const lines = readFileSync(file, "utf8").split("\n")
  const start = lines.indexOf(`  ${name}:`)
  expect(start, `docker-compose.yml has no ${name} service`).toBeGreaterThan(-1)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^ {0,2}\S/.test(l))
  return end < 0 ? rest : rest.slice(0, end)
}

/** A key's list under the service (`    networks:` then `      - name`), without comments. */
function listOf(block: string[], key: string): string[] | null {
  const at = block.indexOf(`    ${key}:`)
  if (at < 0) return null
  const items: string[] = []
  for (const line of block.slice(at + 1)) {
    if (/^ {4}#/.test(line)) continue
    const item = /^ {6}- (.+?)\s*$/.exec(line)
    if (!item) break
    items.push(item[1])
  }
  return items
}

test("the MCP server is on the edge network alone, and publishes no port", () => {
  const mcp = service("mcp")
  expect(listOf(mcp, "networks")).toEqual(["guardian-edge"])
  expect(listOf(mcp, "ports")).toBeNull()
  expect(mcp.some((l) => /^ {4}network_mode:/.test(l))).toBe(false)
})
