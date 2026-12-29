import {
  type ChecklistItem,
  checklistText,
  checklistToText,
  parseChecklist,
  textToChecklist,
} from '@hotsauce/format'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { HotsauceApiError } from '../../api/client'
import { type NoteInput, type NoteView, notesApi } from '../../api/notes'
import { AttachmentChips, FilePicker } from '../../components/FilePicker'
import { LinkField } from '../../components/LinkField'
import { Mentions } from '../../components/Mentions'
import { below, Menu, type MenuAnchor, MenuItem } from '../../components/Menu'
import { MoreMenu } from '../../components/PageHeader'
import { ReadOnlyLinkItems, useReadOnlyLink } from '../../components/ReadOnlyLink'
import { useWikiLinks } from '../../hooks/useWikiLinks'
import { ChecklistEditor } from './ChecklistEditor'
import { editedLabel } from './logic'
import { ColorPicker, LabelPicker, ToolButton } from './NoteTools'
import { errorMessage } from './useNotes'

export const SAVE_DELAY_MS = 700

interface Text {
  title: string
  body: string
}

/**
 * A note opened from the board: title and text (or checklist) saved as you type, with its color,
 * pin, labels, archive, delete, Move to Team and, on a checklist line, Make a task.
 */
export function NoteEditor({
  note: initial,
  teamSpace,
  labelSuggestions,
  compact,
  onSaved,
  onArchive,
  onTrash,
  onMoved,
  onMakeTask,
  onClose,
}: {
  note: NoteView
  /** The team space's name, for Move to Team; null hides it. */
  teamSpace: string | null
  labelSuggestions: readonly string[]
  compact: boolean
  onSaved: (note: NoteView) => void
  onArchive: (note: NoteView) => void
  onTrash: (note: NoteView) => void
  onMoved: (note: NoteView) => void
  onMakeTask: (note: NoteView, text: string) => void
  onClose: () => void
}) {
  const titleId = useId()
  const [note, setNote] = useState(initial)
  const [text, setText] = useState<Text>({ title: initial.title, body: initial.body })
  const [checklist, setChecklist] = useState(initial.checklist)
  const [items, setItems] = useState<ChecklistItem[]>(() => parseChecklist(initial.body) ?? [])
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [saving, setSaving] = useState(false)
  const [picking, setPicking] = useState(false)

  // Every write goes through one chain, in order; `base` is the version the text was edited from.
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const base = useRef(initial.blobOid)
  const saved = useRef<Text>({ title: initial.title, body: initial.body })
  const pending = useRef<Text | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refused = useRef(false)
  const surface = useRef<HTMLDivElement>(null)
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  const write = useCallback(
    (patch: NoteInput, guarded = false) => {
      const run = chain.current.then(async () => {
        setSaving(true)
        try {
          // The base is read when this write runs, after the one before it has landed.
          const next = await notesApi.update(
            initial.space,
            initial.id,
            guarded ? { ...patch, baseBlobOid: base.current } : patch,
          )
          base.current = next.blobOid
          if (patch.title !== undefined || patch.body !== undefined) {
            saved.current = { title: next.title, body: next.body }
          }
          setNote(next)
          setError(null)
          onSavedRef.current(next)
          return next
        } catch (err) {
          if (err instanceof HotsauceApiError && err.status === 409) setConflict(true)
          else setError(errorMessage(err))
          throw err
        } finally {
          setSaving(false)
        }
      })
      chain.current = run.catch(() => {})
      return run
    },
    [initial.space, initial.id],
  )

  const flush = useCallback(
    /** Saves typing not yet saved; resolves to whether everything typed is saved. */
    (force = false): Promise<boolean> => {
      clearTimeout(timer.current)
      const t = pending.current
      if (!t) return chain.current.then(() => pending.current === null)
      pending.current = null
      if (t.title === saved.current.title && t.body === saved.current.body) {
        return chain.current.then(() => pending.current === null)
      }
      return write({ title: t.title, body: t.body }, !force).then(
        () => pending.current === null,
        () => {
          // Kept for a retry: the banner offers it.
          pending.current ??= t
          return false
        },
      )
    },
    [write],
  )

  const edit = (next: Text) => {
    setText(next)
    pending.current = next
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }

  const bodyOf = (list: boolean, list_items: ChecklistItem[], body: string) =>
    list ? checklistText(list_items) : body

  const links = useWikiLinks({ space: note.space, path: note.path })
  const close = useCallback(async () => {
    // A failed save keeps the editor open once, with its banner or error, so the typing isn't
    // lost unseen; closing again closes.
    if ((await flush()) || refused.current) onClose()
    else refused.current = true
  }, [flush, onClose])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Not when it was for a question asked on top of the note.
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogAbove(surface.current)) void close()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])

  // With nothing to type in yet, the keyboard still belongs to the note, not the page behind it.
  useEffect(() => {
    if (!surface.current?.contains(document.activeElement)) surface.current?.focus()
  }, [])

  // Save what's typed if the page goes away.
  useEffect(() => () => void flush(), [flush])

  const takeTheirs = async () => {
    pending.current = null
    clearTimeout(timer.current)
    const fresh = await notesApi.get(initial.space, initial.id)
    base.current = fresh.blobOid
    saved.current = { title: fresh.title, body: fresh.body }
    setNote(fresh)
    setText({ title: fresh.title, body: fresh.body })
    setChecklist(fresh.checklist)
    setItems(parseChecklist(fresh.body) ?? [])
    setConflict(false)
    onSavedRef.current(fresh)
  }

  const keepMine = () => {
    setConflict(false)
    pending.current = { title: text.title, body: bodyOf(checklist, items, text.body) }
    void flush(true)
  }

  const toggleChecklist = () => {
    if (checklist) {
      const body = checklistToText(items)
      setChecklist(false)
      edit({ title: text.title, body })
    } else {
      const next = textToChecklist(text.body)
      setChecklist(true)
      setItems(next)
      edit({ title: text.title, body: checklistText(next) })
    }
  }

  const moveToTeam = async () => {
    if (!teamSpace) return
    await flush()
    try {
      if (!(await links.allowText(saved.current.body, teamSpace))) return
      onMoved(await notesApi.move(initial.space, initial.id, teamSpace))
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex justify-center ${compact ? 'items-end' : 'items-start overflow-y-auto p-4 pt-[10vh]'}`}
    >
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        className="fixed inset-0 cursor-default bg-paper-sunk/60 backdrop-blur-[2px]"
        onClick={() => void close()}
      />
      <div
        ref={surface}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="note-editor"
        {...(note.color ? { 'data-color': note.color } : {})}
        className={`note-surface relative flex w-full flex-col border shadow-float outline-none ${compact ? 'max-h-[92dvh] rounded-t-2xl pb-[env(safe-area-inset-bottom)]' : 'max-h-[80dvh] max-w-xl rounded-xl'}`}
      >
        <h2 id={titleId} className="sr-only">
          {text.title || 'Note'}
        </h2>
        {conflict ? (
          <div
            role="alert"
            className="m-3 mb-0 rounded-lg border border-ember/40 bg-ember-wash p-3 text-sm text-ink"
          >
            Someone else changed this note while you were editing.
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => void takeTheirs()}
                className="rounded-md border border-ash-strong px-3 py-1 hover:border-ember"
              >
                Show theirs
              </button>
              <button
                type="button"
                data-testid="note-keep-mine"
                onClick={keepMine}
                className="rounded-md border border-ash-strong px-3 py-1 hover:border-ember"
              >
                Keep mine
              </button>
            </div>
          </div>
        ) : null}
        <div className="flex items-start gap-1 px-4 pt-3">
          <input
            value={text.title}
            placeholder="Title"
            aria-label="Title"
            data-testid="note-editor-title"
            onChange={(e) =>
              edit({ title: e.target.value, body: bodyOf(checklist, items, text.body) })
            }
            className="min-w-0 flex-1 bg-transparent py-1 text-lg font-medium text-ink outline-none placeholder:text-ink-faint"
          />
          <ToolButton
            icon="pin"
            label={note.pinned ? 'Unpin' : 'Pin'}
            active={note.pinned}
            testId="note-editor-pin"
            onClick={() => void write({ pinned: !note.pinned }).catch(() => {})}
          />
          {/* Delete is in More, the same on every page of one thing (requirement 26). */}
          <MoreMenu testId="note-editor-more" className="rounded-full hover:bg-ink/10">
            {(closeMenu) => (
              <MenuItem
                icon="trash"
                danger
                testId="note-editor-trash"
                onSelect={async () => {
                  closeMenu()
                  await flush()
                  onTrash(note)
                }}
              >
                Delete note
              </MenuItem>
            )}
          </MoreMenu>
          <ToolButton
            icon="close"
            label="Close note"
            testId="note-editor-x"
            onClick={() => void close()}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
          {checklist ? (
            <ChecklistEditor
              items={items}
              onChange={(next) => {
                setItems(next)
                edit({ title: text.title, body: checklistText(next) })
              }}
              links={links}
              onMakeTask={(t) => onMakeTask(note, t)}
            />
          ) : (
            <LinkField
              multiline
              links={links}
              // An opened note is for typing into, unless its links are there to click.
              autoFocus={!compact && !initial.body.includes('[[')}
              value={text.body}
              placeholder="Note"
              aria-label="Note"
              data-testid="note-editor-body"
              rows={Math.min(20, Math.max(4, text.body.split('\n').length + 1))}
              onChange={(body) => edit({ title: text.title, body })}
              className="resize-none bg-transparent py-1 text-[0.95rem] text-ink outline-none placeholder:text-ink-faint"
            />
          )}
          {checklist ? null : <AttachmentChips text={text.body} className="mt-1" />}
          {note.labels.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-1">
              {note.labels.map((l) => (
                <li key={l} className="rounded-full bg-ink/10 px-2 py-0.5 text-xs text-ink">
                  {l}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="mt-2 text-right text-[0.7rem] text-ink-faint" data-testid="note-saved">
            {saving ? 'Saving…' : editedLabel(note.updated)}
          </p>
          {error ? (
            <p role="alert" className="mt-1 text-sm text-ember-strong">
              {error}
            </p>
          ) : null}
          <Mentions space={note.space} path={note.path} className="mt-3" />
        </div>
        <div className="flex flex-wrap items-center gap-0.5 border-t border-ink/10 px-2 py-1.5">
          <ColorPicker
            value={note.color}
            onChange={(color) => void write({ color }).catch(() => {})}
          />
          <LabelPicker
            value={note.labels}
            suggestions={labelSuggestions}
            onChange={(labels) => void write({ labels }).catch(() => {})}
          />
          <ToolButton
            icon={checklist ? 'notes' : 'checklist'}
            label={checklist ? 'Hide checkboxes' : 'Show checkboxes'}
            testId="note-editor-toggle-list"
            onClick={toggleChecklist}
          />
          {checklist ? null : (
            <ToolButton
              icon="paperclip"
              label="Attach a file"
              testId="note-editor-attach"
              onClick={() => setPicking(true)}
            />
          )}
          <NoteShareButton
            space={note.space}
            path={note.path}
            before={flush}
            onMoveToTeam={teamSpace && note.space !== teamSpace ? moveToTeam : undefined}
          />
          <ToolButton
            icon="archive"
            label={note.archived ? 'Unarchive' : 'Archive'}
            testId="note-editor-archive"
            onClick={async () => {
              await flush()
              onArchive(note)
            }}
          />
        </div>
      </div>
      {links.dialogs}
      {picking ? (
        <FilePicker
          targetSpace={note.space}
          onClose={() => setPicking(false)}
          onPick={(a) => {
            setPicking(false)
            const body = text.body.replace(/\s+$/, '')
            edit({ title: text.title, body: body ? `${body}\n${a.markdown}` : a.markdown })
          }}
        />
      ) : null}
    </div>,
    document.body,
  )
}

/** Whether another dialog is open over this one. */
function dialogAbove(own: HTMLElement | null): boolean {
  return [...document.querySelectorAll('[aria-modal="true"]')].some(
    (el) =>
      own !== null &&
      el !== own &&
      own.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
}

/** Share, in the note's row of tools: its read-only link and, for a personal note, Move to Team. */
function NoteShareButton({
  space,
  path,
  before,
  onMoveToTeam,
}: {
  space: string
  path: string
  before: () => Promise<unknown>
  onMoveToTeam: (() => Promise<void>) | undefined
}) {
  const link = useReadOnlyLink(space, path)
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  return (
    <>
      {link.dialog}
      <span ref={ref} className="inline-flex">
        <ToolButton
          icon="share"
          label="Share"
          testId="note-editor-link"
          onClick={() => {
            if (!anchor) link.refresh()
            setAnchor(anchor || !ref.current ? null : below(ref.current))
          }}
        />
      </span>
      {anchor ? (
        <Menu anchor={anchor} label="Share" onClose={() => setAnchor(null)}>
          <ReadOnlyLinkItems link={link} close={() => setAnchor(null)} before={before} />
          {onMoveToTeam ? (
            <MenuItem
              icon="share"
              testId="note-move-team"
              onSelect={() => {
                setAnchor(null)
                void onMoveToTeam()
              }}
            >
              Move to Team
            </MenuItem>
          ) : null}
        </Menu>
      ) : null}
    </>
  )
}
