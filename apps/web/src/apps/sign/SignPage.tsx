import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { type DriveFile, filesApi } from '../../api/files'
import { googleDriveApi } from '../../api/googleDrive'
import { type EnvelopeStatus, type EnvelopeSummary, signApi } from '../../api/sign'
import { product } from '../../brand/product'
import { Dialog } from '../../components/Dialog'
import { EmptyState } from '../../components/EmptyState'
import { GoogleDriveBrowser } from '../../components/GoogleDriveBrowser'
import { Icon } from '../../components/Icon'
import { ListBar, ListColumn, ListPanel, matchesName } from '../../components/ListBar'
import { ListCard, listLinkRowClass } from '../../components/ListCard'
import { LoadError } from '../../components/LoadError'
import { MainButton, PageHeader } from '../../components/PageHeader'
import { useLoad } from '../../hooks/useLoad'
import { useSession } from '../../state/session'
import { startUploads } from '../files/uploads'
import { primaryButton, secondaryButton } from '../meetings/components/common'
import { SavedSignatureCard } from './SavedSignatureCard'

export const STATUS_LABEL: Record<EnvelopeStatus, string> = {
  draft: 'Draft',
  sent: 'Waiting for signatures',
  completed: 'Signed',
  declined: 'Declined',
  voided: 'Cancelled',
}

export const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : ''

type Tab = 'all' | 'open' | 'signed'
type CreateMode = 'upload' | 'google-drive' | 'files'

/** `/sign`: every envelope the member can open, newest first (docs/PLAN-sign.md R9). */
export default function SignPage() {
  const navigate = useNavigate()
  const { spaces } = useSession()
  const list = useLoad(() => signApi.list().then((r) => r.envelopes))
  const envelopes: EnvelopeSummary[] | null = list.data
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [creating, setCreating] = useState(false)

  const personalSpace = useMemo(
    () => spaces.find((s) => s.kind === 'personal')?.name ?? null,
    [spaces],
  )
  const teamSpace = useMemo(() => spaces.find((s) => s.kind === 'team')?.name ?? 'team', [spaces])

  const shown = envelopes?.filter(
    (e) =>
      (matchesName(e.title, q) || matchesName(e.sourceName, q)) &&
      (tab === 'all' ||
        (tab === 'signed'
          ? e.status === 'completed'
          : e.status === 'draft' || e.status === 'sent')),
  )

  useEffect(() => {
    document.title = `Sign · ${product()}`
  }, [])

  return (
    <>
      <PageHeader title="Sign" menu={false}>
        <MainButton icon="plus" onClick={() => setCreating(true)} testId="sign-new-envelope">
          New envelope
        </MainButton>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ListColumn width="reading">
          <SavedSignatureCard />
          <ListBar
            tabs={[
              { id: 'all', label: 'All' },
              { id: 'open', label: 'To sign' },
              { id: 'signed', label: 'Signed' },
            ]}
            tab={tab}
            onTab={(t) => setTab(t as Tab)}
            tabsLabel="Which documents"
            search={{ value: q, onChange: setQ, label: 'Search documents', testId: 'sign-search' }}
          />
          <ListPanel tab={tab}>
            {list.failed ? (
              <LoadError things="documents" onRetry={list.reload} className="mb-4" />
            ) : null}
            {!list.failed && envelopes && envelopes.length === 0 ? (
              <EmptyState icon="sign" title="Nothing sent for signature yet" testId="sign-empty">
                Choose New envelope to upload a PDF, import one from Google Drive, or pick one from
                Files. The sealed copy and its audit certificate are saved in Files next to the
                original.
              </EmptyState>
            ) : null}
            {!list.failed && envelopes && envelopes.length > 0 && shown?.length === 0 ? (
              <EmptyState icon="sign" title="None match that" testId="sign-no-match">
                Search looks at document and PDF names.
              </EmptyState>
            ) : null}
            <ListCard data-testid="sign-list">
              {(shown ?? []).map((e) => (
                <li key={`${e.space}/${e.id}`}>
                  <Link
                    to={`/sign/${encodeURIComponent(e.space)}/${e.id}`}
                    className={listLinkRowClass}
                  >
                    <Icon name="sign" className="size-4 shrink-0 text-ink-faint" />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">{e.title}</span>
                    <span className="flex items-center gap-2 text-xs text-ink-faint">
                      <span
                        className="rounded-full bg-paper-sunk px-2 py-0.5"
                        data-testid="sign-status"
                      >
                        {STATUS_LABEL[e.status]}
                      </span>
                      <span className="hidden sm:inline">
                        {when(e.completed ?? e.updated ?? e.created)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ListCard>
          </ListPanel>
        </ListColumn>
      </div>

      {creating ? (
        <NewEnvelopeDialog
          personalSpace={personalSpace}
          teamSpace={teamSpace}
          onClose={() => setCreating(false)}
          onCreated={(env) => {
            setCreating(false)
            navigate(`/sign/${encodeURIComponent(env.space)}/${env.id}`)
          }}
        />
      ) : null}
    </>
  )
}

function NewEnvelopeDialog({
  personalSpace,
  teamSpace,
  onClose,
  onCreated,
}: {
  personalSpace: string | null
  teamSpace: string
  onClose: () => void
  onCreated: (env: { space: string; id: string }) => void
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<CreateMode>('upload')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pdfs, setPdfs] = useState<DriveFile[] | null>(null)
  const [loadingPdfs, setLoadingPdfs] = useState(false)
  const targetSpace = personalSpace ?? teamSpace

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
      const uploaded = await startUploads([file], { space: targetSpace, folder: 'Sign' })
      const stored = uploaded[0]
      if (!stored) throw new Error('The upload didn’t finish.')
      const env = await signApi.create(stored.space, stored.id)
      onCreated(env)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create an envelope from that PDF.')
      setBusy(false)
    }
  }

  const pickFile = async (f: DriveFile) => {
    setBusy(true)
    setError(null)
    try {
      const env = await signApi.create(f.space, f.id)
      onCreated(env)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create an envelope from that PDF.')
      setBusy(false)
    }
  }

  return (
    <Dialog onClose={onClose} title="New envelope" testId="sign-new-dialog">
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
            data-testid="sign-tab-google-drive"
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

        {mode === 'upload' ? (
          <form onSubmit={(e) => void submitUpload(e)} className="space-y-4">
            <div className="rounded-xl border border-dashed border-ash-strong bg-paper p-6 text-center">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                data-testid="sign-upload-input"
                className="sr-only"
              />
              <Icon name="upload" className="mx-auto mb-2 size-6 text-ink-faint" />
              {file ? (
                <p className="text-sm font-medium text-ink">{file.name}</p>
              ) : (
                <p className="text-sm text-ink-soft">Choose a PDF to send for signature</p>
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
                data-testid="sign-upload-submit"
                className={`${primaryButton} h-9 disabled:opacity-50`}
              >
                {busy ? 'Creating…' : 'Create envelope'}
              </button>
            </div>
          </form>
        ) : mode === 'google-drive' ? (
          <GoogleDriveBrowser
            filter="pdf"
            defaultExportAs="pdf"
            actionLabel="Create envelope"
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
                  space: targetSpace,
                  folder: 'Sign',
                  exportAs: 'pdf',
                })
                const imported = res.files[0]
                if (!imported) throw new Error('Couldn’t import that file from Google Drive.')
                const env = await signApi.create(imported.space, imported.id)
                onCreated(env)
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
                No PDFs in Files yet. Upload a PDF or import one from Google Drive instead.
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
