import {
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { type TextBox, useLinkPicker } from '../hooks/useLinkPicker'
import type { PageWikiLinks } from '../hooks/useWikiLinks'
import { wikiPieces } from './WikiText'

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
