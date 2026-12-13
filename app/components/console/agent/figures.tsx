"use client"

import { SEVERITIES, SEVERITY_TONE, SEVERITY_WORD, severityTotal } from "@/components/console/agent/vocabulary"
import { HourBars } from "@/components/console/compact-strip"
import type { Tile } from "@/components/console/figure-tiles"
import { Loading } from "@/components/console/primitives"
import { ReadError, type Retryable } from "@/components/console/states"
import type { ApiFindingSummary } from "@/lib/guardian/api-types"
import { fday, plural } from "@/lib/guardian/format"
import { readerZone } from "@/hooks/use-findings"

/**
 * The findings' figures as the Agent page and Protect's overview both show
 * them: the open tile, the new tile and the chart of each day's findings by
 * severity, said once.
 */

/** A summary read as the figures take it. */
export interface SummaryRead {
  data: ApiFindingSummary | undefined
  isPending: boolean
  error: Error | null
}

/** The tiles' state from the summary read: loading, its error, or ready. */
export const summaryState = (s: SummaryRead): Tile["state"] =>
  s.isPending ? "loading" : s.error || !s.data ? { error: "Could not be read." } : "ready"

/** "Open": open and acknowledged findings, its bar and counts by severity. */
export function openTile(s: SummaryRead, action?: Tile["action"]): Tile {
  const d = s.data
  const open = d ? severityTotal(d.open) : 0
  return {
    key: "open",
    area: "Findings",
    label: "Open",
    info: {
      label: "About open findings",
      text: "Open and acknowledged findings, by severity: each still wants a person to settle it.",
    },
    ...(action ? { action } : {}),
    figure: open,
    state: summaryState(s),
    bar:
      d && open
        ? {
            label: SEVERITIES.map((k) => `${d.open[k]} ${SEVERITY_WORD[k].toLowerCase()}`).join(", "),
            parts: SEVERITIES.map((k) => ({ key: k, value: d.open[k], tone: SEVERITY_TONE[k] })),
          }
        : undefined,
    counts: d
      ? SEVERITIES.filter((k) => d.open[k]).map((k) => ({
          key: k,
          tone: SEVERITY_TONE[k],
          n: d.open[k],
          word: SEVERITY_WORD[k].toLowerCase(),
        }))
      : undefined,
  }
}

/** New over the last week, and how many of them the agent closed itself as benign. */
export function newTile(s: SummaryRead, label: string, picture?: React.ReactNode): Tile {
  return {
    key: "new",
    area: "Findings",
    label,
    figure: s.data?.newLastWeek ?? 0,
    state: summaryState(s),
    ...(picture ? { picture } : {}),
    counts: s.data
      ? [{ key: "benign", n: s.data.closedByAgentLastWeek, word: "closed by the agent as benign" }]
      : undefined,
  }
}

const LEGEND = [
  { key: "critical", label: "Critical", tone: SEVERITY_TONE.critical },
  { key: "high", label: "High", tone: SEVERITY_TONE.high },
  { key: "medium", label: "Medium", tone: SEVERITY_TONE.medium },
  { key: "low", label: "Low and info", tone: SEVERITY_TONE.low },
]

/**
 * Each day's findings over the summary's window, by severity, low and info
 * in one part: its placeholder while the read is in flight, its error once it
 * failed. Each bar is a day of the reader's (the API starts the window at
 * their zone's midnight), so the ticks name the days the bars are.
 */
export function FindingsPerDay({ summary, retry, title }: { summary: SummaryRead; retry: Retryable; title: string }) {
  const s = summary.data
  if (summary.isPending) return <Loading label="Loading findings per day…" lines={3} />
  if (!s) return <ReadError title="Findings per day could not be loaded" error={summary.error} retry={retry} />
  const days = s.perDay
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", {
    timeZone: readerZone(),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date(s.from))
    .split("-")
    .map(Number)
  const dayOf = (i: number) => new Date(Date.UTC(y, m - 1, d + i)).toISOString()
  const sums = days.map(severityTotal)
  const sum = sums.reduce((n, x) => n + x, 0)
  return (
    <HourBars
      title={title}
      label={`${plural(sum, "finding")} reported over the last ${plural(days.length, "day")}: ${days
        .map((_, i) => `${fday(dayOf(i))} ${sums[i]}`)
        .join(", ")}`}
      legend={LEGEND}
      barsClassName="h-24"
      slots={days.map((d, i) => ({
        key: String(i),
        parts: [
          { key: "low", value: d.low + d.info, tone: SEVERITY_TONE.low },
          { key: "medium", value: d.medium, tone: SEVERITY_TONE.medium },
          { key: "high", value: d.high, tone: SEVERITY_TONE.high },
          { key: "critical", value: d.critical, tone: SEVERITY_TONE.critical },
        ],
      }))}
      ticks={days.length ? [fday(dayOf(0)), fday(dayOf(days.length - 1))] : []}
    />
  )
}
