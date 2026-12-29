import {
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { type TextBox, useLinkPicker } from '../hooks/useLinkPicker'
import type { PageWikiLinks } from '../hooks/useWikiLinks'
import { placeInText, wikiPieces } from './WikiText'

type Native = Omit<
  ComponentPropsWithoutRef<'textarea'>,
  'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'className'
>

export interface LinkFieldProps extends Native {
  value: string
  onChange: (value: string) => void
  /** The page's links; without them this is a plain box. */
  links?: PageWikiLinks | undefined
  /** Several lines: a textarea. */
  multiline?: boolean
  fieldRef?: Ref<TextBox>
  /** Not called while the member is asked about a link. */
  onBlur?: () => void
  onKeyDown?: (event: KeyboardEvent<TextBox>) => void
  /** The box itself, padding and type included. */
  className: string
  /** What holds it, for its place in the layout. */
  wrapperClassName?: string
}

/**
 * A text box where `[[` links to things (docs/PLAN-double-bracket-links.md). The text is as
 * written while the member is in it, and reads with its links drawn when they are not.
 */
export function LinkField({
  value,
  onChange,
  links,
  multiline = false,
  fieldRef,
  onBlur,
  onKeyDown,
  className,
  wrapperClassName = '',
  autoFocus = false,
  ...native
}: LinkFieldProps) {
  const [focused, setFocused] = useState(autoFocus)
  const box = useRef<TextBox | null>(null)
  const drawn = useRef<HTMLDivElement>(null)
  const picker = useLinkPicker(links, onChange)
  const reads = !focused && links !== undefined && value.includes('[[')

  const follow = () => {
    if (drawn.current && box.current) drawn.current.scrollTop = box.current.scrollTop
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the drawn text is there.
  useLayoutEffect(follow, [reads])

  // The words on show are shorter than the text under them, so a click there would put the cursor
  // somewhere else, often inside a link.
  const clicked = useRef<number | null>(null)

  const props = {
    ...native,
    ...picker.aria,
    ref: (el: TextBox | null) => {
      box.current = el
      if (typeof fieldRef === 'function') fieldRef(el)
      else if (fieldRef) fieldRef.current = el
    },
    value,
    autoFocus,
    onChange: (event: { currentTarget: TextBox }) => {
      onChange(event.currentTarget.value)
      picker.typed(event.currentTarget)
    },
    onSelect: (event: { currentTarget: TextBox }) => picker.moved(event.currentTarget),
    onFocus: () => setFocused(true),
    onBlur: () => {
      if (picker.left()) return
      setFocused(false)
      onBlur?.()
    },
    onKeyDown: (event: KeyboardEvent<TextBox>) => {
      if (!picker.onKeyDown(event)) onKeyDown?.(event)
    },
    onMouseDown: (event: MouseEvent<TextBox>) => {
      const at = reads && drawn.current ? drawnPlace(drawn.current, event) : null
      clicked.current = at === null ? null : placeInText(value, at)
    },
    onClick: (event: MouseEvent<TextBox>) => {
      const el = event.currentTarget
      const at = clicked.current
      clicked.current = null
      if (at !== null && el.selectionStart === el.selectionEnd) el.setSelectionRange(at, at)
    },
    onScroll: follow,
    className: `block w-full ${className}`,
    ...(reads ? { style: { color: 'transparent', textDecorationColor: 'transparent' } } : {}),
  }
  return (
    <div className={`relative ${wrapperClassName}`}>
      {multiline ? (
        <textarea {...props} />
      ) : (
        <input {...(props as unknown as ComponentPropsWithoutRef<'input'>)} />
      )}
      {reads && links ? (
        <div
          ref={drawn}
          data-testid="link-field-text"
          className={`${className} absolute inset-0 overflow-hidden ${
            multiline ? 'break-words whitespace-pre-wrap' : 'whitespace-pre'
          }`}
          style={{ pointerEvents: 'none', background: 'none', borderColor: 'transparent' }}
        >
          {wikiPieces(value, links)}
        </div>
      ) : null}
      {picker.list}
    </div>
  )
}

/** How many characters of the drawn words come before the pointer; null when it can't be told. */
function drawnPlace(drawn: HTMLElement, { clientX, clientY }: MouseEvent): number | null {
  // Only what takes the pointer is found under it.
  drawn.style.pointerEvents = 'auto'
  try {
    const range = document.createRange()
    if (document.caretPositionFromPoint) {
      const at = document.caretPositionFromPoint(clientX, clientY)
      if (!at || !drawn.contains(at.offsetNode)) return null
      range.setStart(drawn, 0)
      range.setEnd(at.offsetNode, at.offset)
    } else {
      // Safari before 26.2.
      const at = document.caretRangeFromPoint?.(clientX, clientY)
      if (!at || !drawn.contains(at.startContainer)) return null
      range.setStart(drawn, 0)
      range.setEnd(at.startContainer, at.startOffset)
    }
    return range.toString().length
  } finally {
    drawn.style.pointerEvents = 'none'
  }
}
