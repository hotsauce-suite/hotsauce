import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { HotsauceApiError } from '../../api/client'
import { type PublicDeckView, sendViewApi } from '../../api/send'
import { org, product } from '../../brand/product'
import { BrandMark } from '../../components/BrandMark'
import { Icon } from '../../components/Icon'
import { primaryButton, secondaryButton } from '../meetings/components/common'

type PdfDoc = import('pdfjs-dist').PDFDocumentProxy

const FLUSH_INTERVAL_MS = 5_000
const IDLE_CUTOFF_MS = 60_000

async function openPdf(data: ArrayBuffer): Promise<PdfDoc> {
  const pdfjs = await import('pdfjs-dist')
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = (
      await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    ).default
  }
  return pdfjs.getDocument({ data: new Uint8Array(data) }).promise
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; view: PublicDeckView }
  | { status: 'missing' }
  | { status: 'ended'; message: string }
  | { status: 'error'; message: string }

/**
 * `/d/:token`: public branded deck viewer (docs/PLAN-send.md R4, R5).
 * Runs outside AppShell without Hotsauce sign-in. Shows email/passcode gate when configured,
 * renders slides onto canvas via pdf.js, and tracks active page dwell time cleanly.
 */
export default function PublicDeckPage() {
  const { token = '' } = useParams()
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const autoUnlocked = useRef(false)

  useEffect(() => {
    let live = true
    autoUnlocked.current = false
    setLoad({ status: 'loading' })
    sendViewApi.info(token).then(
      (view) => {
        if (!live) return
        document.title = `${view.title} · ${view.orgName || product()}`
        // If no gate is set, unlock once from the real browser so bots doing plain GET don't count.
        if (view.status === 'locked' && !view.requireEmail && !view.requirePasscode) {
          if (autoUnlocked.current) return
          autoUnlocked.current = true
          sendViewApi.unlock(token, {}).then(
            (unlocked) => live && setLoad({ status: 'ready', view: unlocked }),
            () => live && setLoad({ status: 'ready', view }),
          )
          return
        }
        setLoad({ status: 'ready', view })
      },
      (err: unknown) => {
        if (!live) return
        if (err instanceof HotsauceApiError && err.status === 404) {
          setLoad({ status: 'missing' })
        } else if (err instanceof HotsauceApiError && err.status === 410) {
          setLoad({ status: 'ended', message: err.message })
        } else {
          setLoad({
            status: 'error',
            message: err instanceof Error ? err.message : 'Couldn’t open this link.',
          })
        }
      },
    )
    return () => {
      live = false
    }
  }, [token])

  if (load.status === 'ready' && load.view.status === 'ready') {
    return <DeckReader token={token} view={load.view} />
  }

  return (
    <div className="flex min-h-full flex-col bg-paper" data-testid="send-public-page">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-ash px-4 md:px-6">
        <BrandMark className="size-5" />
        <span className="font-display text-sm font-semibold text-ink">
          {load.status === 'ready' ? load.view.orgName || org() || product() : org() || product()}
        </span>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-12">
        {load.status === 'loading' ? (
          <p className="text-sm text-ink-faint">Loading…</p>
        ) : load.status === 'ready' ? (
          <GateCard
            token={token}
            view={load.view}
            onUnlocked={(unlocked) => setLoad({ status: 'ready', view: unlocked })}
          />
        ) : load.status === 'ended' ? (
          <Notice title="This link is no longer active">
            <p>{load.message || 'Ask whoever sent this document for a new link.'}</p>
          </Notice>
        ) : load.status === 'missing' ? (
          <Notice title="This link doesn’t open">
            <p>Check the address, or ask whoever sent it for a fresh link.</p>
          </Notice>
        ) : (
          <Notice title="Couldn’t open the document">
            <p>{load.message}</p>
          </Notice>
        )}
      </main>
    </div>
  )
}

function GateCard({
  token,
  view,
  onUnlocked,
}: {
  token: string
  view: PublicDeckView
  onUnlocked: (view: PublicDeckView) => void
}) {
  const emailId = useId()
  const passId = useId()
  const [email, setEmail] = useState('')
  const [passcode, setPasscode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const unlocked = await sendViewApi.unlock(token, {
        ...(view.requireEmail ? { email: email.trim() } : {}),
        ...(view.requirePasscode ? { passcode } : {}),
      })
      onUnlocked(unlocked)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t open this document.')
      setBusy(false)
    }
  }

  return (
    <div
      className="w-full max-w-md rounded-2xl border border-ash bg-paper-raised p-6 shadow-sm md:p-8"
      data-testid="send-gate"
    >
      <div className="mb-5 flex items-center gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-ember-wash text-ember-strong">
          <Icon name={view.requirePasscode ? 'lock' : 'send'} className="size-5" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate font-display text-xl font-semibold text-ink">{view.title}</h1>
          <p className="text-xs text-ink-soft">
            Shared by {view.orgName || product()} · {view.pageCount}{' '}
            {view.pageCount === 1 ? 'page' : 'pages'}
          </p>
        </div>
      </div>

      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        {view.requireEmail ? (
          <div>
            <label htmlFor={emailId} className="mb-1 block text-xs font-medium text-ink-soft">
              Email address
            </label>
            <input
              id={emailId}
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              data-testid="send-gate-email"
              className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
            />
          </div>
        ) : null}

        {view.requirePasscode ? (
          <div>
            <label htmlFor={passId} className="mb-1 block text-xs font-medium text-ink-soft">
              Passcode
            </label>
            <input
              id={passId}
              type="password"
              required
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="Enter passcode"
              data-testid="send-gate-passcode"
              className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
            />
          </div>
        ) : null}

        {error ? (
          <p
            role="alert"
            data-testid="send-gate-error"
            className="rounded-lg bg-ember-wash px-3 py-2 text-xs text-ember-strong"
          >
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={busy}
          data-testid="send-gate-submit"
          className={`${primaryButton} h-10 w-full justify-center disabled:opacity-50`}
        >
          {busy ? 'Opening…' : 'View document'}
        </button>
      </form>
    </div>
  )
}

function DeckReader({ token, view }: { token: string; view: PublicDeckView }) {
  const viewerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const [pdfDoc, setPdfDoc] = useState<PdfDoc | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [showThumbs, setShowThumbs] = useState(false)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  const [isFullscreen, setIsFullscreen] = useState(false)

  const totalPages = pdfDoc?.numPages ?? view.pageCount

  // Load PDF bytes through the gated server proxy (uses HttpOnly viewer session cookie).
  useEffect(() => {
    let live = true
    let opened: PdfDoc | null = null
    setPdfError(null)
    sendViewApi
      .pdf(token)
      .then((buf) => openPdf(buf))
      .then(
        (doc) => {
          opened = doc
          if (live) setPdfDoc(doc)
          else void doc.destroy()
        },
        (err: unknown) => {
          if (!live) return
          setPdfError(err instanceof Error ? err.message : 'Couldn’t render this PDF.')
        },
      )
    return () => {
      live = false
      void opened?.destroy()
    }
  }, [token])

  // Single source of truth for active viewing time per page: pauses when tab is hidden or idle
  // (>60s), flushes every 5s, flushes the exact remaining active ms on page change, and uses
  // sendBeacon on tab hide/close so nothing is double-counted or dropped.
  const pageRef = useRef(page)
  pageRef.current = page
  const trackerRef = useRef<{
    switchPage: (nextPage: number) => void
  } | null>(null)

  useEffect(() => {
    if (!pdfDoc) return
    let activeStart: number | null = document.hidden ? null : Date.now()
    let lastInteraction = Date.now()
    let accumulatedMs = 0
    let trackedPage = pageRef.current

    // Record entering the initial page immediately so single-slide visits register.
    void sendViewApi.track(token, trackedPage, 0)

    const harvest = () => {
      if (activeStart === null) return
      const now = Date.now()
      const cappedEnd = Math.min(now, lastInteraction + IDLE_CUTOFF_MS)
      if (cappedEnd > activeStart) {
        accumulatedMs += cappedEnd - activeStart
      }
      activeStart = document.hidden ? null : now
    }

    const flush = (useBeacon: boolean) => {
      harvest()
      if (accumulatedMs <= 0) return
      const delta = accumulatedMs
      accumulatedMs = 0
      if (useBeacon) sendViewApi.trackBeacon(token, trackedPage, delta)
      else void sendViewApi.track(token, trackedPage, delta)
    }

    trackerRef.current = {
      switchPage(nextPage: number) {
        if (nextPage === trackedPage) return
        flush(false)
        trackedPage = nextPage
        lastInteraction = Date.now()
        activeStart = document.hidden ? null : Date.now()
        void sendViewApi.track(token, trackedPage, 0)
      },
    }

    const onInteract = () => {
      const now = Date.now()
      if (!document.hidden && activeStart === null) activeStart = now
      else if (activeStart !== null && now - lastInteraction > IDLE_CUTOFF_MS) {
        harvest()
        activeStart = now
      }
      lastInteraction = now
    }

    const onVisibility = () => {
      if (document.hidden) {
        flush(true)
        activeStart = null
      } else {
        const now = Date.now()
        lastInteraction = now
        activeStart = now
      }
    }

    const onPageHide = () => flush(true)

    const timer = window.setInterval(() => flush(false), FLUSH_INTERVAL_MS)

    window.addEventListener('pointerdown', onInteract, { passive: true })
    window.addEventListener('keydown', onInteract, { passive: true })
    window.addEventListener('wheel', onInteract, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)

    return () => {
      trackerRef.current = null
      window.clearInterval(timer)
      window.removeEventListener('pointerdown', onInteract)
      window.removeEventListener('keydown', onInteract)
      window.removeEventListener('wheel', onInteract)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      flush(true)
    }
  }, [pdfDoc, token])

  useEffect(() => {
    trackerRef.current?.switchPage(page)
  }, [page])

  const go = useCallback(
    (next: number) => {
      setPage(Math.max(1, Math.min(totalPages, next)))
    },
    [totalPages],
  )

  const toggleFullscreen = useCallback(() => {
    const el = viewerRef.current
    if (!el) return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void el.requestFullscreen?.().catch(() => {})
    }
  }, [])

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  // Keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault()
        go(page + 1)
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        go(page - 1)
      } else if (e.key === 'Home') {
        e.preventDefault()
        go(1)
      } else if (e.key === 'End') {
        e.preventDefault()
        go(totalPages)
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        toggleFullscreen()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, page, totalPages, toggleFullscreen])

  // Observe stage dimensions so canvas scales crisply to fit.
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setStageSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) })
    }
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Render active page onto canvas.
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current || stageSize.width === 0 || stageSize.height === 0) return
    let live = true
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null
    void pdfDoc.getPage(page).then((pdfPage) => {
      if (!live || !canvasRef.current) return
      const unscaled = pdfPage.getViewport({ scale: 1 })
      const padX = 32
      const padY = 32
      const fitW = Math.max(200, stageSize.width - padX) / unscaled.width
      const fitH = Math.max(200, stageSize.height - padY) / unscaled.height
      const cssScale = Math.min(fitW, fitH) * zoom
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = pdfPage.getViewport({ scale: cssScale * dpr })
      const canvas = canvasRef.current
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      canvas.style.width = `${Math.floor(unscaled.width * cssScale)}px`
      canvas.style.height = `${Math.floor(unscaled.height * cssScale)}px`
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      renderTask = pdfPage.render({ canvas, canvasContext: ctx, viewport })
      renderTask.promise.catch(() => {})
    })
    return () => {
      live = false
      renderTask?.cancel()
    }
  }, [pdfDoc, page, stageSize.width, stageSize.height, zoom])

  // Touch swipe navigation on mobile.
  const touchStartX = useRef<number | null>(null)
  const onTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0]?.clientX ?? null
  }
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current
    const delta = endX - touchStartX.current
    touchStartX.current = null
    if (Math.abs(delta) < 48) return
    if (delta < 0) go(page + 1)
    else go(page - 1)
  }

  return (
    <div ref={viewerRef} className="flex h-dvh flex-col bg-paper" data-testid="send-viewer">
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-ash bg-paper-raised px-3 pt-[env(safe-area-inset-top)] md:px-5">
        <BrandMark className="size-5 shrink-0" />
        <span className="hidden font-display text-sm font-semibold text-ink sm:inline">
          {view.orgName || org() || product()}
        </span>
        <span className="hidden text-ink-faint sm:inline">/</span>
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{view.title}</h1>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowThumbs((v) => !v)}
            className={`${secondaryButton} hidden h-8 px-2.5 text-xs sm:inline-flex`}
            aria-pressed={showThumbs}
          >
            Pages
          </button>
          <div className="hidden items-center gap-1 rounded-lg border border-ash bg-paper px-1 sm:flex">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
              aria-label="Zoom out"
              className="px-1.5 py-1 text-xs text-ink-soft hover:text-ink"
            >
              −
            </button>
            <span className="w-10 text-center text-xs tabular-nums text-ink">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.5, Math.round((z + 0.25) * 100) / 100))}
              aria-label="Zoom in"
              className="px-1.5 py-1 text-xs text-ink-soft hover:text-ink"
            >
              +
            </button>
          </div>
          <button
            type="button"
            onClick={toggleFullscreen}
            className={`${secondaryButton} h-8 px-2.5 text-xs`}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
          >
            <Icon name="present" className="size-3.5" />
          </button>
          {view.allowDownload ? (
            <a
              href={sendViewApi.downloadUrl(token)}
              className={`${primaryButton} h-8 px-3 text-xs`}
              data-testid="send-viewer-download"
            >
              <Icon name="download" className="size-3.5" />
              Download
            </a>
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {showThumbs ? (
          <aside
            className="hidden w-40 shrink-0 overflow-y-auto border-r border-ash bg-paper-raised p-2 sm:block"
            aria-label="Pages"
          >
            <div className="space-y-1.5">
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => go(n)}
                  className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                    n === page
                      ? 'border-ember bg-ember-wash text-ember-strong'
                      : 'border-ash bg-paper text-ink-soft hover:text-ink'
                  }`}
                >
                  <span>Page {n}</span>
                </button>
              ))}
            </div>
          </aside>
        ) : null}

        <div
          ref={stageRef}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-paper-sunk/60 p-4"
        >
          {pdfError ? (
            <p
              role="alert"
              className="rounded-lg bg-ember-wash px-4 py-3 text-sm text-ember-strong"
            >
              {pdfError}
            </p>
          ) : !pdfDoc ? (
            <p className="text-sm text-ink-faint">Loading document…</p>
          ) : (
            <canvas
              ref={canvasRef}
              onContextMenu={(e) => {
                if (!view.allowDownload) e.preventDefault()
              }}
              className="rounded-md bg-white shadow-md ring-1 ring-ash"
              data-testid="send-viewer-canvas"
            />
          )}
        </div>
      </div>

      <footer className="flex min-h-12 shrink-0 items-center justify-center gap-3 border-t border-ash bg-paper-raised px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={() => go(page - 1)}
          disabled={page <= 1}
          data-testid="send-prev-page"
          className={`${secondaryButton} h-8 px-3 text-xs disabled:opacity-40`}
        >
          <Icon name="back" className="size-3.5" />
          Previous
        </button>
        <span
          className="min-w-20 text-center text-xs font-medium tabular-nums text-ink"
          data-testid="send-page-indicator"
        >
          {page} / {totalPages}
        </span>
        <button
          type="button"
          onClick={() => go(page + 1)}
          disabled={page >= totalPages}
          data-testid="send-next-page"
          className={`${secondaryButton} h-8 px-3 text-xs disabled:opacity-40`}
        >
          Next
          <Icon name="forward" className="size-3.5" />
        </button>
      </footer>
    </div>
  )
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-md text-center" role="alert">
      <h1 className="font-display text-2xl font-semibold text-ink">{title}</h1>
      <div className="mt-2 text-sm text-ink-soft">{children}</div>
    </div>
  )
}
