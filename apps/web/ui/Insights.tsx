// Insights: an event's money at a glance (docs/spec.md, Views). Every number
// comes from GET /v1/ledgers/{ledgerId}/insights, which sums the posted
// entries in SQL, so each one traces back to entries.
//
// Hand-rolled SVG, no charting library. The forms, colours and marks follow
// the dataviz method: stat tiles for the headline numbers, ranked bars in one
// hue for categories, columns for time, a diverging bar (blue for owed, red
// for owes, grey zero line) for members, and two segmented bars for where the
// money came from and went. Each chart has a hover and focus tooltip, and a
// table view that holds every value.
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react"
import { api, type Insights as InsightsData, type Member } from "./api.ts"
import { compactRupees, formatRupees, formatRupeesShort } from "./money.ts"
import { messageOf } from "./shared.tsx"

// ---------------------------------------------------------------------------
// Sizes and text

const font = 12
const labelFont = `${font}px system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`
let measurer: CanvasRenderingContext2D | null | undefined
// The width of a label as the chart draws it; an estimate where there is no
// canvas.
// The page's font can be a little wider than the canvas's, so a tenth more.
const textWidth = (text: string): number => {
  if (measurer === undefined) measurer = document.createElement("canvas").getContext("2d")
  if (measurer === null) return text.length * font * 0.65
  measurer.font = labelFont
  return measurer.measureText(text).width * 1.1
}

// The width the chart has to draw in, kept up to date as the page resizes.
// A callback ref, so a plot that appears later is measured too.
const useWidth = () => {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (element === null) return
    setWidth(Math.floor(element.clientWidth))
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry?.contentRect.width ?? 0)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width] as const
}

// Names of income sources and holdings, as people say them.
const sourceNames: Record<string, string> = {
  Tickets: "Tickets",
  Contributions: "Contributions",
  Donations: "Donations",
  Sponsorship: "Sponsorship",
  CostRecovery: "Shared costs",
}
const sourceName = (source: string) => sourceNames[source] ?? source

const percent = (part: number, whole: number) => (whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`)

const shortDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })

// ---------------------------------------------------------------------------
// Marks: bars square at the baseline with a 4px rounded data end.

const round = (r: number, w: number, h: number) => Math.max(0, Math.min(r, w, h / 2))

// A bar from x to the right, rounded on its right end.
const barRight = (x: number, y: number, w: number, h: number) => {
  const r = round(4, w, h)
  return `M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${-(w - r)}z`
}
// A bar from x to the left, rounded on its left end.
const barLeft = (x: number, y: number, w: number, h: number) => {
  const r = round(4, w, h)
  return `M${x},${y}h${-(w - r)}a${r},${r} 0 0 0 ${-r},${r}v${h - 2 * r}a${r},${r} 0 0 0 ${r},${r}h${w - r}z`
}
// A column up from the baseline y, rounded on top.
const columnUp = (x: number, y: number, w: number, h: number) => {
  const r = round(4, h, w)
  return `M${x},${y}v${-(h - r)}a${r},${r} 0 0 1 ${r},${-r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - r}z`
}

// ---------------------------------------------------------------------------
// Tooltip: the value first, then what it is. Shown on hover and on focus.

interface Tip {
  readonly x: number
  readonly y: number
  readonly value: string
  readonly label: string
  readonly detail?: string
}

const useTip = (width: number) => {
  const [tip, setTip] = useState<Tip | undefined>(undefined)
  // Props for a mark: hover, touch and keyboard all show its tip.
  const target = (make: () => Omit<Tip, "x" | "y">, x: number, y: number) => ({
    tabIndex: 0,
    role: "img",
    "aria-label": (() => {
      const t = make()
      return [t.label, t.value, t.detail].filter((s) => s !== undefined).join(", ")
    })(),
    onPointerEnter: () => setTip({ ...make(), x, y }),
    onPointerLeave: () => setTip(undefined),
    onFocus: () => setTip({ ...make(), x, y }),
    onBlur: () => setTip(undefined),
  })
  const view =
    tip === undefined ? null : (
      <div
        className="viz-tip"
        // Centred on its mark, or kept inside the chart near either edge.
        style={{
          left: Math.min(Math.max(tip.x, 0), width),
          top: tip.y,
          transform: `translate(${tip.x < width / 3 ? "0" : tip.x > (width * 2) / 3 ? "-100%" : "-50%"}, calc(-100% - 8px))`,
        }}
        role="status"
      >
        <strong>{tip.value}</strong>
        <span>{tip.label}</span>
        {tip.detail !== undefined && <span className="muted">{tip.detail}</span>}
      </div>
    )
  return { target, view }
}

// A chart with its title, and a table view that holds every value.
const Chart = (props: {
  readonly title: string
  readonly note?: ReactNode
  readonly table: ReactNode
  readonly children: ReactNode
}) => (
  <figure className="viz-chart" aria-label={props.title}>
    <h3>{props.title}</h3>
    {props.children}
    {props.note}
    <details className="viz-table">
      <summary>Show as a table</summary>
      {props.table}
    </details>
  </figure>
)

// ---------------------------------------------------------------------------
// Stat tiles

const Tile = (props: { readonly label: string; readonly value: string; readonly hint?: string }) => (
  <div className="viz-tile" aria-label={props.label}>
    <span className="viz-tile-label">{props.label}</span>
    <span className="viz-tile-value">{props.value}</span>
    {props.hint !== undefined && <span className="viz-tile-hint">{props.hint}</span>}
  </div>
)

// ---------------------------------------------------------------------------
// Spending by category: ranked horizontal bars, one hue.

const CategoryBars = (props: { readonly rows: ReadonlyArray<{ readonly category: string; readonly amount: number }> }) => {
  const [ref, width] = useWidth()
  const { target, view } = useTip(width)
  const total = props.rows.reduce((s, r) => s + r.amount, 0)
  const rowH = 30
  const barH = 16
  const labelW = Math.min(width * 0.38, Math.max(...props.rows.map((r) => textWidth(r.category))) + 10)
  const valueW = Math.max(...props.rows.map((r) => textWidth(formatRupeesShort(r.amount)))) + 8
  const plotW = Math.max(0, width - labelW - valueW)
  const max = Math.max(...props.rows.map((r) => r.amount), 1)
  const height = props.rows.length * rowH
  return (
    <Chart
      title="Spending by category"
      table={
        <table>
          <thead>
            <tr><th>Category</th><th>Spent</th><th>Share</th></tr>
          </thead>
          <tbody>
            {props.rows.map((r) => (
              <tr key={r.category}><td>{r.category}</td><td>{formatRupees(r.amount)}</td><td>{percent(r.amount, total)}</td></tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="viz-plot" ref={ref}>
        {width > 0 && (
          <svg width={width} height={height} className="viz-svg" data-chart="categories">
            <line x1={labelW} x2={labelW} y1={0} y2={height} className="viz-baseline" />
            {props.rows.map((r, i) => {
              const y = i * rowH
              const w = r.amount > 0 ? Math.max(1, (r.amount / max) * plotW) : 0
              const tip = () => ({ value: formatRupees(r.amount), label: r.category, detail: `${percent(r.amount, total)} of spending` })
              return (
                <g key={r.category} className="viz-row" {...target(tip, labelW + w, y)} data-label={r.category}>
                  <rect x={0} y={y} width={width} height={rowH} className="viz-hit" />
                  <text x={labelW - 8} y={y + rowH / 2} className="viz-label" textAnchor="end" dominantBaseline="central">
                    {r.category}
                  </text>
                  <path d={barRight(labelW, y + (rowH - barH) / 2, w, barH)} className="viz-mark s1" />
                  <text x={labelW + w + 6} y={y + rowH / 2} className="viz-value" dominantBaseline="central">
                    {formatRupeesShort(r.amount)}
                  </text>
                </g>
              )
            })}
          </svg>
        )}
        {view}
      </div>
    </Chart>
  )
}

// ---------------------------------------------------------------------------
// Spending over time: columns, one hue.

// Round tick steps: 1, 2 or 5 times a power of ten rupees, in paise.
const niceStep = (max: number, count: number) => {
  const raw = max / count
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power
  return Math.max(100, step)
}

const TimeColumns = (props: { readonly overTime: InsightsData["overTime"] }) => {
  const [ref, width] = useWidth()
  const { target, view } = useTip(width)
  const { points, unit } = props.overTime
  const max = Math.max(...points.map((p) => p.amount), 1)
  const step = niceStep(max, 3)
  const top = Math.ceil(max / step) * step
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
  const axisW = Math.max(...ticks.map((t) => textWidth(compactRupees(t)))) + 8
  const plotH = 160
  const topPad = 18
  const xAxisH = 22
  const plotW = Math.max(0, width - axisW)
  const band = points.length === 0 ? 0 : plotW / points.length
  const colW = Math.min(24, Math.max(2, band * 0.7))
  const y = (amount: number) => topPad + plotH - (amount / top) * plotH
  const name = (from: string) => (unit === "week" ? `Week of ${shortDate(from)}` : shortDate(from))
  const labelW = Math.max(...points.map((p) => textWidth(shortDate(p.from)))) + 8
  const every = Math.max(1, Math.ceil(labelW / Math.max(band, 1)))
  const peak = points.reduce((best, p, i) => (p.amount > (points[best]?.amount ?? -Infinity) ? i : best), 0)
  return (
    <Chart
      title={unit === "week" ? "Spending by week" : "Spending by day"}
      table={
        <table>
          <thead>
            <tr><th>{unit === "week" ? "Week of" : "Day"}</th><th>Spent</th></tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.from}><td>{shortDate(p.from)}</td><td>{formatRupees(p.amount)}</td></tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="viz-plot" ref={ref}>
        {width > 0 && (
          <svg width={width} height={topPad + plotH + xAxisH} className="viz-svg" data-chart="over-time">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={axisW} x2={width} y1={y(t)} y2={y(t)} className={t === 0 ? "viz-baseline" : "viz-grid"} />
                <text x={axisW - 6} y={y(t)} className="viz-tick" textAnchor="end" dominantBaseline="central">
                  {compactRupees(t)}
                </text>
              </g>
            ))}
            {points.map((p, i) => {
              const x = axisW + i * band
              const h = p.amount > 0 ? Math.max(1, (p.amount / top) * plotH) : 0
              const tip = () => ({ value: formatRupees(p.amount), label: name(p.from) })
              return (
                <g key={p.from} className="viz-row" {...target(tip, x + band / 2, y(p.amount))} data-label={p.from}>
                  <rect x={x} y={0} width={band} height={topPad + plotH} className="viz-hit" />
                  {h > 0 && <path d={columnUp(x + (band - colW) / 2, y(0), colW, h)} className="viz-mark s1" />}
                  {i === peak && p.amount > 0 && (
                    <text x={x + band / 2} y={y(p.amount) - 5} className="viz-value" textAnchor="middle">
                      {compactRupees(p.amount)}
                    </text>
                  )}
                  {i % every === 0 && (
                    <text x={x + band / 2} y={topPad + plotH + 15} className="viz-tick" textAnchor="middle">
                      {shortDate(p.from)}
                    </text>
                  )}
                </g>
              )
            })}
          </svg>
        )}
        {view}
      </div>
    </Chart>
  )
}

// ---------------------------------------------------------------------------
// Members: a diverging bar of each member's net. Left, blue: the event owes
// them. Right, red: they owe the event.

const MemberNets = (props: {
  readonly members: InsightsData["members"]
  readonly name: (memberId: string) => string
  readonly people: number
}) => {
  const [ref, width] = useWidth()
  const { target, view } = useTip(width)
  const rows = props.members.filter((m) => m.net !== 0).sort((a, b) => a.net - b.net)
  const settled = props.people - rows.length
  const rowH = 28
  const barH = 16
  const headH = 20
  const labelW = Math.min(width * 0.3, Math.max(...rows.map((r) => textWidth(props.name(r.memberId))), 0) + 10)
  const valueW = Math.max(...rows.map((r) => textWidth(formatRupeesShort(Math.abs(r.net)))), 0) + 8
  const half = Math.max(0, (width - labelW - 2 * valueW) / 2)
  const center = labelW + valueW + half
  const max = Math.max(...rows.map((r) => Math.abs(r.net)), 1)
  const height = headH + rows.length * rowH
  const all = [...props.members].sort((a, b) => props.name(a.memberId).localeCompare(props.name(b.memberId)))
  return (
    <Chart
      title="Who owes and who is owed"
      note={
        settled > 0 ? (
          <p className="muted small viz-note">
            {settled === 1 ? "1 other person is" : `${settled} others are`} settled up.
          </p>
        ) : undefined
      }
      table={
        <table>
          <thead>
            <tr><th>Member</th><th>Paid</th><th>Share</th><th>Net</th></tr>
          </thead>
          <tbody>
            {all.map((m) => (
              <tr key={m.memberId}>
                <td>{props.name(m.memberId)}</td>
                <td>{formatRupees(m.paid)}</td>
                <td>{formatRupees(m.share)}</td>
                <td>{m.net > 0 ? `owes ${formatRupees(m.net)}` : m.net < 0 ? `is owed ${formatRupees(-m.net)}` : "settled"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      {rows.length === 0 ? (
        <p className="muted">Everyone is settled up.</p>
      ) : (
        <div className="viz-plot" ref={ref}>
          {width > 0 && (
            <svg width={width} height={height} className="viz-svg" data-chart="members">
              <g aria-hidden="true">
                <rect x={center - 18} y={4} width={10} height={10} rx={2} className="viz-mark owed" />
                <text x={center - 22} y={9} className="viz-legend" textAnchor="end" dominantBaseline="central">
                  Is owed
                </text>
                <rect x={center + 8} y={4} width={10} height={10} rx={2} className="viz-mark owes" />
                <text x={center + 22} y={9} className="viz-legend" dominantBaseline="central">
                  Owes
                </text>
              </g>
              <line x1={center} x2={center} y1={headH - 2} y2={height} className="viz-baseline" />
              {rows.map((m, i) => {
                const y = headH + i * rowH
                const w = Math.max(1, (Math.abs(m.net) / max) * half)
                const owes = m.net > 0
                const who = props.name(m.memberId)
                const tip = () => ({
                  value: owes ? `owes ${formatRupees(m.net)}` : `is owed ${formatRupees(-m.net)}`,
                  label: who,
                  detail: `paid ${formatRupees(m.paid)} · share ${formatRupees(m.share)}`,
                })
                return (
                  <g key={m.memberId} className="viz-row" {...target(tip, owes ? center + w : center - w, y)} data-label={who}>
                    <rect x={0} y={y} width={width} height={rowH} className="viz-hit" />
                    <text x={labelW - 8} y={y + rowH / 2} className="viz-label" textAnchor="end" dominantBaseline="central">
                      {who}
                    </text>
                    <path
                      d={owes ? barRight(center, y + (rowH - barH) / 2, w, barH) : barLeft(center, y + (rowH - barH) / 2, w, barH)}
                      className={`viz-mark ${owes ? "owes" : "owed"}`}
                    />
                    <text
                      x={owes ? center + w + 6 : center - w - 6}
                      y={y + rowH / 2}
                      className="viz-value"
                      textAnchor={owes ? "start" : "end"}
                      dominantBaseline="central"
                    >
                      {formatRupeesShort(Math.abs(m.net))}
                    </text>
                  </g>
                )
              })}
            </svg>
          )}
          {view}
        </div>
      )}
    </Chart>
  )
}

// ---------------------------------------------------------------------------
// Where the money came from and went: two segmented bars of the same total.
// Money in = spent + left + what members still owe (+ any other account), so
// the two bars are always the same length.

interface Part {
  readonly name: string
  readonly amount: number
}

// At most `room` parts, largest first; the smallest of the rest fold into one.
const fold = (parts: ReadonlyArray<Part>, room: number, other: string): ReadonlyArray<Part> =>
  parts.length <= room
    ? parts
    : [...parts.slice(0, room - 1), { name: other, amount: parts.slice(room - 1).reduce((s, p) => s + p.amount, 0) }]

const flowOf = (data: InsightsData) => {
  const sources: ReadonlyArray<Part> = data.moneyIn.map((s) => ({ name: sourceName(s.source), amount: s.amount }))
  const categories: ReadonlyArray<Part> = data.spending.map((c) => ({ name: c.category, amount: c.amount }))
  // What is left, what members still owe and any other account: on the
  // "went to" side, or on the other side when below zero.
  const cameExtra: Array<Part> = []
  const wentExtra: Array<Part> = []
  const place = (amount: number, wentName: string, cameName: string) => {
    if (amount > 0) wentExtra.push({ name: wentName, amount })
    if (amount < 0) cameExtra.push({ name: cameName, amount: -amount })
  }
  place(data.totals.left, "Left (bank and cash)", "Overspent from bank and cash")
  place(data.owedByMembers, "Still owed by members", "Paid by members, not yet repaid")
  place(data.other, "Other accounts", "Other accounts")
  // At most six parts a bar: the smallest sources or categories fold.
  return {
    came: [...fold(sources.filter((p) => p.amount > 0), 6 - cameExtra.length, "Other sources"), ...cameExtra],
    went: [...fold(categories.filter((p) => p.amount > 0), 6 - wentExtra.length, "Other spending"), ...wentExtra],
  }
}

// Slot 4 (yellow) takes a dark label; the others white.
const darkLabel = (slot: number) => slot === 4

const Segmented = (props: { readonly title: string; readonly parts: ReadonlyArray<Part>; readonly total: number }) => {
  const [ref, width] = useWidth()
  const { target, view } = useTip(width)
  const h = 28
  const gap = 2
  const usable = Math.max(0, width - gap * (props.parts.length - 1))
  let x = 0
  return (
    <div className="viz-flow-row" data-flow={props.title}>
      <div className="viz-flow-title">{props.title}</div>
      <div className="viz-plot" ref={ref}>
        {width > 0 && (
          <svg width={width} height={h} className="viz-svg">
            {props.parts.map((p, i) => {
              const w = props.total === 0 ? 0 : (p.amount / props.total) * usable
              const at = x
              x += w + gap
              const share = percent(p.amount, props.total)
              const fits = textWidth(share) + 12 <= w
              const tip = () => ({ value: formatRupees(p.amount), label: p.name, detail: `${share} of ${formatRupeesShort(props.total)}` })
              return (
                <g key={p.name} className="viz-row" {...target(tip, at + w / 2, 0)} data-label={p.name}>
                  <rect x={at} y={0} width={Math.max(w, 0)} height={h} rx={Math.min(4, w / 2)} className={`viz-mark s${i + 1}`} />
                  {fits && (
                    <text
                      x={at + 6}
                      y={h / 2}
                      className={darkLabel(i + 1) ? "viz-inside dark" : "viz-inside"}
                      dominantBaseline="central"
                    >
                      {share}
                    </text>
                  )}
                </g>
              )
            })}
          </svg>
        )}
        {view}
      </div>
      <ul className="viz-legend-list">
        {props.parts.map((p, i) => (
          <li key={p.name}>
            <span className={`viz-swatch s${i + 1}`} aria-hidden="true" />
            <span>{p.name}</span> <span className="muted">{formatRupeesShort(p.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const Flow = (props: { readonly data: InsightsData }) => {
  const { came, went } = flowOf(props.data)
  const total = came.reduce((s, p) => s + p.amount, 0)
  const rows = Math.max(came.length, went.length)
  return (
    <Chart
      title="Where the money came from and went"
      table={
        <table>
          <thead>
            <tr><th>Came from</th><th /><th>Went to</th><th /></tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => (
              <tr key={i}>
                <td>{came[i]?.name ?? ""}</td>
                <td>{came[i] === undefined ? "" : formatRupees(came[i]!.amount)}</td>
                <td>{went[i]?.name ?? ""}</td>
                <td>{went[i] === undefined ? "" : formatRupees(went[i]!.amount)}</td>
              </tr>
            ))}
            <tr>
              <th>Total</th><th>{formatRupees(total)}</th><th>Total</th>
              <th>{formatRupees(went.reduce((s, p) => s + p.amount, 0))}</th>
            </tr>
          </tbody>
        </table>
      }
    >
      <Segmented title="Came from" parts={came} total={total} />
      <Segmented title="Went to" parts={went} total={total} />
    </Chart>
  )
}

// ---------------------------------------------------------------------------
// The section

type State =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: string; readonly forbidden: boolean }
  | { readonly state: "ready"; readonly value: InsightsData; readonly refreshing: boolean }

// Loads the insights, and again when `version` changes (after money is
// recorded). While it reloads, the charts keep their last numbers, dimmed.
const useInsights = (ledgerId: string, version: unknown) => {
  const [loaded, setLoaded] = useState<State>({ state: "loading" })
  useEffect(() => {
    let live = true
    setLoaded((s) => (s.state === "ready" ? { ...s, refreshing: true } : s))
    api.insights(ledgerId).then(
      (value) => live && setLoaded({ state: "ready", value, refreshing: false }),
      (error: unknown) =>
        live &&
        setLoaded({
          state: "failed",
          error: messageOf(error),
          forbidden: typeof error === "object" && error !== null && (error as { status?: number }).status === 403,
        }),
    )
    return () => {
      live = false
    }
  }, [ledgerId, version])
  return loaded
}

export const Insights = (props: {
  readonly ledgerId: string
  readonly members: ReadonlyArray<Member>
  // Anything that changes when the books do, such as the loaded entries.
  readonly version?: unknown
}) => {
  const loaded = useInsights(props.ledgerId, props.version)
  const name = (memberId: string) => props.members.find((m) => m.id === memberId)?.displayName ?? "Someone"
  return (
    <section className="card viz" aria-label="Insights">
      <header className="card-head">
        <h2>Insights</h2>
      </header>
      {loaded.state === "loading" && <p className="muted">Loading…</p>}
      {loaded.state === "failed" && (
        // TD14: an event's participants are refused this read for now.
        <p className="muted">{loaded.forbidden ? "Only the organizers can see this for now." : loaded.error}</p>
      )}
      {loaded.state === "ready" && (
        <div className={loaded.refreshing ? "viz-body refreshing" : "viz-body"}>
          <div className="viz-tiles">
            <Tile label="Collected" value={formatRupeesShort(loaded.value.totals.moneyIn)} />
            <Tile label="Spent" value={formatRupeesShort(loaded.value.totals.spent)} />
            <Tile
              label="Left"
              value={formatRupeesShort(loaded.value.totals.left)}
              {...(loaded.value.held.cash !== 0 && loaded.value.held.bank !== 0
                ? { hint: `bank ${formatRupeesShort(loaded.value.held.bank)} · cash ${formatRupeesShort(loaded.value.held.cash)}` }
                : {})}
            />
            <Tile label="People" value={String(props.members.length)} />
          </div>
          {loaded.value.entries === 0 ? (
            <p className="muted">Nothing recorded yet. Charts of the money appear here after the first expense.</p>
          ) : (
            <>
              {loaded.value.spending.length === 0 ? (
                <p className="muted">No spending yet.</p>
              ) : (
                <>
                  <CategoryBars rows={loaded.value.spending} />
                  <TimeColumns overTime={loaded.value.overTime} />
                </>
              )}
              <MemberNets members={loaded.value.members} name={name} people={props.members.length} />
              <Flow data={loaded.value} />
              <p className="muted small">
                From {loaded.value.entries} {loaded.value.entries === 1 ? "entry" : "entries"} in the books.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  )
}
