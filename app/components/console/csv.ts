/**
 * A table's rows as a CSV file the browser saves: what a page's Export makes
 * of the rows on screen. A record the API keeps whole has its own `.csv`
 * route, which is a link instead.
 */
import { saveFile } from "@/components/console/save-file"
import { csvCell } from "@/lib/guardian/exports"

export function downloadCsv(file: string, rows: string[][]) {
  saveFile(file, new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }))
}
