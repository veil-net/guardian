/**
 * A table's rows as a CSV file the browser saves: what a page's Export makes
 * of the rows on screen. A record the API keeps whole has its own `.csv`
 * route, which is a link instead.
 */

/** Quotes what CSV needs quoted, and defuses a cell a spreadsheet would read as a formula. */
function csvCell(v: string) {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function downloadCsv(file: string, rows: string[][]) {
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\r\n")
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = file
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
