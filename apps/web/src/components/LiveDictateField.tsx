import { type ReactNode, type RefObject, useEffect, useRef } from 'react'
import { combineLiveText, type LiveDictationState } from '../lib/dictationStream'
import { fitDictation } from '../lib/smartSpacing'

export interface LiveAnchor {
  start: number
  end: number
}

/**
 * Wraps a textarea (or comment composer) so live dictated words render right at the cursor in
 * muted grey while dictation is running — like ChatGPT, Claude, and Gemini — without mutating the
 * underlying draft until the final cleaned text arrives. When idle, renders `children` untouched.
 */
export function LiveDictateField({
  value,
  live,
  anchor,
  keepWords,
  textareaRef,
  className = '',
  overlayClassName = 'rounded-lg px-3 py-2 text-sm leading-normal',
  children,
}: {
  value: string
  live: LiveDictationState | null
  anchor: LiveAnchor | null
  keepWords?: ReadonlySet<string>
  textareaRef: RefObject<HTMLTextAreaElement | null>
  className?: string
  /** Typography and padding classes matching the wrapped textarea so text aligns seamlessly. */
  overlayClassName?: string
  children: ReactNode
}) {
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const caretRef = useRef<HTMLSpanElement | null>(null)
  const raw = combineLiveText(live)
  const active = raw.length > 0

  const start = Math.max(0, Math.min(anchor?.start ?? value.length, value.length))
  const end = Math.max(start, Math.min(anchor?.end ?? start, value.length))
  const before = value.slice(0, start)
  const after = value.slice(end)
  const preview = active ? fitDictation(raw, before, after, keepWords) : ''

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    if (preview) el.dataset.dictateLive = 'true'
    else delete el.dataset.dictateLive
    return () => {
      delete el.dataset.dictateLive
    }
  }, [preview, textareaRef])

  useEffect(() => {
    const box = overlayRef.current
    const caret = caretRef.current
    if (!box || !preview) return
    if (caret && typeof caret.scrollIntoView === 'function') {
      caret.scrollIntoView({ block: 'nearest' })
    } else {
      box.scrollTop = box.scrollHeight
    }
  }, [preview])

  return (
    <div className={`relative ${className}`}>
      {children}
      {preview ? (
        <div
          ref={overlayRef}
          aria-live="polite"
          data-testid="dictate-live-overlay"
          className={`pointer-events-none absolute inset-0 z-10 overflow-y-auto whitespace-pre-wrap break-words border border-transparent bg-transparent ${overlayClassName}`}
        >
          <span className="text-ink">{before}</span>
          <span data-testid="dictate-live-text" className="text-ink-faint">
            {preview}
          </span>
          <span
            ref={caretRef}
            aria-hidden="true"
            className="ml-px inline-block h-[1.05em] w-[1.5px] translate-y-[0.14em] rounded-full bg-ember motion-safe:animate-pulse"
          />
          <span className="text-ink">{after}</span>
        </div>
      ) : null}
    </div>
  )
}
