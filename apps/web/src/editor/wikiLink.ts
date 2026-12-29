// Typing `[[` (docs/PLAN-double-bracket-links.md): offers what can be linked, closes the brackets,
// and wraps a selection. The brackets stay in the text, as in Obsidian.

import {
  type Completion,
  type CompletionContext,
  type CompletionSource,
  startCompletion,
} from '@codemirror/autocomplete'
import { type Extension, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { type LinkSuggestion, wikiLinkFor } from '@hotsauce/format'

/** Something to offer, with the line that tells it from others of the same name. */
export interface OfferedLink extends LinkSuggestion {
  detail: string
}

export interface WikiLinkServices {
  suggestLinks: (query: string) => Promise<OfferedLink[]>
  /** Asked before a picked link is written; false leaves the text as typed. */
  allowLink?: ((item: LinkSuggestion) => boolean | Promise<boolean>) | undefined
}

const inTableRow = (before: string) => /^\s*(?:>\s*)*\|/.test(before)

export function wikiLinkSource({ suggestLinks, allowLink }: WikiLinkServices): CompletionSource {
  return async (context: CompletionContext) => {
    // After a `|` the member is writing the link's own words, and after a `#` a heading.
    const match = context.matchBefore(/\[\[[^[\]\n|#]*$/)
    if (!match) return null
    const offered = await suggestLinks(match.text.slice(2))
    if (context.aborted) return null
    const options = offered.map(
      (item): Completion => ({
        label: item.alias ?? item.title,
        detail: item.detail,
        type: 'text',
        apply: (view, _completion, from, to) => {
          const start = from - 2
          const line = view.state.doc.lineAt(start)
          // Inside a link that is already closed, the whole of it is replaced; its heading and its
          // own words stay.
          const rest = /^[^[\]#|\\]*(#[^[\]|\\]*)?(?:\\?\|([^[\]]*))?\]\]/.exec(
            view.state.sliceDoc(to, line.to),
          )
          const end = to + (rest?.[0].length ?? 0)
          const typed = view.state.sliceDoc(start, end)
          const table = inTableRow(view.state.sliceDoc(line.from, start))
          const insert = wikiLinkFor(
            item.target + (rest?.[1]?.trimEnd() ?? ''),
            rest?.[2]?.trim() || (item.alias ?? item.title),
            table,
          )
          const write = () => {
            // The text may have changed while the member was asked.
            if (view.state.sliceDoc(start, end) !== typed) return
            view.dispatch({
              changes: { from: start, to: end, insert },
              selection: { anchor: start + insert.length },
              userEvent: 'input.complete',
            })
          }
          const allowed = allowLink?.(item) ?? true
          if (typeof allowed === 'boolean') {
            if (allowed) write()
          } else {
            void allowed.then((yes) => {
              if (yes) write()
              view.focus()
            })
          }
        },
      }),
    )
    return { from: match.from + 2, options, filter: false }
  }
}

/** Typing the second `[` closes the brackets; with words selected, `[[` goes around them. */
export function wikiLinkBrackets(): Extension {
  const typing = EditorView.inputHandler.of((view, from, to, text) => {
    if (view.state.readOnly || view.composing || view.state.selection.ranges.length > 1) {
      return false
    }
    const { doc } = view.state
    const around = (start: number, end: number) => doc.sliceString(Math.max(0, start), end)
    if (text === '[' && from < to) {
      const words = doc.sliceString(from, to)
      if (/[[\]\n|#]/.test(words) || words.trim() === '') return false
      const wrapped = around(from - 1, from) === '[' && around(to, to + 1) === ']'
      view.dispatch({
        changes: [
          { from, insert: '[' },
          { from: to, insert: ']' },
        ],
        // One bracket keeps the words selected for the next; two are a link.
        selection: wrapped ? { anchor: to + 1 } : { anchor: from + 1, head: to + 1 },
        userEvent: 'input.type',
      })
      if (wrapped) startCompletion(view)
      return true
    }
    if (from !== to) return false
    if (text === '[') {
      if (around(from - 1, from) !== '[' || around(from - 2, from - 1) === '[') return false
      // Before a word the member is putting brackets around it by hand.
      if (/[\p{L}\p{N}[\]]/u.test(around(from, from + 1))) return false
      view.dispatch({
        changes: { from, insert: '[]]' },
        selection: { anchor: from + 1 },
        userEvent: 'input.type',
      })
      return true
    }
    if (text === ']' && around(from, from + 1) === ']') {
      const line = doc.lineAt(from)
      // Type over the brackets that were closed for them.
      if (/\[\[[^[\]]*\]?$/.test(doc.sliceString(line.from, from))) {
        view.dispatch({ selection: { anchor: from + 1 }, userEvent: 'input.type' })
        return true
      }
    }
    return false
  })
  return [typing, Prec.high(keymap.of([{ key: 'Enter', run: leaveLink }]))]
}

/** Enter at the end of a hand-typed name keeps it as the link, rather than breaking it in two. */
function leaveLink(view: EditorView): boolean {
  const { main } = view.state.selection
  const line = view.state.doc.lineAt(main.head)
  const at = main.head - line.from
  if (!main.empty || line.text.slice(at, at + 2) !== ']]') return false
  if (!/\[\[[^[\]]*[^[\]\s][^[\]]*$/.test(line.text.slice(0, at))) return false
  view.dispatch({ selection: { anchor: main.head + 2 }, userEvent: 'select' })
  return true
}
