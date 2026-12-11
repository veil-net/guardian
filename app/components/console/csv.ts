/**
 * A table's rows as a CSV file the browser saves: what a page's Export makes
 * of the rows on screen. A record the API keeps whole has its own `.csv`
 * route, which is a link instead.
 */
import { saveFile } from "@/components/console/save-file"
import { csvLine } from "@/lib/guardian/exports"

/** Each row a line as the API writes one (`csvLine`), the last ending CRLF too. */
export function downloadCsv(file: string, rows: string[][]) {
  saveFile(file, new Blob([rows.map(csvLine).join("")], { type: "text/csv;charset=utf-8" }))
}
