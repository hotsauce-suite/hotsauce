// PDF tools (docs/PLAN-pdf-tools.md): one panel for a PDF in Files, with Pages (combine, reorder,
// rotate, remove), Split, Shrink, Make searchable and Redact. The browser does the work and every
// result is uploaded as a new PDF beside the original, which never changes.

import { useEffect, useRef, useState } from 'react'
import { type DriveFile, filesApi, formatBytes, uploadFile } from '../../api/files'
import { Dialog } from '../../components/Dialog'
import { rangeLabel, resultName } from '../../lib/pdf/tools'
import { secondaryButton } from '../meetings/components/common'
import { filesBus } from './bus'
import {
  type PdfOutputChoice,
  PdfOutputDialog,
  PdfUnlockPanel,
  SecurityTab,
} from './PdfSecurityTab'
import {
  pdfErrorMessage as message,
  type PageCard,
  PagesTab,
  PdfPicker,
  RedactTab,
  type SearchableReviewState,
  SearchableTab,
  ShrinkTab,
  type Source,
  SplitTab,
} from './PdfToolsTabs'
import { isPdfFile, type PdfTab } from './pdfTypes'

export { isPdfFile, type PdfTab }

const TABS: Array<{ id: PdfTab; label: string }> = [
  { id: 'pages', label: 'Pages' },
  { id: 'split', label: 'Split' },
  { id: 'shrink', label: 'Shrink' },
  { id: 'searchable', label: 'Make searchable' },
  { id: 'redact', label: 'Redact' },
  { id: 'security', label: 'Security & info' },
]

const fetchBytes = (f: DriveFile) => filesApi.pdf(f.space, f.id)

function isLockedError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (('locked' in err && (err as { locked?: boolean }).locked === true) ||
      (err instanceof Error && err.name === 'PdfPasswordRequiredError'))
  )
}

type LoadAttempt = { status: 'ok'; source: Source; autoUnlocked: boolean } | { status: 'locked' }

async function loadSource(name: string, bytes: Uint8Array): Promise<Source> {
  const [{ openView }, { pageCount }] = await Promise.all([
    import('../../lib/pdf/render'),
    import('../../lib/pdf/tools'),
  ])
  // pdf-lib first: it says plainly when a file is locked or broken.
  await pageCount(bytes)
  return { name, bytes, view: await openView(bytes) }
}

/**
 * Loads a PDF source, falling back to our craft-pdf COS parser whenever pdf-lib
 * rejects the file. pdf-lib throws a generic parse error on AES-256 (V=5 R=6)
 * encrypted PDFs instead of EncryptedPDFError, and owner-only encrypted PDFs
 * open seamlessly with an empty user password.
 */
async function tryLoadSource(name: string, raw: Uint8Array): Promise<LoadAttempt> {
  try {
    return { status: 'ok', source: await loadSource(name, raw), autoUnlocked: false }
  } catch (err) {
    try {
      const { inspectPdf, unlockPdf } = await import('../../lib/pdf/pdfToolsWasm')
      const info = await inspectPdf(raw)
      if (info.encrypted) {
        // Owner-only password (empty user password): unlock automatically so all tools work.
        const unlocked = await unlockPdf(raw, '')
        return { status: 'ok', source: await loadSource(name, unlocked), autoUnlocked: true }
      }
    } catch (inspectErr) {
      if (isLockedError(inspectErr) || isLockedError(err)) return { status: 'locked' }
    }
    throw err
  }
}

// Reserve the input order before unlocking. The password stays in this dialog only,
// separate from the source objects passed to the page previews and PDF tools.
// null means plain. An empty password denotes a permissions-restricted PDF.
interface SourceSlot {
  order: number
  source: Source
  password: string | null
}
interface LockedEntry {
  order: number
  name: string
  bytes: Uint8Array
  initial: boolean
  error: string | null
}

export function PdfTools({
  file,
  initialTab = 'pages',
  withFiles = [],
  onClose,
  onOpen,
}: {
  file: DriveFile
  initialTab?: PdfTab | undefined
  /** More PDFs to start Pages with (several dropped on the Mac app's icon, R10). */
  withFiles?: DriveFile[] | undefined
  onClose: () => void
  /** Opens a saved result. */
  onOpen: (f: DriveFile) => void
}) {
  const [tab, setTab] = useState<PdfTab>(initialTab)
  const [slots, setSlots] = useState<SourceSlot[]>([])
  const [edited, setEdited] = useState<Uint8Array | null>(null)
  // Carry successful details edits into later actions, including Save locked copy.
  // The preview is unchanged and the original file in Files remains untouched.
  const sources = slots.map(({ source }, i) =>
    i === 0 && edited ? { ...source, bytes: edited } : source,
  )
  const original = sources[0]
  const [outputPrompt, setOutputPrompt] = useState<{
    resolve: (choice: PdfOutputChoice | null) => void
  } | null>(null)
  const [pages, setPages] = useState<PageCard[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const wasLocked = slots[0]?.password != null
  const pageSources = new Set(pages.map((page) => page.source))
  // Pages also carries over the original title, even when all its pages are removed.
  const protectedInputs = slots.filter(
    ({ password }, i) => password !== null && (i === 0 || (tab === 'pages' && pageSources.has(i))),
  )
  const firstProtected = protectedInputs[0]
  const needsChoice =
    firstProtected?.password === '' ||
    protectedInputs.some(({ password }) => password !== firstProtected?.password)
  const destination = [file.space === 'team' ? 'Team files' : 'Personal files', file.folder]
    .filter(Boolean)
    .join(' / ')
  const [lockedQueue, setLockedQueue] = useState<LockedEntry[]>([])
  const [ocrReview, setOcrReview] = useState<SearchableReviewState | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ files: DriveFile[]; note?: string | undefined } | null>(null)
  const [picking, setPicking] = useState(false)
  const nextKey = useRef(1)
  const computer = useRef<HTMLInputElement>(null)
  const nextOrder = useRef(0)
  const slotsRef = useRef<SourceSlot[]>([])
  const lockedPrompt = lockedQueue[0] ?? null

  const cardsFor = (source: number, count: number): PageCard[] =>
    Array.from({ length: count }, (_, index) => ({
      key: `p${nextKey.current++}`,
      source,
      index,
      rotate: 0,
    }))

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once per file opened
  useEffect(() => {
    let live = true
    let handed = false
    const loaded: SourceSlot[] = []
    const queued: LockedEntry[] = []
    void (async () => {
      try {
        const all = [file, ...withFiles.filter((f) => f.id !== file.id && isPdfFile(f))]
        for (const [idx, f] of all.entries()) {
          const raw = await fetchBytes(f)
          const attempt = await tryLoadSource(f.name, raw)
          const order = nextOrder.current++
          if (attempt.status === 'locked') {
            queued.push({ order, name: f.name, bytes: raw, initial: idx === 0, error: null })
          } else {
            loaded.push({
              order,
              source: attempt.source,
              password: attempt.autoUnlocked ? '' : null,
            })
          }
        }
        if (!live) return
        handed = true
        slotsRef.current = loaded
        setSlots(loaded)
        setPages(loaded.flatMap((s, i) => cardsFor(i, s.source.view.numPages)))
        if (queued.length > 0) setLockedQueue(queued)
      } catch (err) {
        if (live) setLoadError(message(err))
      }
    })()
    return () => {
      live = false
      if (!handed) for (const s of loaded) void s.source.view.destroy()
    }
  }, [file.space, file.id])

  useEffect(
    () => () => {
      for (const s of slotsRef.current) void s.source.view.destroy()
    },
    [],
  )

  const insertSource = (slot: SourceSlot) => {
    const next = [...slotsRef.current]
    const index = next.filter((s) => s.order < slot.order).length
    next.splice(index, 0, slot)
    slotsRef.current = next
    setSlots(next)
    const cards = cardsFor(index, slot.source.view.numPages)
    setPages((prev) => {
      // Newly picked pages follow any edits to earlier batches. No editing is
      // possible within this batch until its password prompts are resolved.
      const before = prev.findIndex((p) => p.source >= index)
      if (before < 0) return [...prev, ...cards]
      return [
        ...prev.slice(0, before),
        ...cards,
        ...prev.slice(before).map((p) => ({ ...p, source: p.source + 1 })),
      ]
    })
  }

  const addSource = async (name: string, bytes: Uint8Array) => {
    const order = nextOrder.current++
    const attempt = await tryLoadSource(name, bytes)
    if (attempt.status === 'locked') {
      setLockedQueue((prev) => [...prev, { order, name, bytes, initial: false, error: null }])
      return
    }
    insertSource({ order, source: attempt.source, password: attempt.autoUnlocked ? '' : null })
  }

  const handleUnlock = async (password: string) => {
    if (!lockedPrompt) return
    setBusy('Unlocking…')
    setError(null)
    try {
      const { unlockPdf } = await import('../../lib/pdf/pdfToolsWasm')
      const unlocked = await unlockPdf(lockedPrompt.bytes, password)
      const s = await loadSource(lockedPrompt.name, unlocked)
      insertSource({ order: lockedPrompt.order, source: s, password })
      setLockedQueue((prev) => prev.slice(1))
    } catch (err) {
      const errName = err instanceof Error ? err.name : ''
      const msg =
        errName === 'PdfWrongPasswordError' ? 'The password is incorrect. Try again.' : message(err)
      setLockedQueue((prev) =>
        prev.length ? [{ ...(prev[0] as LockedEntry), error: msg }, ...prev.slice(1)] : prev,
      )
    } finally {
      setBusy(null)
    }
  }

  // All paths to upload go through this boundary. A failed encryption must
  // stop the save, never fall back to uploading the decrypted bytes.
  const save = async (
    results: Array<{ name: string; bytes: Uint8Array }>,
    note?: string,
    choice?: PdfOutputChoice,
  ) => {
    if (!choice && needsChoice) {
      // There is no single open password to inherit. Ask before uploading anything.
      const decision = await new Promise<PdfOutputChoice | null>((resolve) =>
        setOutputPrompt({ resolve }),
      )
      if (!decision) return false
      choice = decision
    }
    const password = choice === 'unlocked' ? null : (choice?.password ?? firstProtected?.password)
    const stored: DriveFile[] = []
    for (const r of results) {
      const bytes =
        password != null
          ? await (await import('../../lib/pdf/pdfToolsWasm')).protectPdf(r.bytes, {
              userPassword: password,
            })
          : r.bytes
      const blob = Object.assign(new Blob([bytes as BlobPart], { type: 'application/pdf' }), {
        name: r.name,
      })
      stored.push(await uploadFile(blob, { space: file.space, folder: file.folder }))
    }
    filesBus.emit({ type: 'changed' })
    const detail = password ? 'Protected with a password.' : ''
    setSaved({ files: stored, note: [note, detail].filter(Boolean).join(' ') })
    return true
  }

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    setSaved(null)
    try {
      await work()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(null)
    }
  }

  const saveUnlockedCopy = () => {
    if (!original) return
    void run('Saving unlocked copy…', async () => {
      await save(
        [{ name: resultName(file.name, 'unlocked'), bytes: original.bytes }],
        undefined,
        'unlocked',
      )
    })
  }

  return (
    <Dialog
      title={`PDF tools: ${file.name}`}
      onClose={busy ? () => {} : onClose}
      closable={!busy}
      wide
      testId="pdf-tools"
    >
      <div className="flex flex-col gap-4">
        <div
          role="tablist"
          aria-label="PDF tools"
          className="flex flex-wrap gap-1 border-b border-ash pb-2"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              data-testid={`pdf-tab-${t.id}`}
              disabled={!!busy || !!lockedPrompt}
              onClick={() => {
                setTab(t.id)
                setError(null)
                setSaved(null)
              }}
              className={`rounded-md px-3 py-1.5 text-sm ${
                tab === t.id ? 'bg-ember-wash font-medium text-ink' : 'text-ink-soft hover:text-ink'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {firstProtected && original && !lockedPrompt && tab !== 'security' ? (
          <div
            data-testid="pdf-unlocked-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ash bg-paper-sunk/60 px-3 py-2 text-xs text-ink-soft"
          >
            <span className="min-w-0 flex-1 break-words">
              {needsChoice
                ? 'You’ll choose protection when saving.'
                : `Saved copies keep the password for ${firstProtected.source.name}.`}
              {wasLocked
                ? ` Anyone with access to ${destination} can read an unlocked copy of ${file.name}.`
                : null}
            </span>
            {wasLocked ? (
              <button
                type="button"
                className={`${secondaryButton} h-10 text-xs sm:h-8`}
                disabled={!!busy}
                onClick={saveUnlockedCopy}
                data-testid="pdf-save-unlocked"
              >
                Save unlocked copy
              </button>
            ) : null}
          </div>
        ) : null}

        {lockedPrompt ? (
          <PdfUnlockPanel
            key={lockedPrompt.order}
            fileName={lockedPrompt.name}
            error={lockedPrompt.error}
            busy={!!busy}
            onUnlock={(pw) => void handleUnlock(pw)}
            onCancel={
              lockedPrompt.initial ? undefined : () => setLockedQueue((prev) => prev.slice(1))
            }
          />
        ) : loadError ? (
          <p
            role="alert"
            className="rounded-lg bg-ember-wash px-3 py-2 text-sm text-ink"
            data-testid="pdf-tools-error"
          >
            {loadError}
          </p>
        ) : !original ? (
          <p className="text-sm text-ink-faint">Opening the PDF…</p>
        ) : tab === 'pages' ? (
          <PagesTab
            sources={sources}
            pages={pages}
            setPages={setPages}
            busy={!!busy}
            onAddFromFiles={() => setPicking(true)}
            onAddFromComputer={() => computer.current?.click()}
            onSave={() =>
              run('Saving…', async () => {
                const { assemble } = await import('../../lib/pdf/tools')
                const bytes = await assemble(
                  sources.map((s) => s.bytes),
                  pages.map(({ source, index, rotate }) => ({ source, index, rotate })),
                  sources.map((s) => s.name),
                )
                await save(
                  [
                    {
                      name: resultName(file.name, pageSources.size > 1 ? 'combined' : 'edited'),
                      bytes,
                    },
                  ],
                  pageSources.size > 1 ? 'Added bookmarks for each combined PDF.' : undefined,
                )
              })
            }
          />
        ) : tab === 'split' ? (
          <SplitTab
            pageCount={original.view.numPages}
            busy={!!busy}
            onSplit={(groups) =>
              run('Splitting…', async () => {
                const { assemble } = await import('../../lib/pdf/tools')
                const results = []
                for (const g of groups) {
                  results.push({
                    name: resultName(file.name, rangeLabel(g)),
                    bytes: await assemble(
                      [original.bytes],
                      g.map((index) => ({ source: 0, index })),
                    ),
                  })
                }
                await save(results)
              })
            }
          />
        ) : tab === 'shrink' ? (
          <ShrinkTab
            size={original.bytes.length}
            busy={!!busy}
            onShrink={(level) =>
              run('Shrinking…', async () => {
                const { shrinkPdf } = await import('../../lib/pdf/run')
                const result = await shrinkPdf(original.bytes, level)
                if (!result.smaller) {
                  setSaved({
                    files: [],
                    note: 'This PDF is already about as small as it gets, so nothing was saved.',
                  })
                  return
                }
                await save(
                  [{ name: resultName(file.name, 'smaller'), bytes: result.bytes }],
                  `${formatBytes(original.bytes.length)} → ${formatBytes(result.bytes.length)}`,
                )
              })
            }
          />
        ) : tab === 'searchable' ? (
          <SearchableTab
            busy={busy}
            review={ocrReview}
            onChangeReview={setOcrReview}
            onRun={() =>
              run('Reading the pages…', async () => {
                const { makeSearchable } = await import('../../lib/pdf/run')
                const result = await makeSearchable(original.bytes, (done, total) =>
                  setBusy(
                    total
                      ? `Reading page ${Math.min(done + 1, total)} of ${total}…`
                      : 'Checking the pages…',
                  ),
                )
                if (result.read === 0) {
                  setSaved({
                    files: [],
                    note: 'Every page already has text you can search, so nothing was saved.',
                  })
                  return
                }
                await save(
                  [{ name: resultName(file.name, 'searchable'), bytes: result.bytes }],
                  result.skipped
                    ? `Read ${result.read} page${result.read === 1 ? '' : 's'}; ${result.skipped} already had text.`
                    : undefined,
                )
              })
            }
            onRunReview={() =>
              run('Reading the pages…', async () => {
                const { readSearchablePages } = await import('../../lib/pdf/run')
                const scan = await readSearchablePages(original.bytes, (done, total) =>
                  setBusy(
                    total
                      ? `Reading page ${Math.min(done + 1, total)} of ${total}…`
                      : 'Checking the pages…',
                  ),
                )
                if (scan.pages.length === 0) {
                  setSaved({
                    files: [],
                    note: 'Every page already has text you can search, so nothing was saved.',
                  })
                  return
                }
                setOcrReview({ pages: scan.pages, skipped: scan.skipped })
              })
            }
            onSaveReviewed={(reviewedPages) =>
              run('Adding searchable text…', async () => {
                const { applySearchablePages } = await import('../../lib/pdf/run')
                const bytes = await applySearchablePages(original.bytes, reviewedPages)
                const skipped = ocrReview?.skipped ?? 0
                const savedReview = await save(
                  [{ name: resultName(file.name, 'searchable'), bytes }],
                  skipped
                    ? `Read ${reviewedPages.length} page${reviewedPages.length === 1 ? '' : 's'}; ${skipped} already had text.`
                    : undefined,
                )
                if (savedReview) setOcrReview(null)
              })
            }
            onDiscardReview={() => setOcrReview(null)}
          />
        ) : tab === 'security' ? (
          <SecurityTab
            bytes={original.bytes}
            wasLocked={wasLocked}
            destination={destination}
            hasPassword={Boolean(slots[0]?.password)}
            busy={!!busy}
            onSaveUnlocked={saveUnlockedCopy}
            onSaveMetadata={(metadata) =>
              run('Saving details…', async () => {
                const { updatePdfMetadata } = await import('../../lib/pdf/pdfToolsWasm')
                const bytes = await updatePdfMetadata(original.bytes, { metadata })
                if (await save([{ name: resultName(file.name, 'updated'), bytes }]))
                  setEdited(bytes)
              })
            }
            onStripMetadata={() =>
              run('Stripping metadata…', async () => {
                const { updatePdfMetadata } = await import('../../lib/pdf/pdfToolsWasm')
                const bytes = await updatePdfMetadata(original.bytes, { stripAll: true })
                if (
                  await save(
                    [{ name: resultName(file.name, 'clean'), bytes }],
                    'Removed document properties and hidden XMP metadata.',
                  )
                )
                  setEdited(bytes)
              })
            }
            onProtect={(password) =>
              run('Encrypting PDF…', async () => {
                await save(
                  [{ name: resultName(file.name, 'protected'), bytes: original.bytes }],
                  undefined,
                  { password },
                )
              })
            }
          />
        ) : (
          <RedactTab
            view={original.view}
            busy={busy}
            onRedact={(boxes) =>
              run('Redacting…', async () => {
                const { redact } = await import('../../lib/pdf/run')
                const bytes = await redact(original.bytes, boxes, (done, total) =>
                  setBusy(`Redacting page ${Math.min(done + 1, total)} of ${total}…`),
                )
                await save([{ name: resultName(file.name, 'redacted'), bytes }])
              })
            }
          />
        )}

        {busy && tab !== 'searchable' && tab !== 'redact' ? (
          <p className="text-sm text-ink-soft" role="status">
            {busy}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-lg bg-ember-wash px-3 py-2 text-sm text-ink"
            data-testid="pdf-tools-error"
          >
            {error}
          </p>
        ) : null}
        {saved ? (
          <div
            role="status"
            data-testid="pdf-tools-saved"
            className="flex flex-col gap-2 rounded-lg border border-ash bg-paper-sunk px-3 py-2 text-sm text-ink"
          >
            {saved.files.length ? (
              <p>
                Saved{' '}
                {saved.files.length === 1
                  ? `“${saved.files[0]?.name}”`
                  : `${saved.files.length} PDFs`}{' '}
                beside the original.{saved.note ? ` ${saved.note}` : ''}
              </p>
            ) : (
              <p>{saved.note}</p>
            )}
            {saved.files.length ? (
              <ul className="flex flex-wrap gap-2">
                {saved.files.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className={`${secondaryButton} h-8`}
                      data-testid="pdf-tools-open"
                      onClick={() => onOpen(f)}
                    >
                      Open {saved.files.length > 1 ? f.name : ''}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
      <input
        ref={computer}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        data-testid="pdf-tools-input"
        onChange={(e) => {
          const list = [...(e.target.files ?? [])]
          e.target.value = ''
          void run('Adding…', async () => {
            for (const f of list) await addSource(f.name, new Uint8Array(await f.arrayBuffer()))
          })
        }}
      />
      {outputPrompt ? (
        <PdfOutputDialog
          destination={destination}
          onChoose={(choice) => {
            setOutputPrompt(null)
            outputPrompt.resolve(choice)
          }}
        />
      ) : null}
      {picking ? (
        <PdfPicker
          space={file.space}
          folder={file.folder}
          onClose={() => setPicking(false)}
          onPick={(f) => {
            setPicking(false)
            void run('Adding…', async () => addSource(f.name, await fetchBytes(f)))
          }}
        />
      ) : null}
    </Dialog>
  )
}
