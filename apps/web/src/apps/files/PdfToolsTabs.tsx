// Sub-views for PDF tools (Pages, Split, Shrink, Make searchable, Redact, and the PDF picker).

import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react'
import { type DriveFile, filesApi, formatBytes } from '../../api/files'
import { Dialog } from '../../components/Dialog'
import { Icon } from '../../components/Icon'
import { macReader } from '../../lib/pdf/ocr'
import type { PdfView, ShownBox } from '../../lib/pdf/render'
import { type PagePick, PdfToolError, parseRanges, type ShrinkLevel } from '../../lib/pdf/tools'
import { primaryButton, secondaryButton } from '../meetings/components/common'
import { isPdfFile } from './pdfTypes'

export interface Source {
  name: string
  bytes: Uint8Array
  view: PdfView
}

export interface PageCard extends PagePick {
  key: string
  rotate: number
}

export function pdfErrorMessage(err: unknown): string {
  if (err instanceof PdfToolError) return err.message
  return err instanceof Error && err.message ? err.message : 'Something went wrong'
}

/** A page drawn small, cached per source and page. */
function Thumb({
  view,
  page,
  rotate,
  side = 220,
}: {
  view: PdfView
  page: number
  rotate: number
  side?: number
}) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void import('../../lib/pdf/render').then(async ({ drawPage }) => {
      try {
        const canvas = await drawPage(view, page, side)
        if (live) setSrc(canvas.toDataURL('image/jpeg', 0.8))
        canvas.width = 0
      } catch {
        if (live) setSrc('')
      }
    })
    return () => {
      live = false
    }
  }, [view, page, side])
  return (
    <div className="grid aspect-[3/4] w-full place-items-center overflow-hidden rounded-md bg-paper-sunk">
      {src ? (
        <img
          src={src}
          alt={`Page ${page}`}
          className="max-h-full max-w-full shadow-sm transition-transform"
          style={{ transform: `rotate(${rotate}deg)${rotate % 180 ? ' scale(0.75)' : ''}` }}
        />
      ) : (
        <span className="text-xs text-ink-faint">{src === '' ? 'Can’t show' : '…'}</span>
      )}
    </div>
  )
}

const iconButton =
  'grid size-7 place-items-center rounded-md text-ink-soft hover:bg-paper-sunk hover:text-ink disabled:opacity-40'

export function PagesTab({
  sources,
  pages,
  setPages,
  busy,
  onAddFromFiles,
  onAddFromComputer,
  onSave,
}: {
  sources: Source[]
  pages: PageCard[]
  setPages: (f: (p: PageCard[]) => PageCard[]) => void
  busy: boolean
  onAddFromFiles: () => void
  onAddFromComputer: () => void
  onSave: () => void
}) {
  const [dragging, setDragging] = useState<string | null>(null)
  const move = (from: number, to: number) =>
    setPages((list) => {
      if (to < 0 || to >= list.length) return list
      const next = [...list]
      const [card] = next.splice(from, 1)
      if (card) next.splice(to, 0, card)
      return next
    })
  const patch = (key: string, fn: (c: PageCard) => PageCard | null) =>
    setPages((list) => list.flatMap((c) => (c.key === key ? (fn(c) ?? []) : [c])))
  const letter = (i: number) => (sources.length > 1 ? `${String.fromCharCode(65 + (i % 26))} ` : '')
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-soft">
        Turn, move or remove pages, or add pages from other PDFs, then save a new PDF beside this
        one.
        {sources.length > 1
          ? ` Letters show which PDF a page came from: ${sources.map((s, i) => `${letter(i).trim()} ${s.name}`).join(', ')}.`
          : ''}
      </p>
      <ol
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
        data-testid="pdf-pages"
      >
        {pages.map((card, i) => {
          const source = sources[card.source]
          if (!source) return null
          return (
            <li
              key={card.key}
              data-testid="pdf-page"
              data-rotate={card.rotate}
              draggable={!busy}
              onDragStart={(e) => {
                setDragging(card.key)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (dragging) e.preventDefault()
              }}
              onDrop={(e) => {
                e.preventDefault()
                const from = pages.findIndex((p) => p.key === dragging)
                if (from >= 0) move(from, i)
                setDragging(null)
              }}
              onDragEnd={() => setDragging(null)}
              className={`flex flex-col gap-1 rounded-lg border p-2 ${
                dragging === card.key ? 'border-ember opacity-60' : 'border-ash'
              }`}
            >
              <Thumb view={source.view} page={card.index + 1} rotate={card.rotate} />
              <div className="flex items-center justify-between text-xs text-ink-soft">
                <span className="tabular-nums" title={source.name}>
                  {i + 1}
                  <span className="text-ink-faint">
                    {' '}
                    · {letter(card.source)}p{card.index + 1}
                  </span>
                </span>
                <span className="flex">
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={`Turn page ${i + 1} left`}
                    disabled={busy}
                    onClick={() =>
                      patch(card.key, (c) => ({ ...c, rotate: (c.rotate + 270) % 360 }))
                    }
                  >
                    <Icon name="rotateLeft" />
                  </button>
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={`Turn page ${i + 1} right`}
                    data-testid="pdf-page-rotate"
                    disabled={busy}
                    onClick={() =>
                      patch(card.key, (c) => ({ ...c, rotate: (c.rotate + 90) % 360 }))
                    }
                  >
                    <Icon name="rotate" />
                  </button>
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex">
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={`Move page ${i + 1} earlier`}
                    disabled={busy || i === 0}
                    onClick={() => move(i, i - 1)}
                  >
                    <Icon name="back" />
                  </button>
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={`Move page ${i + 1} later`}
                    data-testid="pdf-page-later"
                    disabled={busy || i === pages.length - 1}
                    onClick={() => move(i, i + 1)}
                  >
                    <Icon name="forward" />
                  </button>
                </span>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={`Remove page ${i + 1}`}
                  data-testid="pdf-page-remove"
                  disabled={busy || pages.length === 1}
                  onClick={() => patch(card.key, () => null)}
                >
                  <Icon name="trash" />
                </button>
              </div>
            </li>
          )
        })}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap gap-2">
          <button
            type="button"
            className={`${secondaryButton} h-9`}
            disabled={busy}
            onClick={onAddFromFiles}
            data-testid="pdf-add-files"
          >
            <Icon name="plus" />
            Add a PDF from Files
          </button>
          <button
            type="button"
            className={`${secondaryButton} h-9`}
            disabled={busy}
            onClick={onAddFromComputer}
          >
            <Icon name="upload" />
            Add from this computer
          </button>
        </span>
        <button
          type="button"
          className={`${primaryButton} h-9`}
          disabled={busy || pages.length === 0}
          onClick={onSave}
          data-testid="pdf-pages-save"
        >
          Save as new PDF
        </button>
      </div>
    </div>
  )
}

export function SplitTab({
  pageCount,
  busy,
  onSplit,
}: {
  pageCount: number
  busy: boolean
  onSplit: (groups: number[][]) => void
}) {
  const [mode, setMode] = useState<'each' | 'ranges'>('ranges')
  const [ranges, setRanges] = useState(
    pageCount > 1 ? `1-${Math.ceil(pageCount / 2)}, ${Math.ceil(pageCount / 2) + 1}-` : '1',
  )
  const [error, setError] = useState<string | null>(null)
  const go = () => {
    setError(null)
    if (mode === 'each') return onSplit(Array.from({ length: pageCount }, (_, i) => [i]))
    try {
      onSplit(parseRanges(ranges, pageCount))
    } catch (err) {
      setError(pdfErrorMessage(err))
    }
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-ink-soft">
        This PDF has {pageCount} page{pageCount === 1 ? '' : 's'}. Each part is saved as its own PDF
        beside this one.
      </p>
      <label className="flex items-center gap-2">
        <input type="radio" checked={mode === 'ranges'} onChange={() => setMode('ranges')} />
        Pages I choose
      </label>
      {mode === 'ranges' ? (
        <div className="ml-6 flex flex-col gap-1">
          <input
            value={ranges}
            onChange={(e) => setRanges(e.target.value)}
            aria-label="Pages for each part"
            data-testid="pdf-split-ranges"
            className="h-9 max-w-sm rounded-lg border border-ash bg-paper px-3"
          />
          <span className="text-xs text-ink-faint">
            Commas between parts, like 1-3, 5, 8- (8- runs to the end).
          </span>
        </div>
      ) : null}
      <label className="flex items-center gap-2">
        <input
          type="radio"
          checked={mode === 'each'}
          onChange={() => setMode('each')}
          data-testid="pdf-split-each"
        />
        Every page on its own ({pageCount} PDF{pageCount === 1 ? '' : 's'})
      </label>
      {error ? (
        <p role="alert" className="text-ember-strong" data-testid="pdf-split-error">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className={`${primaryButton} h-9`}
          disabled={busy}
          onClick={go}
          data-testid="pdf-split-save"
        >
          <Icon name="scissors" />
          Split
        </button>
      </div>
    </div>
  )
}

const LEVELS: Array<{ id: ShrinkLevel; label: string; hint: string }> = [
  { id: 'email', label: 'For email', hint: 'Smallest. Pictures look fine on a screen.' },
  { id: 'balanced', label: 'Balanced', hint: 'Smaller, still good for printing.' },
  {
    id: 'keep',
    label: 'Keep quality',
    hint: 'Pictures stay as they are; only the file is tidied.',
  },
]

export function ShrinkTab({
  size,
  busy,
  onShrink,
}: {
  size: number
  busy: boolean
  onShrink: (level: ShrinkLevel) => void
}) {
  const [level, setLevel] = useState<ShrinkLevel>('email')
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-ink-soft">
        This PDF is {formatBytes(size)}. Shrinking saves a smaller copy beside it.
      </p>
      {LEVELS.map((l) => (
        <label key={l.id} className="flex items-start gap-2">
          <input
            type="radio"
            className="mt-1"
            checked={level === l.id}
            onChange={() => setLevel(l.id)}
            data-testid={`pdf-shrink-${l.id}`}
          />
          <span>
            <span className="font-medium text-ink">{l.label}</span>
            <span className="block text-xs text-ink-faint">{l.hint}</span>
          </span>
        </label>
      ))}
      <div className="flex justify-end">
        <button
          type="button"
          className={`${primaryButton} h-9`}
          disabled={busy}
          onClick={() => onShrink(level)}
          data-testid="pdf-shrink-save"
        >
          <Icon name="shrink" />
          Shrink
        </button>
      </div>
    </div>
  )
}

export interface SearchableReviewState {
  pages: Array<{ pageIndex: number; lines: import('../../lib/pdf/tools').ReadText[] }>
  skipped: number
  reviewedKeys?: string[] | undefined
}

const UNCERTAIN_THRESHOLD = 80

export function SearchableTab({
  busy,
  review,
  onChangeReview,
  onRun,
  onRunReview,
  onSaveReviewed,
  onDiscardReview,
}: {
  busy: string | null
  review: SearchableReviewState | null
  onChangeReview: (next: SearchableReviewState) => void
  onRun: () => void
  onRunReview: () => void
  onSaveReviewed: (pages: SearchableReviewState['pages']) => void
  onDiscardReview: () => void
}) {
  const onMac = macReader() !== null
  const [cursor, setCursor] = useState<string | null>(null)
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map())

  if (review) {
    const reviewedSet = new Set(review.reviewedKeys ?? [])
    const uncertainKeys: string[] = []
    // An edit removes the current line from the uncertain list. Count through its stable
    // page/line key so the line immediately after it remains next, including across pages.
    let nextIndex = 0
    let hasConfidenceScores = false
    let hasAnyText = false
    for (const page of review.pages) {
      for (const [li, line] of page.lines.entries()) {
        if (line.text.trim().length > 0) hasAnyText = true
        if (line.confidence !== undefined) {
          hasConfidenceScores = true
          const key = `${page.pageIndex}:${li}`
          if (line.confidence < UNCERTAIN_THRESHOLD && !reviewedSet.has(key)) {
            uncertainKeys.push(key)
          }
          if (key === cursor) nextIndex = uncertainKeys.length
        }
      }
    }
    const jumpNextUncertain = () => {
      if (uncertainKeys.length === 0) return
      const key = uncertainKeys[nextIndex % uncertainKeys.length] as string
      const el = inputRefs.current.get(key)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el?.focus()
      el?.select()
    }
    const updateLine = (pageIndex: number, lineIdx: number, text: string) => {
      const key = `${pageIndex}:${lineIdx}`
      const nextReviewed = reviewedSet.has(key)
        ? review.reviewedKeys
        : [...(review.reviewedKeys ?? []), key]
      onChangeReview({
        ...review,
        reviewedKeys: nextReviewed,
        pages: review.pages.map((p) =>
          p.pageIndex === pageIndex
            ? {
                ...p,
                lines: p.lines.map((l, idx) => (idx === lineIdx ? { ...l, text } : l)),
              }
            : p,
        ),
      })
    }
    return (
      <div className="flex flex-col gap-3 text-sm" data-testid="pdf-ocr-review">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ash bg-paper-sunk/60 px-3 py-2 text-xs text-ink-soft">
          <span>
            Read {review.pages.length} page{review.pages.length === 1 ? '' : 's'}
            {uncertainKeys.length > 0
              ? ` · ${uncertainKeys.length} uncertain line${uncertainKeys.length === 1 ? '' : 's'} highlighted`
              : hasConfidenceScores
                ? ' · all recognized lines look clear'
                : ' · review or edit recognized lines below'}
          </span>
          {uncertainKeys.length > 0 ? (
            <button
              type="button"
              className={`${secondaryButton} h-10 text-xs sm:h-8`}
              onClick={jumpNextUncertain}
              data-testid="pdf-ocr-next-uncertain"
            >
              Next uncertain line
            </button>
          ) : null}
        </div>
        <div className="flex max-h-[48vh] flex-col gap-3 overflow-y-auto rounded-lg border border-ash bg-paper-sunk/40 p-3">
          {review.pages.map((page) => (
            <div key={page.pageIndex} className="flex flex-col gap-1.5">
              <p className="text-xs font-medium text-ink-soft">Page {page.pageIndex + 1}</p>
              {page.lines.length === 0 ? (
                <p className="text-xs text-ink-faint">No words found on this page.</p>
              ) : (
                page.lines.map((line, li) => {
                  const key = `${page.pageIndex}:${li}`
                  const uncertain =
                    line.confidence !== undefined &&
                    line.confidence < UNCERTAIN_THRESHOLD &&
                    !reviewedSet.has(key)
                  return (
                    <div key={key} className="flex items-center gap-2">
                      <input
                        ref={(el) => {
                          if (el) inputRefs.current.set(key, el)
                          else inputRefs.current.delete(key)
                        }}
                        type="text"
                        value={line.text}
                        disabled={!!busy}
                        aria-label={`Page ${page.pageIndex + 1}, line ${li + 1}`}
                        data-testid={uncertain ? 'pdf-ocr-line-uncertain' : 'pdf-ocr-line'}
                        onFocus={() => setCursor(key)}
                        onChange={(e) => updateLine(page.pageIndex, li, e.target.value)}
                        className={`h-10 min-w-0 flex-1 rounded-md border px-2.5 text-base text-ink focus:border-ember focus:outline-none sm:h-8 sm:text-sm ${
                          uncertain ? 'border-ember/60 bg-ember-wash/40' : 'border-ash bg-paper'
                        }`}
                      />
                      {line.confidence !== undefined ? (
                        <span
                          className={`w-9 shrink-0 text-right text-xs tabular-nums ${
                            uncertain ? 'font-medium text-ember-strong' : 'text-ink-faint'
                          }`}
                          title={`Recognition confidence: ${line.confidence}%`}
                        >
                          {line.confidence}%
                        </span>
                      ) : null}
                    </div>
                  )
                })
              )}
            </div>
          ))}
        </div>
        {busy ? (
          <p role="status" className="text-ink-soft" data-testid="pdf-searchable-progress">
            {busy}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            className={`${secondaryButton} h-10 sm:h-9`}
            disabled={!!busy}
            onClick={onDiscardReview}
          >
            Start over
          </button>
          <button
            type="button"
            className={`${primaryButton} h-10 sm:h-9`}
            disabled={!!busy || !hasAnyText}
            onClick={() => onSaveReviewed(review.pages)}
            data-testid="pdf-searchable-save"
          >
            <Icon name="check" />
            Save searchable PDF
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-ink-soft">
        Reads the words on scanned pages and adds them as hidden text, so you can search, select and
        copy them. The pages look the same. Pages that already have text are left as they are.
      </p>
      <p className="text-xs text-ink-faint">
        {onMac
          ? 'Your Mac reads the pages on this device and detects the language automatically.'
          : 'Reads English. The first time, it fetches a 9 MB reading kit from this server.'}
      </p>
      {busy ? (
        <p role="status" className="text-ink-soft" data-testid="pdf-searchable-progress">
          {busy}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          className={`${secondaryButton} h-9`}
          disabled={!!busy}
          onClick={() => {
            setCursor(null)
            onRunReview()
          }}
          data-testid="pdf-searchable-review"
        >
          Review text first
        </button>
        <button
          type="button"
          className={`${primaryButton} h-9`}
          disabled={!!busy}
          onClick={onRun}
          data-testid="pdf-searchable-run"
        >
          <Icon name="search" />
          Make searchable
        </button>
      </div>
    </div>
  )
}

function RedactPage({
  view,
  page,
  boxes,
  onAdd,
  onRemove,
  disabled,
}: {
  view: PdfView
  page: number
  boxes: ShownBox[]
  onAdd: (b: ShownBox) => void
  onRemove: (i: number) => void
  disabled: boolean
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(
    null,
  )
  const area = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    void import('../../lib/pdf/render')
      .then(async ({ drawPage }) => {
        const canvas = await drawPage(view, page, 1100)
        if (live) setSrc(canvas.toDataURL('image/jpeg', 0.85))
        canvas.width = 0
      })
      .catch(() => {
        if (live) setSrc('')
      })
    return () => {
      live = false
    }
  }, [view, page])
  const at = (e: ReactPointerEvent) => {
    const r = area.current?.getBoundingClientRect()
    if (!r) return { x: 0, y: 0 }
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    }
  }
  const shown = draft
    ? {
        x: Math.min(draft.x0, draft.x1),
        y: Math.min(draft.y0, draft.y1),
        width: Math.abs(draft.x1 - draft.x0),
        height: Math.abs(draft.y1 - draft.y0),
      }
    : null
  return (
    <figure className="flex flex-col items-center gap-1">
      <div
        ref={area}
        data-testid="pdf-redact-page"
        className={`relative w-full max-w-2xl touch-none select-none overflow-hidden rounded-md border border-ash bg-paper ${
          disabled ? '' : 'cursor-crosshair'
        }`}
        onPointerDown={(e) => {
          if (disabled || (e.target as HTMLElement).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          const p = at(e)
          setDraft({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
        }}
        onPointerMove={(e) => {
          if (!draft) return
          const p = at(e)
          setDraft({ ...draft, x1: p.x, y1: p.y })
        }}
        onPointerUp={() => {
          if (shown && shown.width > 0.005 && shown.height > 0.004) onAdd(shown)
          setDraft(null)
        }}
      >
        {src ? (
          <img src={src} alt={`Page ${page}`} className="block w-full" draggable={false} />
        ) : (
          <div className="flex aspect-[3/4] w-full items-center justify-center bg-paper-sunk text-xs text-ink-faint">
            {src === '' ? 'This page can’t be shown' : null}
          </div>
        )}
        {boxes.map((b, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: boxes are only added or removed
            key={i}
            data-testid="pdf-redact-box"
            className="group absolute bg-ink/85 outline outline-2 outline-ember"
            style={{
              left: `${b.x * 100}%`,
              top: `${b.y * 100}%`,
              width: `${b.width * 100}%`,
              height: `${b.height * 100}%`,
            }}
          >
            {disabled ? null : (
              <button
                type="button"
                aria-label="Remove this box"
                className="absolute -top-2.5 -right-2.5 grid size-5 place-items-center rounded-full bg-paper-raised text-ink shadow-float"
                onClick={() => onRemove(i)}
              >
                <Icon name="close" className="size-3" />
              </button>
            )}
          </div>
        ))}
        {shown ? (
          <div
            className="absolute border-2 border-dashed border-ember bg-ink/40"
            style={{
              left: `${shown.x * 100}%`,
              top: `${shown.y * 100}%`,
              width: `${shown.width * 100}%`,
              height: `${shown.height * 100}%`,
            }}
          />
        ) : null}
      </div>
      <figcaption className="text-xs text-ink-faint">Page {page}</figcaption>
    </figure>
  )
}

export function RedactTab({
  view,
  busy,
  onRedact,
}: {
  view: PdfView
  busy: string | null
  onRedact: (boxes: Map<number, ShownBox[]>) => void
}) {
  const [boxes, setBoxes] = useState<Map<number, ShownBox[]>>(new Map())
  const [find, setFind] = useState('')
  const [found, setFound] = useState<string | null>(null)
  const [finding, setFinding] = useState(false)
  const total = [...boxes.values()].reduce((n, b) => n + b.length, 0)
  const pagesWith = [...boxes.values()].filter((b) => b.length).length
  const add = (page: number, list: ShownBox[]) =>
    setBoxes((prev) => {
      const next = new Map(prev)
      next.set(page, [...(next.get(page) ?? []), ...list])
      return next
    })
  const findAll = async () => {
    setFinding(true)
    setFound('Finding…')
    try {
      const { findText } = await import('../../lib/pdf/render')
      let count = 0
      for (let n = 1; n <= view.numPages; n++) {
        const list = await findText(view, n, find)
        if (list.length) add(n - 1, list)
        count += list.length
      }
      setFound(
        count
          ? `Boxed ${count} place${count === 1 ? '' : 's'}. Check each page before saving.`
          : 'Not found. Scanned pages have no text to find: draw boxes on them instead.',
      )
    } catch {
      setFound('Couldn’t search this PDF’s text. Draw boxes on the pages instead.')
    } finally {
      setFinding(false)
    }
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-ink-soft">
        Drag across what to hide, or find words to box them everywhere. Saving paints the boxes
        solid black and turns those pages into pictures, so nothing under a box can be copied or
        recovered. Other pages stay as they are.
      </p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (find.trim()) void findAll()
        }}
      >
        <input
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder="Find words to black out"
          aria-label="Find words to black out"
          data-testid="pdf-redact-find"
          className="h-9 min-w-0 flex-1 rounded-lg border border-ash bg-paper px-3"
        />
        <button
          type="submit"
          className={`${secondaryButton} h-9`}
          disabled={!!busy || finding || !find.trim()}
          data-testid="pdf-redact-find-go"
        >
          Box every match
        </button>
      </form>
      {found ? (
        <p className="text-xs text-ink-soft" data-testid="pdf-redact-found">
          {found}
        </p>
      ) : null}
      <div className="flex max-h-[55vh] flex-col gap-4 overflow-y-auto rounded-lg bg-paper-sunk p-3">
        {Array.from({ length: view.numPages }, (_, i) => (
          <RedactPage
            // biome-ignore lint/suspicious/noArrayIndexKey: pages are fixed and in order
            key={i}
            view={view}
            page={i + 1}
            boxes={boxes.get(i) ?? []}
            disabled={!!busy}
            onAdd={(b) => add(i, [b])}
            onRemove={(j) =>
              setBoxes((prev) => {
                const next = new Map(prev)
                next.set(
                  i,
                  (next.get(i) ?? []).filter((_, k) => k !== j),
                )
                return next
              })
            }
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-ink-faint" role="status">
          {busy ??
            (total
              ? `${total} box${total === 1 ? '' : 'es'} on ${pagesWith} page${pagesWith === 1 ? '' : 's'}`
              : 'No boxes yet')}
        </span>
        <span className="flex gap-2">
          {total ? (
            <button
              type="button"
              className={`${secondaryButton} h-9`}
              disabled={!!busy}
              onClick={() => setBoxes(new Map())}
            >
              Clear boxes
            </button>
          ) : null}
          <button
            type="button"
            className={`${primaryButton} h-9`}
            disabled={!!busy || finding || total === 0}
            onClick={() => onRedact(boxes)}
            data-testid="pdf-redact-save"
          >
            <Icon name="eyeOff" />
            Redact and save
          </button>
        </span>
      </div>
    </div>
  )
}

/** Picks another PDF from Files to add to Pages. */
export function PdfPicker({
  space,
  folder,
  onPick,
  onClose,
}: {
  space: string
  folder: string
  onPick: (f: DriveFile) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [files, setFiles] = useState<DriveFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const t = setTimeout(
      () =>
        filesApi.list(space, q ? '' : folder, q).then(
          (l) => live && setFiles(l.files.filter(isPdfFile)),
          (e: unknown) => live && setError(pdfErrorMessage(e)),
        ),
      q ? 200 : 0,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [space, folder, q])
  return (
    <Dialog title="Add a PDF from Files" onClose={onClose} testId="pdf-picker">
      <div className="flex flex-col gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search PDFs"
          aria-label="Search PDFs"
          className="h-9 rounded-lg border border-ash bg-paper px-3 text-sm"
        />
        {error ? <p className="text-sm text-ember-strong">{error}</p> : null}
        {files === null ? <p className="text-sm text-ink-faint">Loading…</p> : null}
        {files?.length === 0 ? (
          <p className="text-sm text-ink-faint">
            {q ? 'No PDFs match.' : 'No other PDFs in this folder. Search to look everywhere.'}
          </p>
        ) : null}
        <ul className="flex max-h-80 flex-col divide-y divide-ash/70 overflow-y-auto">
          {files?.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                data-testid="pdf-picker-file"
                className="flex w-full items-center gap-3 py-2 text-left text-sm hover:text-ember-strong"
                onClick={() => onPick(f)}
              >
                <Icon name="docs" className="size-4 text-ink-faint" />
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                <span className="text-xs text-ink-faint">{formatBytes(f.size)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}
