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
 * `text-muted-foreground`, and a badge's words are the page's own colour on
 * its tint, never the tint's colour.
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
 * Time left on what a person renews (a certificate, the realm credential) on
 * the severity scale: expired is Critical, within 7 days High, within 30 days
 * Medium, and later healthy. Nodes renew themselves, so their credentials keep
 * `toneForDays`. A meter takes it as it is: Medium fills with the page's colour.
 */
export const timeLeftTone = (d: number): Tone => (d < 0 ? "bad" : d <= 7 ? "warn" : d <= 30 ? "default" : "ok")

/** The words of `timeLeftTone`'s levels, for its badge. */
export const timeLeftWord = (d: number) => (d < 0 ? "Expired" : d <= 7 ? "Within 7 days" : d <= 30 ? "Within 30 days" : "Valid")

/**
 * A meter of time left (a node credential, a certificate, a delegation, the
 * realm credential), by its tone: `toneForDays` warns as it always has, and a
 * healthy one fills with the accent rather than the page's own colour.
 */
export const meterTone = (t: Tone): Tone => (t === "default" ? "ok" : t)

/**
 * A status badge, by tone: the level's colour as a soft tint behind words in
 * the page's own colour, and its 6 px square mark ahead of them. No red text,
 * no solid red fill and no red outline: the tint and the mark carry the level,
 * the word says it. Critical is the destructive tint, High the same at 60%,
 * Medium the page's colour, healthy the accent's, and inactive the muted
 * surface. Each tint is weighed per theme, so the levels read alike in both.
 */
export const toneBadge: Record<Tone, string> = {
  ok: "gap-1.5 border-transparent bg-sidebar-primary/12 text-foreground before:size-1.5 before:shrink-0 before:bg-sidebar-primary",
  warn: "gap-1.5 border-transparent bg-destructive/10 text-foreground before:size-1.5 before:shrink-0 before:bg-destructive/60 dark:bg-destructive/13",
  bad: "gap-1.5 border-transparent bg-destructive/12 text-foreground before:size-1.5 before:shrink-0 before:bg-destructive dark:bg-destructive/26",
  muted: "gap-1.5 border-transparent bg-muted text-foreground before:size-1.5 before:shrink-0 before:bg-muted-foreground",
  default: "gap-1.5 border-transparent bg-foreground/24 text-foreground before:size-1.5 before:shrink-0 before:bg-foreground dark:bg-foreground/16",
}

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
 * A risk badge, by tier: the soft status badge of its tone, its mark included.
 * Not assessed is the muted fill; No cryptography has no fill and a dashed
 * outline instead, so the two never read as one.
 */
export const riskBadge: Record<RiskTier, string> = {
  critical: toneBadge.bad,
  high: toneBadge.warn,
  medium: toneBadge.default,
  safe: toneBadge.ok,
  unassessed: toneBadge.muted,
  none: "gap-1.5 border-dashed border-border bg-transparent text-foreground before:size-1.5 before:shrink-0 before:bg-muted-foreground",
}

/** A risk tier's mark outside a badge: the square in its tier's colour. */
export const riskDot: Record<RiskTier, string> = {
  critical: toneFill.bad,
  high: toneFill.warn,
  medium: toneFill.default,
  safe: toneFill.ok,
  unassessed: toneFill.muted,
  none: toneFill.muted,
}
