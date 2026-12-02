/**
 * What the API's files say, written once for the console and for the fixtures
 * that answer in the API's place: a CSV cell and line, the names exports are
 * saved under, and the inventory's words and order. Pure, so a page and the fixture
 * backend import the same.
 */
import type { InventoryBlocker, InventoryRisk } from "./api-types"
import { getNow } from "./format"

/**
 * One CSV cell as the API writes one (`common/files.ts` `field`): RFC 4180
 * quoting, and a value a spreadsheet would run as a formula -- starting `=`,
 * `+`, `-`, `@`, a tab or a carriage return -- prefixed with an apostrophe.
 */
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** One CSV line as the API writes one (`common/files.ts` `csvLine`): every cell escaped, the header's too, ending CRLF. */
export const csvLine = (values: unknown[]) => `${values.map(csvCell).join(",")}\r\n`

/** A name as part of a file's name, as the API makes one (`common/files.ts` `slug`): lower case, dashes, at most 48 characters. */
export const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "realm"

/** Today, as an export's name dates it: `2026-09-23`. */
export const today = () => new Date(getNow()).toISOString().slice(0, 10)

/** `pqc-<realm>-<date>`: the name the API gives a realm's inventory export, before its kind and extension. */
export const inventoryExportName = (realm: string) => `pqc-${slug(realm)}-${today()}`

/** `certificates-<date>.csv`: the name the API gives every certificate's CSV. */
export const certificatesCsvName = () => `certificates-${today()}.csv`

/** The order the API lists the inventory in: worst first, what could not be assessed before what is safe, no cryptography last. */
export const WORST: InventoryRisk[] = ["critical", "high", "medium", "unassessed", "safe", "none"]

/** A risk tier in words, as Discover and the inventory CSV say it. */
export const RISK_LABEL: Record<InventoryRisk, string> = {
  critical: "Critical risk",
  high: "High risk",
  medium: "Medium risk",
  safe: "Quantum-safe",
  unassessed: "Not assessed",
  none: "No cryptography",
}

/** The side that must change for a pair at risk (its remediation), as Discover and the inventory CSV say it. */
export const WHO_LABEL: Record<InventoryBlocker, string> = { server: "Server", client: "Client", replace: "Replace", unclear: "Undetermined" }
