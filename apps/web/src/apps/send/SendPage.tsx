import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { type DriveFile, filesApi } from '../../api/files'
import { googleDriveApi } from '../../api/googleDrive'
import { type DeckSummary, sendApi } from '../../api/send'
import { product } from '../../brand/product'
import { Dialog } from '../../components/Dialog'
import { EmptyState } from '../../components/EmptyState'
import { GoogleDriveBrowser } from '../../components/GoogleDriveBrowser'
import { Icon } from '../../components/Icon'
import { ListBar, ListColumn, ListPanel, matchesName } from '../../components/ListBar'
import { ListCard, listLinkRowClass } from '../../components/ListCard'
import { LoadError } from '../../components/LoadError'
import { PageHeader } from '../../components/PageHeader'
import { useLoad } from '../../hooks/useLoad'
import { useShortcut } from '../../keyboard/shortcuts'
import { useSession } from '../../state/session'
import { primaryButton, secondaryButton } from '../meetings/components/common'

type Tab = 'all' | 'personal' | 'team'
type CreateMode = 'upload' | 'google-drive' | 'files'

function shortDate(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/** `/send`: every tracked deck the member can open, newest first (docs/PLAN-send.md R1). */
export default function SendPage() {
  const navigate = useNavigate()
  const { spaces } = useSession()
  const list = useLoad(() => sendApi.list().then((r) => r.decks))
  const decks: DeckSummary[] | null = list.data
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [creating, setCreating] = useState(false)

  const personalSpace = useMemo(
    () => spaces.find((s) => s.kind === 'personal')?.name ?? null,
    [spaces],
  )
  const teamSpace = useMemo(() => spaces.find((s) => s.kind === 'team')?.name ?? 'team', [spaces])

  const shown = decks?.filter((d) => {
    const matchesSearch = matchesName(d.title, q) || matchesName(d.sourceName, q)
    if (!matchesSearch) return false
    if (tab === 'team') return d.space === teamSpace
    if (tab === 'personal') return d.space !== teamSpace
    return true
  })

  useEffect(() => {
    document.title = `Send · ${product()}`
  }, [])

  useShortcut('global.create', () => {
    setCreating(true)
    return true
  })

  return (
    <>
      <PageHeader title="Send" menu={false}>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className={`${primaryButton} h-9`}
          data-testid="send-new-deck"
        >
          <Icon name="plus" />
          New deck
        </button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ListColumn width="reading">
          <ListBar
            tabs={[
              { id: 'all', label: 'All' },
              { id: 'personal', label: 'Personal' },
              { id: 'team', label: 'Team' },
            ]}
            tab={tab}
            onTab={(t) => setTab(t as Tab)}
            tabsLabel="Which decks"
            search={{ value: q, onChange: setQ, label: 'Search decks', testId: 'send-search' }}
          />
          <ListPanel tab={tab}>
            {list.failed ? (
              <LoadError things="decks" onRetry={list.reload} className="mb-4" />
            ) : null}
            {!list.failed && decks && decks.length === 0 ? (
              <EmptyState icon="send" title="Nothing sent yet" testId="send-empty">
                Upload a PDF or pick one from Files to create tracked links with email gates,
                passcodes, and page-by-page viewing stats.
              </EmptyState>
            ) : null}
            {!list.failed && decks && decks.length > 0 && shown?.length === 0 ? (
              <EmptyState icon="send" title="None match that" testId="send-no-match">
                Search looks at deck titles and PDF names.
              </EmptyState>
            ) : null}
            <ListCard data-testid="send-list">
              {(shown ?? []).map((d) => (
                <li key={`${d.space}/${d.id}`}>
                  <Link
                    to={`/send/${encodeURIComponent(d.space)}/${d.id}`}
                    className={listLinkRowClass}
                    data-list-item
                  >
                    <Icon name="send" className="size-4 shrink-0 text-ink-faint" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-ink">{d.title}</span>
                        <span className="shrink-0 rounded-full bg-paper-sunk px-2 py-0.5 text-[11px] text-ink-soft">
                          {d.space === teamSpace ? 'Team' : 'Personal'}
                        </span>
                      </div>
                      <p className="truncate text-xs text-ink-faint">
                        {d.pageCount} {d.pageCount === 1 ? 'page' : 'pages'} · {d.activeLinkCount}{' '}
                        active {d.activeLinkCount === 1 ? 'link' : 'links'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-xs text-ink-soft">
                      <span className="rounded-full bg-paper-sunk px-2.5 py-0.5 font-medium tabular-nums text-ink">
                        {d.visits} {d.visits === 1 ? 'view' : 'views'}
                      </span>
                      <span className="hidden text-ink-faint sm:inline">
                        {d.lastViewedAt
                          ? `Viewed ${shortDate(d.lastViewedAt)}`
                          : shortDate(d.updated ?? d.created)}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ListCard>
          </ListPanel>
        </ListColumn>
      </div>

      {creating ? (
        <NewDeckDialog
          personalSpace={personalSpace}
          teamSpace={teamSpace}
          onClose={() => setCreating(false)}
          onCreated={(deck) => {
            setCreating(false)
            navigate(`/send/${encodeURIComponent(deck.space)}/${deck.id}`)
          }}
        />
      ) : null}
    </>
  )
}

function NewDeckDialog({
  personalSpace,
  teamSpace,
  onClose,
  onCreated,
}: {
  personalSpace: string | null
  teamSpace: string
  onClose: () => void
  onCreated: (deck: { space: string; id: string }) => void
}) {
  const titleId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<CreateMode>('upload')
  const [space, setSpace] = useState<string>(personalSpace ?? teamSpace)
  const [title, setTitle] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pdfs, setPdfs] = useState<DriveFile[] | null>(null)
  const [loadingPdfs, setLoadingPdfs] = useState(false)

  useEffect(() => {
    if (mode !== 'files' || pdfs !== null) return
    let live = true
    setLoadingPdfs(true)
    const spacesToRead = personalSpace ? [personalSpace, teamSpace] : [teamSpace]
    Promise.all([
      filesApi.recent().catch(() => [] as DriveFile[]),
      ...spacesToRead.map((s) =>
        filesApi
          .list(s, '')
          .then((r) => r.files)
          .catch(() => [] as DriveFile[]),
      ),
    ])
      .then((lists) => {
        if (!live) return
        const seen = new Set<string>()
        const all = lists
          .flat()
          .filter((f) => {
            const key = `${f.space}/${f.id}`
            if (seen.has(key)) return false
            seen.add(key)
            return f.mime === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
          })
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        setPdfs(all)
      })
      .finally(() => live && setLoadingPdfs(false))
    return () => {
      live = false
    }
  }, [mode, pdfs, personalSpace, teamSpace])

  const submitUpload = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file) {
      setError('Choose a PDF file first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const deck = await sendApi.upload({
        file,
        ...(title.trim() ? { title: title.trim() } : {}),
        space,
      })
      onCreated(deck)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t upload that PDF.')
      setBusy(false)
    }
  }

  const pickFile = async (f: DriveFile) => {
    setBusy(true)
    setError(null)
    try {
      const deck = await sendApi.createFromFile({
        fileSpace: f.space,
        fileId: f.id,
        ...(title.trim() ? { title: title.trim() } : {}),
        space,
      })
      onCreated(deck)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create a deck from that PDF.')
      setBusy(false)
    }
  }

  return (
    <Dialog onClose={onClose} title="New deck" testId="send-new-dialog">
      <div className="space-y-4">
        <div className="flex gap-1.5 rounded-lg bg-paper-sunk p-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode('upload')
              setError(null)
            }}
            className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 sm:px-3 ${
              mode === 'upload'
                ? 'bg-paper-raised text-ink shadow-xs'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            Upload PDF
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode('google-drive')
              setError(null)
            }}
            data-testid="send-tab-google-drive"
            className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 sm:px-3 ${
              mode === 'google-drive'
                ? 'bg-paper-raised text-ink shadow-xs'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            Google Drive
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode('files')
              setError(null)
            }}
            className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 sm:px-3 ${
              mode === 'files'
                ? 'bg-paper-raised text-ink shadow-xs'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            Pick from Files
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={titleId} className="mb-1 block text-xs font-medium text-ink-soft">
              Title (optional)
            </label>
            <input
              id={titleId}
              type="text"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Defaults to PDF name"
              data-testid="send-new-title"
              className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
            />
          </div>
          {personalSpace ? (
            <div>
              <span className="mb-1 block text-xs font-medium text-ink-soft">Space</span>
              <div className="flex gap-1.5">
                {[
                  { id: personalSpace, label: 'Personal' },
                  { id: teamSpace, label: 'Team' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSpace(opt.id)}
                    className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      space === opt.id
                        ? 'border-ember bg-ember-wash text-ember-strong'
                        : 'border-ash bg-paper text-ink-soft hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {mode === 'upload' ? (
          <form onSubmit={(e) => void submitUpload(e)} className="space-y-4">
            <div className="rounded-xl border border-dashed border-ash-strong bg-paper p-6 text-center">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                data-testid="send-upload-input"
                className="sr-only"
              />
              <Icon name="upload" className="mx-auto mb-2 size-6 text-ink-faint" />
              {file ? (
                <p className="text-sm font-medium text-ink">{file.name}</p>
              ) : (
                <p className="text-sm text-ink-soft">Choose a PDF up to 50 MB</p>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`${secondaryButton} mt-3 h-8 text-xs`}
              >
                {file ? 'Choose a different PDF' : 'Choose PDF'}
              </button>
            </div>
            {error ? (
              <p
                role="alert"
                className="rounded-lg bg-ember-wash px-3 py-2 text-xs text-ember-strong"
              >
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className={`${secondaryButton} h-9`}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !file}
                data-testid="send-upload-submit"
                className={`${primaryButton} h-9 disabled:opacity-50`}
              >
                {busy ? 'Creating…' : 'Create deck'}
              </button>
            </div>
          </form>
        ) : mode === 'google-drive' ? (
          <GoogleDriveBrowser
            filter="pdf"
            defaultExportAs="pdf"
            actionLabel="Create deck"
            busy={busy}
            onCancel={onClose}
            onSelect={async (items) => {
              const first = items[0]
              if (!first) return
              setBusy(true)
              setError(null)
              try {
                const res = await googleDriveApi.importToFiles({
                  fileIds: [first.id],
                  space,
                  folder: 'Sent',
                  exportAs: 'pdf',
                })
                const imported = res.files[0]
                if (!imported) throw new Error('Couldn’t import that file from Google Drive.')
                const deck = await sendApi.createFromFile({
                  fileSpace: imported.space,
                  fileId: imported.id,
                  ...(title.trim() ? { title: title.trim() } : {}),
                  space,
                })
                onCreated(deck)
              } catch (err) {
                setBusy(false)
                throw err
              }
            }}
          />
        ) : (
          <div className="space-y-3">
            {loadingPdfs ? (
              <p className="py-6 text-center text-sm text-ink-faint">Loading PDFs from Files…</p>
            ) : pdfs && pdfs.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-soft">
                No PDFs in the top level of Files yet. Upload a PDF here instead.
              </p>
            ) : (
              <ul className="max-h-64 divide-y divide-ash overflow-y-auto rounded-lg border border-ash bg-paper">
                {(pdfs ?? []).map((f) => (
                  <li key={`${f.space}/${f.id}`}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void pickFile(f)}
                      className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm hover:bg-paper-sunk disabled:opacity-50"
                    >
                      <Icon name="file" className="size-4 shrink-0 text-ink-faint" />
                      <span className="min-w-0 flex-1 truncate text-ink">{f.name}</span>
                      <span className="shrink-0 text-xs text-ink-faint">
                        {f.space === teamSpace ? 'Team' : 'Personal'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {error ? (
              <p
                role="alert"
                className="rounded-lg bg-ember-wash px-3 py-2 text-xs text-ember-strong"
              >
                {error}
              </p>
            ) : null}
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className={`${secondaryButton} h-9`}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
