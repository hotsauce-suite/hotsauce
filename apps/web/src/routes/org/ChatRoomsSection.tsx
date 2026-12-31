import { useCallback, useEffect, useRef, useState } from 'react'
import { type ChatRoom, formsApi } from '../../api/forms'
import { primaryButton, secondaryButton } from '../../apps/meetings/components/common'
import { chat, product } from '../../brand/product'
import { Icon } from '../../components/Icon'
import { SettingsBlock, SettingsCard } from '../../components/SettingsCard'
import { noteChatRoomsRead } from '../../lib/chatReading'
import { relativeTime } from '../../lib/time'
import { inputClass } from './fields'

/** How often the list is asked again while a room's first copy is being made. */
const COPYING_POLL_MS = 3000

/**
 * Settings → Organization: chat rooms that Forms and Check-ins post to (ARCHITECTURE §21.5), and
 * that Hotsauce may read for context (docs/PLAN-chat-context.md). Each is a Slack-compatible
 * incoming webhook (Slack and compatible chat apps give each bot one per room). Saved at once; the
 * link is kept on the server and only its last four characters come back.
 */
export function ChatRoomsSection() {
  const [rooms, setRooms] = useState<ChatRoom[] | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; url: string; error: string | null } | null>(
    null,
  )
  const [editBusy, setEditBusy] = useState(false)
  const [updatedId, setUpdatedId] = useState<string | null>(null)
  // The rooms whose switch or removal is being saved, and a count so an older list never overwrites a newer.
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set())
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set())
  const seq = useRef(0)
  const editBusyRef = useRef(false)
  const savingRef = useRef(new Set<string>())
  const removingRef = useRef(new Set<string>())
  const updatedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editInputRef = useRef<HTMLInputElement | null>(null)
  const editTriggerRefs = useRef(new Map<string, HTMLButtonElement>())
  const editingId = editing?.id ?? null
  useEffect(
    () => () => {
      if (updatedTimer.current) clearTimeout(updatedTimer.current)
    },
    [],
  )
  useEffect(() => {
    if (editingId) editInputRef.current?.focus()
  }, [editingId])
  // Keep ⌘K's chat search flag in sync with the latest loaded/mutated rooms list.
  useEffect(() => {
    if (rooms !== null) noteChatRoomsRead(rooms.some((x) => x.read))
  }, [rooms])
  const load = useCallback(() => {
    const mine = ++seq.current
    return formsApi.rooms().then(
      (r) => {
        if (mine === seq.current) setRooms(r.rooms)
      },
      () => setRooms((old) => old ?? []),
    )
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  // A room switched on is copied in the background: ask again until its first copy is done.
  const copying = rooms?.some((r) => r.read && !r.copy?.complete && !r.copy?.error) ?? false
  useEffect(() => {
    if (!copying) return
    const timer = setInterval(() => void load(), COPYING_POLL_MS)
    return () => clearInterval(timer)
  }, [copying, load])
  const setRead = async (id: string, read: boolean) => {
    if (
      savingRef.current.has(id) ||
      removingRef.current.has(id) ||
      (editBusyRef.current && editingId === id)
    ) {
      return
    }
    setError(null)
    savingRef.current.add(id)
    setSaving((s) => new Set(s).add(id))
    // A list already on its way predates this change.
    seq.current += 1
    try {
      const room = await formsApi.setRoomRead(id, read)
      setRooms((r) =>
        (r ?? []).map((x) => {
          if (x.id !== id) return x
          // The old copy's status no longer applies; the next list brings the new one.
          const { copy: _old, ...rest } = { ...x, ...room }
          return rest
        }),
      )
      void load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t change the room')
    } finally {
      savingRef.current.delete(id)
      setSaving((s) => {
        const next = new Set(s)
        next.delete(id)
        return next
      })
    }
  }
  const openEdit = (id: string) => {
    if (editBusyRef.current || savingRef.current.has(id) || removingRef.current.has(id)) return
    setEditing((cur) => (cur?.id === id ? null : { id, url: '', error: null }))
  }
  const closeEdit = (returnFocusToId?: string) => {
    if (editBusyRef.current) return
    setEditing(null)
    if (returnFocusToId) {
      requestAnimationFrame(() => editTriggerRefs.current.get(returnFocusToId)?.focus())
    }
  }
  const saveLink = async (id: string) => {
    const nextUrl = editing?.id === id ? editing.url : ''
    if (
      editBusyRef.current ||
      savingRef.current.has(id) ||
      removingRef.current.has(id) ||
      !nextUrl.trim()
    ) {
      return
    }
    editBusyRef.current = true
    setEditBusy(true)
    setEditing((cur) => (cur?.id === id ? { ...cur, error: null } : cur))
    seq.current += 1
    try {
      const room = await formsApi.updateRoomUrl(id, nextUrl)
      setRooms((r) =>
        (r ?? []).map((x) => {
          if (x.id !== id) return x
          const { copy: _old, ...rest } = { ...x, ...room }
          return rest
        }),
      )
      setEditing((cur) => (cur?.id === id ? null : cur))
      setUpdatedId(id)
      if (updatedTimer.current) clearTimeout(updatedTimer.current)
      updatedTimer.current = setTimeout(
        () => setUpdatedId((cur) => (cur === id ? null : cur)),
        4000,
      )
      void load()
      requestAnimationFrame(() => editTriggerRefs.current.get(id)?.focus())
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Couldn’t update the link'
      setEditing((cur) => (cur?.id === id ? { ...cur, error: message } : cur))
      requestAnimationFrame(() => editInputRef.current?.focus())
    } finally {
      editBusyRef.current = false
      setEditBusy(false)
    }
  }
  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      const room = await formsApi.addRoom(name, url)
      setRooms((r) => [...(r ?? []), room])
      setName('')
      setUrl('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t add the room')
    } finally {
      setBusy(false)
    }
  }
  const remove = async (id: string) => {
    if (
      removingRef.current.has(id) ||
      savingRef.current.has(id) ||
      (editBusyRef.current && editingId === id)
    ) {
      return
    }
    setError(null)
    removingRef.current.add(id)
    setRemoving((s) => new Set(s).add(id))
    seq.current += 1
    try {
      await formsApi.removeRoom(id)
      setEditing((cur) => (cur?.id === id ? null : cur))
      setUpdatedId((cur) => (cur === id ? null : cur))
      setRooms((r) => (r ?? []).filter((x) => x.id !== id))
      void load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t remove the room')
    } finally {
      removingRef.current.delete(id)
      setRemoving((s) => {
        const next = new Set(s)
        next.delete(id)
        return next
      })
    }
  }
  const chatHome = chat()
  return (
    <section
      id="chat-rooms"
      data-testid="org-chat-rooms"
      className="flex scroll-mt-6 flex-col gap-4"
    >
      <div>
        <h2 className="font-display text-[1.6rem] leading-tight font-semibold tracking-tight text-ink">
          Chat rooms
        </h2>
        <p className="mt-2 text-ink-soft">
          Forms and Check-ins can post to a chat room, and {product()} can read a room so search,
          Ask and AI tools know what the team said there. Make a bot in your team chat
          {chatHome ? (
            <>
              {' '}
              (
              <a href={chatHome} target="_blank" rel="noopener noreferrer" className="underline">
                open it
              </a>
              )
            </>
          ) : null}
          , and under the room you want, copy its <b>Slack-compatible webhook URL</b> (it ends in
          /slack) and paste it here. The link decides the room; the name is only how forms list it.{' '}
          {product()} posts a test message to check the link before saving it. Slack webhook links
          work too, for posting only. If a bot’s key changes later, use <b>Update link</b> to swap
          it without disconnecting forms or check-ins.
        </p>
        <p className="mt-2 text-ink-soft">
          To read a room, add the bot to it and switch on <b>Read for context</b>. {product()}{' '}
          copies the room’s history, then reads new messages every few minutes, thread replies
          included: replies to a message over 2 hours old can take up to an hour to appear, and up
          to six hours once it’s a day old. Everyone in {product()} can search what a read room
          says, so read only rooms everyone in your organization may read. Direct messages are never
          read. Edits and deletions made later in the chat aren’t picked up; switch reading off and
          on to copy a room again.
        </p>
      </div>
      <SettingsCard flush>
        <SettingsBlock className="flex flex-col gap-4">
          {rooms && rooms.length > 0 ? (
            <ul className="divide-y divide-ash/70 rounded-lg border border-ash">
              {rooms.map((r) => {
                const isEditing = editing?.id === r.id
                const editUrl = isEditing ? editing.url : ''
                const editError = isEditing ? editing.error : null
                const roomBusy = saving.has(r.id) || removing.has(r.id) || (editBusy && isEditing)
                const editFormId = `chat-room-edit-${r.id}`
                const editInputId = `chat-room-edit-input-${r.id}`
                const editErrorId = `chat-room-edit-error-${r.id}`
                return (
                  <li
                    key={r.id}
                    className="flex flex-col gap-1.5 px-3 py-2.5 text-sm"
                    data-testid="chat-room"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <div className="flex min-w-[min(100%,11rem)] flex-1 items-center gap-2.5">
                        <Icon name="chat" className="size-4 shrink-0 text-ink-faint" />
                        <span className="min-w-0 truncate text-ink">{r.name}</span>
                        <span className="shrink-0 text-ink-faint">…{r.last4}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        {r.readable ? (
                          <label className="flex items-center gap-2 text-ink-soft">
                            Read for context
                            <input
                              type="checkbox"
                              role="switch"
                              aria-checked={r.read === true}
                              aria-label={`Read ${r.name} for context`}
                              data-testid="chat-room-read"
                              checked={r.read === true}
                              disabled={roomBusy}
                              onChange={(e) => void setRead(r.id, e.target.checked)}
                              className="size-4 accent-ember"
                            />
                          </label>
                        ) : null}
                        <button
                          ref={(el) => {
                            if (el) editTriggerRefs.current.set(r.id, el)
                            else editTriggerRefs.current.delete(r.id)
                          }}
                          type="button"
                          disabled={editBusy || saving.has(r.id) || removing.has(r.id)}
                          className="rounded px-2 py-1.5 text-xs font-medium text-ink-soft hover:bg-paper-sunk hover:text-ink disabled:opacity-50"
                          aria-expanded={isEditing}
                          aria-controls={isEditing ? editFormId : undefined}
                          data-testid="chat-room-edit"
                          onClick={() => openEdit(r.id)}
                        >
                          Update link<span className="sr-only"> for {r.name}</span>
                        </button>
                        <button
                          type="button"
                          disabled={roomBusy}
                          className="rounded p-1.5 text-ink-faint hover:text-ink disabled:opacity-50"
                          aria-label={`Remove ${r.name}`}
                          onClick={() => void remove(r.id)}
                        >
                          <Icon name="trash" className="size-4" />
                        </button>
                      </div>
                    </div>
                    {isEditing ? (
                      <form
                        id={editFormId}
                        className="mt-1 flex flex-col gap-2 sm:flex-row sm:pl-6.5"
                        onKeyDown={(e) => {
                          if (e.key === 'Escape' && !editBusy) {
                            e.preventDefault()
                            closeEdit(r.id)
                          }
                        }}
                        onSubmit={(e) => {
                          e.preventDefault()
                          void saveLink(r.id)
                        }}
                      >
                        <label htmlFor={editInputId} className="sr-only">
                          New webhook link for {r.name}
                        </label>
                        <input
                          ref={editInputRef}
                          id={editInputId}
                          name="url"
                          type="text"
                          inputMode="url"
                          placeholder="Paste the new https://… webhook link"
                          className={`${inputClass} min-w-0 flex-1`}
                          value={editUrl}
                          disabled={roomBusy}
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          enterKeyHint="done"
                          aria-invalid={editError ? true : undefined}
                          aria-describedby={editError ? editErrorId : undefined}
                          data-testid="chat-room-edit-url"
                          onChange={(e) => {
                            const value = e.target.value
                            setEditing((cur) =>
                              cur?.id === r.id ? { ...cur, url: value, error: null } : cur,
                            )
                          }}
                        />
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="submit"
                            className={`${primaryButton} shrink-0`}
                            disabled={roomBusy || !editUrl.trim()}
                            data-testid="chat-room-edit-save"
                          >
                            {editBusy ? 'Checking…' : 'Save link'}
                          </button>
                          <button
                            type="button"
                            className={`${secondaryButton} shrink-0`}
                            disabled={roomBusy}
                            data-testid="chat-room-edit-cancel"
                            onClick={() => closeEdit(r.id)}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : null}
                    {isEditing && editError ? (
                      <p
                        id={editErrorId}
                        role="alert"
                        className="text-sm text-ember-strong sm:pl-6.5"
                      >
                        {editError}
                      </p>
                    ) : null}
                    {updatedId === r.id ? (
                      <p role="status" className="text-xs text-moss sm:pl-6.5">
                        Link updated.
                      </p>
                    ) : null}
                    {r.read ? <CopyStatus room={r} /> : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <input
              aria-label="Name shown in Forms"
              placeholder="Name, like Form answers"
              className={`${inputClass} sm:w-48`}
              value={name}
              maxLength={80}
              data-testid="chat-room-name"
              onChange={(e) => setName(e.target.value)}
            />
            <input
              aria-label="Webhook link"
              type="text"
              inputMode="url"
              placeholder="https://…"
              className={inputClass}
              value={url}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="chat-room-url"
              onChange={(e) => setUrl(e.target.value)}
            />
            <button
              type="submit"
              className={`${primaryButton} shrink-0`}
              disabled={busy || !name.trim() || !url.trim()}
              data-testid="chat-room-add"
            >
              {busy ? 'Checking…' : 'Add room'}
            </button>
          </form>
          {error ? (
            <p role="alert" className="text-sm text-ember-strong">
              {error}
            </p>
          ) : null}
        </SettingsBlock>
      </SettingsCard>
    </section>
  )
}

/** How much of a read room is copied and when it was last read, or why it couldn't be. */
function CopyStatus({ room }: { room: ChatRoom }) {
  const copy = room.copy
  const count = (n: number) => `${n.toLocaleString()} message${n === 1 ? '' : 's'}`
  let text: string
  let failed = false
  if (!copy || (!copy.complete && !copy.error)) {
    text = copy?.messages ? `Copying… ${count(copy.messages)} so far` : 'Copying the room…'
  } else if (copy.error) {
    failed = true
    text = `${copy.error}${copy.messages ? ` ${count(copy.messages)} copied earlier are kept.` : ''}`
  } else {
    text = `${count(copy.messages)} copied${copy.readAt ? `, read ${relativeTime(copy.readAt)}` : ''}`
  }
  return (
    <p
      data-testid="chat-room-copy"
      className={`sm:pl-6.5 ${failed ? 'text-ember-strong' : 'text-ink-faint'}`}
    >
      {text}
    </p>
  )
}
