/**
 * Status colour, drawn only from the theme in `app/globals.css`.
 *
 * The theme has a brand hue and a destructive hue and nothing else, so the
 * console's four states map onto those: healthy is the brand, needing attention
 * is a softened destructive, failed or expired is destructive, and inactive is
 * muted. Every state also carries a word, so colour is never the only signal.
 *
 * `--primary` is too dark to read against the dark surfaces, so text and marks
 * use the brighter `--sidebar-primary` there.
 *
 * Two contrast rules keep text at WCAG AA, which the e2e suite checks:
 * secondary text on a `bg-muted` surface is `text-foreground/60` rather than
 * `text-muted-foreground`, and destructive text never sits on a destructive
 * tint in the light theme.
 */
export type Tone = "ok" | "warn" | "bad" | "muted" | "default"

export const toneText: Record<Tone, string> = {
  ok: "text-primary dark:text-sidebar-primary",
  warn: "text-destructive",
  bad: "text-destructive",
  muted: "text-muted-foreground",
  default: "",
}

/** Dots, meters and bars. */
export const toneFill: Record<Tone, string> = {
  ok: "bg-sidebar-primary",
  warn: "bg-destructive/60",
  bad: "bg-destructive",
  muted: "bg-muted-foreground",
  default: "bg-foreground",
}

/** A credential's colour by the days it has left. */
export const toneForDays = (d: number): Tone => (d < 0 ? "bad" : d <= 7 ? "warn" : "default")

/**
 * The PQC inventory's risk tiers, on the same four states: exposed now is
 * failed, quantum-vulnerable needs attention, post-quantum but not NIST's is
 * plain, quantum-safe is healthy, and what could not be seen is muted, never
 * healthy. Traffic with no cryptography is muted too: there is nothing in it
 * to be at risk or safe.
 */
export type RiskTier = "critical" | "high" | "medium" | "safe" | "unassessed" | "none"

export const riskTone: Record<RiskTier, Tone> = {
  critical: "bad",
  high: "warn",
  medium: "default",
  safe: "ok",
  unassessed: "muted",
  none: "muted",
}

/**
 * A risk badge, by tier, over the outline badge's own shape. Critical is the
 * one solid fill: white on the light theme's red, and the page's own dark on
 * the dark theme's brighter red, which white would not reach AA on. High is
 * outlined in red, Medium a plain outline, Quantum-safe the accent's tint,
 * Not assessed muted, and No cryptography muted with a dashed outline, so the
 * two never read as one.
 */
export const riskBadge: Record<RiskTier, string> = {
  critical: "border-transparent bg-destructive text-primary-foreground dark:text-background",
  high: "border-destructive/50 text-destructive",
  medium: "border-border text-foreground",
  safe: "border-transparent bg-primary/10 text-primary dark:bg-sidebar-primary/15 dark:text-sidebar-primary",
  unassessed: "border-border text-muted-foreground",
  none: "border-dashed border-border text-muted-foreground",
}

/** The dot inside a risk badge: the tier's fill, or the text's colour on the solid one. */
export const riskDot: Record<RiskTier, string> = {
  critical: "bg-primary-foreground dark:bg-background",
  high: toneFill.warn,
  medium: toneFill.default,
  safe: toneFill.ok,
  unassessed: toneFill.muted,
  none: toneFill.muted,
}
