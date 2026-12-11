/**
 * Saves a file the console made itself -- a manifest, a key, a table's export
 * -- the one way every browser saves one: from a link put in the page (Firefox
 * follows no other), clicked, taken out again, and its address let go only
 * once the click's task is over, so the browser has read it before it goes. A
 * file the API serves is a link instead.
 */
export function saveFile(file: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = file
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
