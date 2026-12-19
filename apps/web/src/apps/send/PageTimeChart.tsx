import { formatDuration, type PageAggregate, type VisitSummary } from '../../api/send'

/**
 * Slide-by-slide time chart (docs/PLAN-send.md R6): shows average active viewing time on each page
 * across every visit, or switches to a single visitor's exact breakdown when one is selected.
 */
export function PageTimeChart({
  pages,
  selectedVisit,
  onClearVisit,
}: {
  pages: PageAggregate[]
  selectedVisit: VisitSummary | null
  onClearVisit: () => void
}) {
  const visitMap = new Map<number, number>()
  if (selectedVisit) {
    for (const p of selectedVisit.pages) visitMap.set(p.page, p.durationMs)
  }

  const rows = pages.map((p) => {
    const ms = selectedVisit ? (visitMap.get(p.page) ?? 0) : p.avgMs
    return { page: p.page, ms, views: selectedVisit ? (visitMap.has(p.page) ? 1 : 0) : p.views }
  })

  const maxMs = Math.max(1000, ...rows.map((r) => r.ms))
  const hasAny = rows.some((r) => r.ms > 0 || r.views > 0)

  return (
    <section
      className="rounded-xl border border-ash bg-paper-raised p-4 md:p-5"
      aria-labelledby="send-chart-heading"
      data-testid="send-page-chart"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="send-chart-heading" className="font-display text-base font-semibold text-ink">
            Time per page
          </h2>
          <p className="text-xs text-ink-soft">
            {selectedVisit
              ? `Showing ${selectedVisit.viewerEmail ?? 'Anonymous visitor'} on ${selectedVisit.linkName}`
              : 'Average active time spent on each page across all visits'}
          </p>
        </div>
        {selectedVisit ? (
          <button
            type="button"
            onClick={onClearVisit}
            className="rounded-full border border-ash bg-paper px-3 py-1 text-xs font-medium text-ink-soft hover:border-ash-strong hover:text-ink"
            data-testid="send-clear-visitor"
          >
            Show all visitors
          </button>
        ) : null}
      </div>

      {!hasAny ? (
        <p className="py-6 text-center text-sm text-ink-faint">
          No page views recorded yet. Share a link to start seeing where readers spend time.
        </p>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => {
            const pct = row.ms > 0 ? Math.max(4, Math.round((row.ms / maxMs) * 100)) : 0
            return (
              <div
                key={row.page}
                className="grid grid-cols-[4.5rem_1fr_4.5rem] items-center gap-3 text-xs"
                data-testid={`send-chart-page-${row.page}`}
              >
                <span className="font-medium text-ink-soft">Page {row.page}</span>
                <div className="h-5 overflow-hidden rounded-md bg-paper-sunk">
                  {pct > 0 ? (
                    <div
                      className="h-full rounded-md bg-ember transition-[width] duration-200"
                      style={{ width: `${pct}%` }}
                    />
                  ) : null}
                </div>
                <span className="text-right tabular-nums text-ink">
                  {row.ms > 0 ? formatDuration(row.ms) : row.views > 0 ? '< 1s' : '—'}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
