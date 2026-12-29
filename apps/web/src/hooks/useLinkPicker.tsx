// Typing `[[` in a plain text box (docs/PLAN-double-bracket-links.md): the same offers and the
// same result as in the editor. The box calls `typed` as its text changes, `moved` as its cursor
// does, asks `onKeyDown` first, and renders `list`.

import { pageHeadings } from '@hotsauce/format'
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { caretPlace } from '../lib/caretPlace'
import {
  type Edit,
  matchingHeadings,
  type OfferedLink,
  pickHeading,
  pickItem,
  typedLink,
} from '../lib/linkPicking'
import type { PageWikiLinks } from './useWikiLinks'

export type TextBox = HTMLInputElement | HTMLTextAreaElement
export type LinkOffers = Pick<PageWikiLinks, 'suggestLinks' | 'suggestHeadings' | 'allowLink'>

type Option = { key: string; label: string; detail: string; item: OfferedLink | null }

/** Typing on is one request, not one per letter. */
const PAUSE_MS = 60
const GAP = 4

export interface LinkPicker {
  typed: (el: TextBox) => void
  moved: (el: TextBox) => void
  /** True when the list took the key. */
  onKeyDown: (event: KeyboardEvent) => boolean
  /** The box lost its focus. True while that is only for a question about the link. */
  left: () => boolean
  open: boolean
  aria: {
    'aria-autocomplete'?: 'list'
    'aria-controls'?: string
    'aria-activedescendant'?: string
  }
  list: ReactNode
}

export function useLinkPicker(
  links: LinkOffers | undefined,
  onChange: (value: string) => void,
): LinkPicker {
  const id = useId()
  // A new object with every draw of the page, which mustn't ask again or move the choice.
  const linksNow = useRef(links)
  linksNow.current = links
  const on = links !== undefined
  const el = useRef<TextBox | null>(null)
  const listEl = useRef<HTMLUListElement>(null)
  const asking = useRef(false)
  /** Where the cursor goes once the picked link is in the box: before the next key is typed. */
  const cursor = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (cursor.current !== null) el.current?.setSelectionRange(cursor.current, cursor.current)
    cursor.current = null
  })
  const [at, setAt] = useState<{ value: string; caret: number } | null>(null)
  const [offered, setOffered] = useState<{ key: string; options: Option[] } | null>(null)
  const [active, setActive] = useState(0)
  /** Where a link starts that the member closed the list on. */
  const [dismissed, setDismissed] = useState<number | null>(null)

  const link = useMemo(() => {
    if (!on || !at) return null
    const start = at.value.lastIndexOf('\n', at.caret - 1) + 1
    const found = typedLink(at.value.slice(start, at.caret), at.caret - start)
    return found && { ...found, start }
  }, [on, at])
  const wanted =
    link && link.start + link.from !== dismissed ? `${link.headingOf}\n${link.query}` : null

  // biome-ignore lint/correctness/useExhaustiveDependencies: `wanted` is what of `link` matters.
  useEffect(() => {
    const from = linksNow.current
    if (wanted === null || !link || !from) {
      setOffered(null)
      return
    }
    let live = true
    const timer = setTimeout(async () => {
      const options = await optionsFor(link, linksNow.current ?? from, el.current?.value ?? '')
      if (!live) return
      setOffered({ key: wanted, options })
      setActive(0)
    }, PAUSE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [wanted])

  const options = (wanted !== null && offered?.options) || []
  const waiting = wanted !== null && offered?.key !== wanted
  const open = options.length > 0

  const settle = useRef(() => {})
  settle.current = () => {
    const list = listEl.current
    if (!list || !el.current || !link) return
    const caret = caretPlace(el.current, link.start + link.at)
    const { width, height } = list.getBoundingClientRect()
    const bottom = window.visualViewport?.height ?? window.innerHeight
    const under = caret.bottom + GAP
    const above = caret.top - GAP - height
    list.style.left = `${Math.max(8, Math.min(caret.left, window.innerWidth - width - 8))}px`
    list.style.top = `${under + height > bottom - 8 && above >= 8 ? above : under}px`
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different list has another size.
  useLayoutEffect(() => {
    if (!open) return
    settle.current()
    const again = () => settle.current()
    window.addEventListener('scroll', again, true)
    window.addEventListener('resize', again)
    return () => {
      window.removeEventListener('scroll', again, true)
      window.removeEventListener('resize', again)
    }
  }, [open, options, link?.start, link?.at])
  // biome-ignore lint/correctness/useExhaustiveDependencies: the marked one moved.
  useLayoutEffect(() => {
    listEl.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const pick = (option: Option) => {
    const box = el.current
    if (!box || !link || !at || !links) return
    const { value, caret } = at
    const { item } = option
    const write = () => {
      const end = value.indexOf('\n', caret)
      const line = value.slice(link.start, end === -1 ? undefined : end)
      const inLine = caret - link.start
      const edit: Edit = item
        ? pickItem(line, link, inLine, item)
        : pickHeading(line, link, inLine, option.label)
      const from = link.start + edit.from
      if (!asking.current && typeOver(box, from, link.start + edit.to, edit.insert)) {
        setAt(null)
        return
      }
      onChange(value.slice(0, from) + edit.insert + value.slice(link.start + edit.to))
      setAt(null)
      const to = from + edit.insert.length
      if (asking.current) focusAt(to)
      else cursor.current = to
    }
    const focusAt = (to: number) =>
      requestAnimationFrame(() => {
        asking.current = false
        box.focus()
        box.setSelectionRange(to, to)
      })
    const allowed = item ? links.allowLink(item) : true
    if (typeof allowed === 'boolean') {
      if (allowed) write()
      return
    }
    asking.current = true
    void allowed.then((yes) => {
      if (yes && box.value === value) return write()
      setAt(null)
      focusAt(caret)
    })
  }

  return {
    typed: (box) => {
      el.current = box
      const caret = box.selectionStart ?? box.value.length
      setAt({ value: box.value, caret })
      // Another `[[`, or the same one gone: the list may open again.
      if (dismissed !== null && box.value.slice(dismissed, dismissed + 2) !== '[[') {
        setDismissed(null)
      }
    },
    moved: (box) => {
      if (asking.current || !at) return
      if (box.selectionStart !== at.caret || box.selectionEnd !== at.caret) setAt(null)
    },
    onKeyDown: (event) => {
      if (event.nativeEvent.isComposing || wanted === null || !(open || waiting)) return false
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      const picks = event.key === 'Enter' || event.key === 'Tab'
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false
      if (step !== 0 && open) {
        setActive((active + step + options.length) % options.length)
      } else if (picks && !waiting) {
        const option = options[active]
        if (option) pick(option)
      } else if (event.key === 'Escape' && link) {
        event.stopPropagation()
        setDismissed(link.start + link.from)
      } else if (!(event.key === 'Enter' && waiting)) {
        return false
      }
      event.preventDefault()
      return true
    },
    left: () => {
      if (asking.current) return true
      setAt(null)
      return false
    },
    open,
    aria: {
      ...(on ? { 'aria-autocomplete': 'list' } : {}),
      ...(open ? { 'aria-controls': id, 'aria-activedescendant': `${id}-${active}` } : {}),
    },
    list: open
      ? createPortal(
          <ul
            ref={listEl}
            id={id}
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the picker's list
            role="listbox"
            aria-label="Things to link to"
            data-testid="link-picker"
            data-link-picker
            className="fixed z-[60] max-h-64 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-ash bg-paper-raised py-1 font-sans shadow-float"
          >
            {options.map((option, i) => (
              <li
                key={option.key}
                id={`${id}-${i}`}
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option in it
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                data-testid="link-option"
                // Before the box loses its focus, so the cursor stays where the link goes.
                onMouseDown={(event) => {
                  event.preventDefault()
                  pick(option)
                }}
                onMouseMove={() => setActive(i)}
                className={`flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 text-sm md:min-h-0 ${
                  i === active ? 'bg-ember-wash text-ember-strong' : 'text-ink'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <span className="shrink-0 text-xs text-ink-faint">{option.detail}</span>
              </li>
            ))}
          </ul>,
          document.body,
        )
      : null,
  }
}

/** Replaces part of the box as typing would, so undo takes it back; false where it can't. */
function typeOver(box: TextBox, from: number, to: number, text: string): boolean {
  if (typeof document.execCommand !== 'function' || document.activeElement !== box) return false
  box.setSelectionRange(from, to)
  return document.execCommand('insertText', false, text)
}

async function optionsFor(
  { headingOf, query }: { headingOf: string | null; query: string },
  { suggestLinks, suggestHeadings }: LinkOffers,
  text: string,
): Promise<Option[]> {
  if (headingOf === null) {
    return (await suggestLinks(query)).map((item) => ({
      key: `${item.space}/${item.path}/${item.alias ?? ''}`,
      label: item.alias ?? item.title,
      detail: item.detail,
      item,
    }))
  }
  const headings = headingOf === '' ? pageHeadings(text, 0) : await suggestHeadings(headingOf)
  return matchingHeadings(headings, query).map(({ text }, i) => ({
    key: `${i}`,
    label: text,
    detail: 'Heading',
    item: null,
  }))
}
