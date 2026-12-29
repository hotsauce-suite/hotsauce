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
import { type LinkSuggestion, pageHeadings } from '@hotsauce/format'
import {
  type Edit,
  matchingHeadings,
  type OfferedLink,
  pickHeading,
  pickItem,
  typedLink,
} from '../lib/linkPicking'

export interface WikiLinkServices {
  suggestLinks: (query: string) => Promise<OfferedLink[]>
  /** The headings of the page a link names, for what is typed after its `#`. */
  suggestHeadings?: ((target: string) => Promise<Array<{ text: string }>>) | undefined
  /** Asked before a picked link is written; false leaves the text as typed. */
  allowLink?: ((item: LinkSuggestion) => boolean | Promise<boolean>) | undefined
}

export function wikiLinkSource(services: WikiLinkServices): CompletionSource {
  const { suggestLinks, suggestHeadings, allowLink } = services
  return async (context: CompletionContext) => {
    const line = context.state.doc.lineAt(context.pos)
    // After a `|` the member is writing the link's own words.
    const typed = typedLink(line.text, context.pos - line.from)
    if (!typed) return null
    const from = line.from + typed.at

    /** Writes a change worked out on the line as it is when the member picks. */
    const write = (view: EditorView, to: number, editOf: (line: string, caret: number) => Edit) => {
      const now = view.state.doc.lineAt(from)
      const edit = editOf(now.text, to - now.from)
      const start = now.from + edit.from
      view.dispatch({
        changes: { from: start, to: now.from + edit.to, insert: edit.insert },
        selection: { anchor: start + edit.insert.length },
        userEvent: 'input.complete',
      })
    }

    if (typed.headingOf !== null) {
      const headings =
        typed.headingOf === ''
          ? pageHeadings(context.state.doc.toString())
          : ((await suggestHeadings?.(typed.headingOf)) ?? [])
      if (context.aborted) return null
      const options = matchingHeadings(headings, typed.query).map(
        ({ text }): Completion => ({
          label: text,
          detail: 'Heading',
          type: 'text',
          apply: (view, _completion, _from, to) =>
            write(view, to, (line, caret) => pickHeading(line, typed, caret, text)),
        }),
      )
      return options.length > 0 ? { from, options, filter: false } : null
    }

    const offered = await suggestLinks(typed.query)
    if (context.aborted) return null
    const options = offered.map(
      (item): Completion => ({
        label: item.alias ?? item.title,
        detail: item.detail,
        type: 'text',
        apply: (view, _completion, _from, to) => {
          const pick = () => write(view, to, (line, caret) => pickItem(line, typed, caret, item))
          const before = view.state.doc.lineAt(from).text
          const allowed = allowLink?.(item) ?? true
          if (typeof allowed === 'boolean') {
            if (allowed) pick()
            return
          }
          void allowed.then((yes) => {
            // The text may have changed while the member was asked.
            const same = to <= view.state.doc.length && view.state.doc.lineAt(from).text === before
            if (yes && same) pick()
            view.focus()
          })
        },
      }),
    )
    return { from, options, filter: false }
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
