import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import {
  absoluteSendUrl,
  type DeckDetail,
  type DeckLinkView,
  formatDuration,
  type LinkCreateInput,
  type LinkUpdateInput,
  sendApi,
  type VisitSummary,
} from '../../api/send'
import { product } from '../../brand/product'
import { Dialog } from '../../components/Dialog'
import { Icon } from '../../components/Icon'
import { LoadError } from '../../components/LoadError'
import { Menu, type MenuAnchor, MenuItem } from '../../components/Menu'
import { PageHeader } from '../../components/PageHeader'
import { useSession } from '../../state/session'
import { primaryButton, secondaryButton } from '../meetings/components/common'
import { LinkDialog } from './LinkDialog'
import { PageTimeChart } from './PageTimeChart'

function formatDateTime(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'Never'
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/** `/send/:space/:id`: deck links, access controls, and slide-by-slide viewing analytics. */
export default function DeckPage() {
  const { space = '', id = '' } = useParams()
  const navigate = useNavigate()
  const { notify, spaces } = useSession()
  const [deck, setDeck] = useState<DeckDetail | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const reload = useCallback(() => setReloadTick((n) => n + 1), [])
  const [selectedVisitId, setSelectedVisitId] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setLoadFailed(false)
    void reloadTick
    sendApi.get(space, id).then(
      (d) => {
        if (live) setDeck(d)
      },
      () => {
        if (live) setLoadFailed(true)
      },
    )
    return () => {
      live = false
    }
  }, [space, id, reloadTick])

  const [linkDialog, setLinkDialog] = useState<{ open: boolean; link: DeckLinkView | null }>({
    open: false,
    link: null,
  })
  const [linkSaving, setLinkSaving] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)

  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [renameText, setRenameText] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    document.title = deck ? `${deck.title} · Send · ${product()}` : `Send · ${product()}`
  }, [deck])

  const teamSpace = useMemo(() => spaces.find((s) => s.kind === 'team')?.name ?? 'team', [spaces])
  const personalSpace = useMemo(
    () => spaces.find((s) => s.kind === 'personal')?.name ?? null,
    [spaces],
  )
  const isTeam = deck?.space === teamSpace

  const selectedVisit: VisitSummary | null = useMemo(() => {
    if (!deck || !selectedVisitId) return null
    return deck.analytics.visits.find((v) => v.id === selectedVisitId) ?? null
  }, [deck, selectedVisitId])

  const copyLink = useCallback(
    async (link: DeckLinkView) => {
      const url = absoluteSendUrl(link.url)
      try {
        await navigator.clipboard.writeText(url)
        notify(`Copied link for “${link.name}”.`)
      } catch {
        notify(`Link: ${url}`)
      }
    },
    [notify],
  )

  const handleLinkSubmit = async (values: LinkCreateInput & LinkUpdateInput) => {
    if (!deck) return
    setLinkSaving(true)
    setLinkError(null)
    try {
      if (linkDialog.link) {
        const updated = await sendApi.updateLink(deck.space, deck.id, linkDialog.link.id, values)
        setDeck(updated)
        setLinkDialog({ open: false, link: null })
        notify(`Updated “${values.name ?? linkDialog.link.name}”.`)
      } else {
        const res = await sendApi.createLink(deck.space, deck.id, values)
        setDeck(res.deck)
        setLinkDialog({ open: false, link: null })
        await copyLink(res.link)
      }
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Couldn’t save link.')
    } finally {
      setLinkSaving(false)
    }
  }

  const toggleLinkActive = async (link: DeckLinkView) => {
    if (!deck) return
    try {
      const updated = await sendApi.updateLink(deck.space, deck.id, link.id, {
        active: !link.active,
      })
      setDeck(updated)
      notify(link.active ? `Turned off “${link.name}”.` : `Turned on “${link.name}”.`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Couldn’t update link.')
    }
  }

  const removeLink = async (link: DeckLinkView) => {
    if (!deck) return
    try {
      const updated = await sendApi.deleteLink(deck.space, deck.id, link.id)
      setDeck(updated)
      notify(`Deleted “${link.name}”.`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Couldn’t delete link.')
    }
  }

  const submitRename = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!deck || !renameText.trim()) return
    setRenameBusy(true)
    try {
      const updated = await sendApi.rename(deck.space, deck.id, renameText.trim())
      setDeck(updated)
      setRenaming(false)
      notify('Renamed deck.')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Couldn’t rename deck.')
    } finally {
      setRenameBusy(false)
    }
  }

  const moveDeck = async (toSpace: string) => {
    if (!deck) return
    try {
      const moved = await sendApi.move(deck.space, deck.id, toSpace)
      notify(toSpace === teamSpace ? 'Moved deck to Team.' : 'Moved deck to Personal.')
      navigate(`/send/${encodeURIComponent(moved.space)}/${moved.id}`, { replace: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Couldn’t move deck.')
    }
  }

  const deleteDeck = async () => {
    if (!deck) return
    setDeleting(true)
    try {
      await sendApi.remove(deck.space, deck.id)
      notify(`Deleted “${deck.title}”.`)
      navigate('/send', { replace: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Couldn’t delete deck.')
      setDeleting(false)
    }
  }

  return (
    <>
      <PageHeader title={deck?.title ?? 'Send'} back={{ to: '/send', label: 'Send' }} menu={false}>
        {deck ? (
          <>
            <button
              type="button"
              onClick={() => {
                setLinkError(null)
                setLinkDialog({ open: true, link: null })
              }}
              className={`${primaryButton} h-9`}
              data-testid="send-new-link"
            >
              <Icon name="plus" />
              New link
            </button>
            <button
              type="button"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setMenuAnchor({ x: r.right, y: r.bottom + 4 })
              }}
              aria-label="Deck actions"
              data-testid="send-deck-more"
              className={`${secondaryButton} h-9 px-2.5`}
            >
              <Icon name="more" />
            </button>
          </>
        ) : null}
      </PageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 md:px-6">
          {loadFailed ? (
            <LoadError things="this deck" onRetry={reload} />
          ) : !deck ? (
            <p className="text-sm text-ink-faint">Loading…</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
                <span className="rounded-full bg-paper-sunk px-2.5 py-0.5 font-medium text-ink">
                  {isTeam ? 'Team' : 'Personal'}
                </span>
                <span>{deck.sourceName}</span>
                <span>·</span>
                <span>
                  {deck.pageCount} {deck.pageCount === 1 ? 'page' : 'pages'}
                </span>
                <span>·</span>
                <span>Version {deck.version}</span>
                <button
                  type="button"
                  onClick={reload}
                  className="ml-auto inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink"
                  data-testid="send-refresh"
                >
                  <Icon name="restart" className="size-3.5" />
                  Refresh stats
                </button>
              </div>

              {/* Summary metrics */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="send-metrics">
                <MetricCard label="Total views" value={String(deck.analytics.totalVisits)} />
                <MetricCard label="Unique viewers" value={String(deck.analytics.uniqueViewers)} />
                <MetricCard
                  label="Avg. time"
                  value={formatDuration(deck.analytics.avgDurationMs)}
                />
                <MetricCard
                  label="Avg. completion"
                  value={`${deck.analytics.avgCompletion}%`}
                  {...(deck.analytics.downloads > 0
                    ? {
                        sub: `${deck.analytics.downloads} ${deck.analytics.downloads === 1 ? 'download' : 'downloads'}`,
                      }
                    : {})}
                />
              </div>

              {/* Links */}
              <section
                className="rounded-xl border border-ash bg-paper-raised p-4 md:p-5"
                aria-labelledby="send-links-heading"
                data-testid="send-links-section"
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2
                    id="send-links-heading"
                    className="font-display text-base font-semibold text-ink"
                  >
                    Links
                  </h2>
                  <span className="text-xs text-ink-faint">
                    {deck.links.length} {deck.links.length === 1 ? 'link' : 'links'}
                  </span>
                </div>

                {deck.links.length === 0 ? (
                  <p className="py-4 text-sm text-ink-soft">
                    No links yet. Create a link to share this deck with someone outside your team.
                  </p>
                ) : (
                  <ul className="divide-y divide-ash" data-testid="send-links-list">
                    {deck.links.map((link) => {
                      const statusLabel = !link.active ? 'Off' : link.expired ? 'Expired' : 'Active'
                      const statusClass = !link.active
                        ? 'bg-paper-sunk text-ink-faint'
                        : link.expired
                          ? 'bg-ember-wash text-ember-strong'
                          : 'bg-paper-sunk text-ink'
                      return (
                        <li
                          key={link.id}
                          className="flex flex-col gap-3 py-3.5 first:pt-1 last:pb-1 sm:flex-row sm:items-center"
                          data-testid="send-link-row"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-ink">{link.name}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusClass}`}
                              >
                                {statusLabel}
                              </span>
                              <span className="text-xs text-ink-faint">
                                {link.visits} {link.visits === 1 ? 'view' : 'views'}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-soft">
                              <span>{link.requireEmail ? 'Email required' : 'No email gate'}</span>
                              {link.hasPasscode ? <span>· Passcode</span> : null}
                              <span>· {link.allowDownload ? 'Download allowed' : 'View only'}</span>
                              <span>· Expires: {formatShortDate(link.expiresAt)}</span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void copyLink(link)}
                              className={`${secondaryButton} h-8 px-2.5 text-xs`}
                              data-testid="send-copy-link"
                            >
                              <Icon name="copy" className="size-3.5" />
                              Copy link
                            </button>
                            <Link
                              to={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={`${secondaryButton} h-8 px-2.5 text-xs`}
                              data-testid="send-open-link"
                            >
                              <Icon name="external" className="size-3.5" />
                              Open
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setLinkError(null)
                                setLinkDialog({ open: true, link })
                              }}
                              className={`${secondaryButton} h-8 px-2.5 text-xs`}
                              data-testid="send-edit-link"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void toggleLinkActive(link)}
                              className={`${secondaryButton} h-8 px-2.5 text-xs`}
                              data-testid="send-toggle-link"
                            >
                              {link.active ? 'Turn off' : 'Turn on'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void removeLink(link)}
                              aria-label={`Delete link ${link.name}`}
                              className="inline-flex h-8 items-center justify-center rounded-lg border border-transparent px-2 text-ink-faint hover:border-ash hover:text-ember-strong"
                              data-testid="send-delete-link"
                            >
                              <Icon name="trash" className="size-3.5" />
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>

              {/* Page-by-page time chart */}
              <PageTimeChart
                pages={deck.analytics.pages}
                selectedVisit={selectedVisit}
                onClearVisit={() => setSelectedVisitId(null)}
              />

              {/* Visits table */}
              <section
                className="rounded-xl border border-ash bg-paper-raised p-4 md:p-5"
                aria-labelledby="send-visits-heading"
                data-testid="send-visits-section"
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2
                      id="send-visits-heading"
                      className="font-display text-base font-semibold text-ink"
                    >
                      Visits
                    </h2>
                    <p className="text-xs text-ink-soft">
                      {deck.analytics.totalVisits > deck.analytics.visits.length
                        ? `Showing the latest ${deck.analytics.visits.length} visits. `
                        : null}
                      Click any visit to see their exact time per page above.
                    </p>
                  </div>
                </div>

                {deck.analytics.visits.length === 0 ? (
                  <p
                    className="py-6 text-center text-sm text-ink-faint"
                    data-testid="send-no-visits"
                  >
                    Nobody has opened a link yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-ash text-xs text-ink-faint">
                          <th className="py-2 pr-3 font-medium">Viewer</th>
                          <th className="py-2 pr-3 font-medium">Link</th>
                          <th className="py-2 pr-3 font-medium">Viewed</th>
                          <th className="py-2 pr-3 font-medium">Pages</th>
                          <th className="py-2 text-right font-medium">Time spent</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ash">
                        {deck.analytics.visits.map((visit) => {
                          const selected = visit.id === selectedVisitId
                          return (
                            <tr
                              key={visit.id}
                              onClick={() =>
                                setSelectedVisitId((cur) => (cur === visit.id ? null : visit.id))
                              }
                              className={`cursor-pointer transition-colors ${
                                selected ? 'bg-ember-wash/60' : 'hover:bg-paper-sunk/60'
                              }`}
                              data-testid="send-visit-row"
                            >
                              <td className="py-2.5 pr-3 font-medium text-ink">
                                <button
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setSelectedVisitId((cur) =>
                                      cur === visit.id ? null : visit.id,
                                    )
                                  }}
                                  className="text-left hover:underline focus-visible:underline focus-visible:outline-none"
                                >
                                  {visit.viewerEmail ?? 'Anonymous'}
                                </button>
                                {visit.downloaded ? (
                                  <span className="ml-2 rounded-full bg-paper-sunk px-2 py-0.5 text-[11px] font-normal text-ink-soft">
                                    Downloaded
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-2.5 pr-3 text-ink-soft">{visit.linkName}</td>
                              <td className="py-2.5 pr-3 text-xs text-ink-faint">
                                {formatDateTime(visit.startedAt)}
                              </td>
                              <td className="py-2.5 pr-3 tabular-nums text-ink-soft">
                                {visit.pagesViewed}/{visit.totalPages} ({visit.completion}%)
                              </td>
                              <td className="py-2.5 text-right tabular-nums text-ink">
                                {formatDuration(visit.totalMs)}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>

      {menuAnchor && deck ? (
        <Menu anchor={menuAnchor} onClose={() => setMenuAnchor(null)} label="Deck actions">
          <MenuItem
            icon="pencil"
            onSelect={() => {
              setMenuAnchor(null)
              setRenameText(deck.title)
              setRenaming(true)
            }}
          >
            Rename deck
          </MenuItem>
          {!isTeam ? (
            <MenuItem
              icon="move"
              onSelect={() => {
                setMenuAnchor(null)
                void moveDeck(teamSpace)
              }}
            >
              Move to Team
            </MenuItem>
          ) : personalSpace ? (
            <MenuItem
              icon="move"
              onSelect={() => {
                setMenuAnchor(null)
                void moveDeck(personalSpace)
              }}
            >
              Move to Personal
            </MenuItem>
          ) : null}
          <MenuItem
            icon="trash"
            danger
            onSelect={() => {
              setMenuAnchor(null)
              setConfirmDelete(true)
            }}
          >
            Delete deck
          </MenuItem>
        </Menu>
      ) : null}

      <LinkDialog
        open={linkDialog.open}
        link={linkDialog.link}
        saving={linkSaving}
        error={linkError}
        onClose={() => setLinkDialog({ open: false, link: null })}
        onSubmit={(values) => void handleLinkSubmit(values)}
      />

      {renaming ? (
        <Dialog onClose={() => setRenaming(false)} title="Rename deck" testId="send-rename-dialog">
          <form onSubmit={(e) => void submitRename(e)} className="space-y-4">
            <input
              type="text"
              required
              maxLength={200}
              value={renameText}
              onChange={(e) => setRenameText(e.target.value)}
              className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink focus:border-ember focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className={`${secondaryButton} h-9`}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={renameBusy || !renameText.trim()}
                className={`${primaryButton} h-9 disabled:opacity-50`}
              >
                {renameBusy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {confirmDelete && deck ? (
        <Dialog
          onClose={() => setConfirmDelete(false)}
          title="Delete this deck?"
          testId="send-delete-dialog"
        >
          <p className="text-sm text-ink-soft">
            “{deck.title}” will be moved to the trash and all of its shared links will stop opening
            immediately. The original PDF stays in Files.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className={`${secondaryButton} h-9`}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void deleteDeck()}
              data-testid="send-confirm-delete"
              className={`${primaryButton} h-9 disabled:opacity-50`}
            >
              {deleting ? 'Deleting…' : 'Delete deck'}
            </button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}

function MetricCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-ash bg-paper-raised p-3.5">
      <p className="text-xs text-ink-faint">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-ink">{value}</p>
      {sub ? <p className="mt-0.5 text-[11px] text-ink-soft">{sub}</p> : null}
    </div>
  )
}
