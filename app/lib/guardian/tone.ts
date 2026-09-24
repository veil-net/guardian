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
