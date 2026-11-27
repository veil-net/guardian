/**
 * The theme's colours for what draws on a canvas, which takes a colour as
 * numbers rather than a class: each is read off the element the canvas sits
 * in, so a canvas follows `app/globals.css` and the `.dark` class as the rest
 * of the console does, and names no colour of its own.
 */
export type Rgb = [number, number, number]

/** Resolve a theme variable on `el` to RGB, whatever colour syntax the theme uses. */
export function themeRgb(el: Element, name: string, fallback: Rgb): Rgb {
  const value = getComputedStyle(el).getPropertyValue(name).trim()
  if (!value) return fallback
  const probe = document.createElement("canvas")
  probe.width = probe.height = 1
  const ctx = probe.getContext("2d", { willReadFrequently: true })
  if (!ctx) return fallback
  ctx.fillStyle = `rgb(${fallback.join(",")})`
  ctx.fillStyle = value
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return [r, g, b]
}
