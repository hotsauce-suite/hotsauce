import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../../components/Icon'

/**
 * The live meeting's title: click it (or the pencil) to rename while recording. Enter or
 * clicking away keeps the new name, Escape puts the old one back, and a blank name changes
 * nothing. Once the meeting has ended it is plain text.
 */
export function MeetingTitle({
  title,
  editable,
  onRename,
}: {
  title: string
  editable: boolean
  onRename: (title: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  /** Enter or Escape closed the box: keyboard focus goes back to the title, not the page. */
  const refocus = useRef(false)
  const editing = editable && draft !== null

  useEffect(() => {
    if (editing) input.current?.select()
    else if (refocus.current) {
      refocus.current = false
      button.current?.focus()
    }
  }, [editing])

  // Escape unmounts the input, and a browser may then send it a blur: only the first finish counts.
  const finished = useRef(false)
  const start = () => {
    finished.current = false
    setDraft(title)
  }
  const finish = (keep: boolean) => {
    if (draft === null || finished.current) return
    finished.current = true
    const next = draft.replace(/\s+/g, ' ').trim()
    setDraft(null)
    if (keep && next && next !== title) onRename(next)
  }

  const heading = 'min-w-0 flex-1 font-display text-lg font-semibold tracking-tight'
  if (editing) {
    return (
      <h1 className={heading}>
        <input
          ref={input}
          data-testid="meeting-title-input"
          aria-label="Meeting title"
          value={draft}
          maxLength={200}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => finish(true)}
          onKeyDown={(e) => {
            // Keys that finish an IME conversion (WebKit sends keyCode 229) aren't ours.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              refocus.current = true
              finish(true)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              refocus.current = true
              finish(false)
            }
          }}
          className="w-full rounded-md border border-ash bg-paper px-2 py-0.5 font-display text-lg font-semibold tracking-tight text-ink outline-none focus:border-ember"
        />
      </h1>
    )
  }
  if (!editable) return <h1 className={`${heading} truncate`}>{title}</h1>
  return (
    <h1 className={`${heading} flex`}>
      <button
        ref={button}
        type="button"
        data-testid="meeting-title"
        title="Rename this meeting"
        onClick={start}
        className="group flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1 text-left hover:bg-ash/40 focus-visible:bg-ash/40"
      >
        <span className="truncate">{title}</span>
        <span className="shrink-0 text-ink-faint opacity-50 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Icon name="pencil" />
        </span>
        <span className="sr-only">, rename</span>
      </button>
    </h1>
  )
}
