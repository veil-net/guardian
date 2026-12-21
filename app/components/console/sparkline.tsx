"use client"

/**
 * A figure's last hour, as a lightweight SVG polyline: no axes, no ResizeObserver,
 * and no Recharts bundle on routes that only draw a sparkline. The words are for
 * a screen reader.
 */
export function Sparkline({ points, label }: { points: [number, number][]; label: string }) {
  if (points.length < 2) return null
  let min = Infinity
  let max = -Infinity
  for (const [, v] of points) {
    if (v < min) min = v
    if (v > max) max = v
  }
  const span = max - min
  const width = 100
  const height = 24
  const pad = 2
  const inner = height - pad * 2
  const step = width / (points.length - 1)
  const coords = points
    .map(([, v], i) => {
      const x = +(i * step).toFixed(2)
      const y = span === 0 ? height / 2 : +(pad + inner - ((v - min) / span) * inner).toFixed(2)
      return `${x},${y}`
    })
    .join(" ")

  return (
    <div role="img" aria-label={label} className="h-6 w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden
        className="h-full w-full overflow-visible"
      >
        <polyline
          fill="none"
          stroke="var(--sidebar-primary)"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          points={coords}
        />
      </svg>
    </div>
  )
}
