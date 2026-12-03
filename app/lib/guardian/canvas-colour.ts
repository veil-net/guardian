/**
 * The theme's colours for what draws on a canvas, which takes a colour as
 * numbers rather than a class: each is read off the element the canvas sits
 * in, so a canvas follows `app/globals.css` and the `.dark` class as the rest
 * of the console does, and names no colour of its own. A status colour is the
 * one `tone.ts` gives its class, read back from an element wearing it.
 *
 * Keycloak's sign-in theme holds a copy of `themeRgb` and `mixRgb`, for the
 * mark it draws (keycloak/themes/guardian/login/resources/js/veilnet-globe.js).
 * Keep it in step.
 */
import { toneFill, toneText, type Tone } from "@/lib/guardian/tone"

export type Rgb = [number, number, number]

/** A 1×1 canvas to paint CSS colours on and read the pixel back: the browser parses whatever syntax the theme uses. */
function pixel() {
  const probe = document.createElement("canvas")
  probe.width = probe.height = 1
  return probe.getContext("2d", { willReadFrequently: true })
}

/** Resolve a theme variable on `el` to RGB, whatever colour syntax the theme uses. */
export function themeRgb(el: Element, name: string, fallback: Rgb): Rgb {
  const value = getComputedStyle(el).getPropertyValue(name).trim()
  // The theme's colours are opaque: painted over the fallback, each is itself.
  return value ? paint([value], fallback) : fallback
}

/** `a` moved toward `b` by `k`: what `b` at opacity `k` shows over `a`. */
export const mixRgb = (a: Rgb, b: Rgb, k: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * k),
  Math.round(a[1] + (b[1] - a[1]) * k),
  Math.round(a[2] + (b[2] - a[2]) * k),
]

/** CSS colours painted in order over `under` (white unless given), as the one colour they show. */
function paint(layers: string[], under: Rgb = [255, 255, 255]): Rgb {
  const ctx = pixel()
  if (!ctx) return under
  ctx.fillStyle = `rgb(${under.join(",")})`
  ctx.fillRect(0, 0, 1, 1)
  for (const layer of layers) {
    // A colour the canvas cannot parse leaves transparent set, which paints nothing.
    ctx.fillStyle = "transparent"
    ctx.fillStyle = layer
    ctx.fillRect(0, 0, 1, 1)
  }
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return [r, g, b]
}

/** What shows at `el`: its background over each of its ancestors', as the eye sees it. */
export function surfaceRgb(el: Element): Rgb {
  const layers: string[] = []
  for (let at: Element | null = el; at; at = at.parentElement) layers.push(getComputedStyle(at).backgroundColor)
  return paint(layers.reverse())
}

/**
 * A status tone as RGB over `under`: the computed colour of an element in `el`
 * wearing the tone's class from `tone.ts` (its fill, or with `text` its text
 * colour), so the canvas shows a level exactly as a dot or a word beside it
 * does, High's translucent destructive included.
 */
export function toneRgb(el: Element, tone: Tone, under: Rgb, { text = false }: { text?: boolean } = {}): Rgb {
  return worn(el, under, (probe) => (probe.className = text ? toneText[tone] : toneFill[tone]), text ? "color" : "backgroundColor")
}

/** The colour an element in `el` dressed by `dress` shows as `read`, over `under`. */
function worn(el: Element, under: Rgb, dress: (probe: HTMLElement) => void, read: "color" | "backgroundColor"): Rgb {
  const probe = document.createElement("span")
  dress(probe)
  probe.style.display = "none"
  el.appendChild(probe)
  const value = getComputedStyle(probe)[read]
  probe.remove()
  return paint([value], under)
}

/**
 * A realm's own colour on the network map, as CSS: the online accent's
 * lightness and chroma turned to the realm's hue (`realmHue`), so it is as
 * bright as the theme's accent in either theme and names no colour itself.
 */
export const realmCss = (hue: number) => `oklch(from var(--sidebar-primary) l c ${hue})`

/** Any CSS colour, theme variables and all, as RGB over `under`: read back from an element in `el` wearing it. */
export function cssRgb(el: Element, css: string, under: Rgb): Rgb {
  return worn(el, under, (probe) => (probe.style.color = css), "color")
}
