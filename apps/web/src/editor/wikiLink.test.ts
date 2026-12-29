import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OfferedLink } from '../lib/linkPicking'
import { type WikiLinkServices, wikiLinkBrackets, wikiLinkSource } from './wikiLink'

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

function mount(doc: string, anchor = doc.length, head = anchor) {
  const view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: wikiLinkBrackets() }),
    parent: document.createElement('div'),
  })
  views.push(view)
  return view
}

/** What a keyboard does: the input handlers first, then the plain insert. */
function type(view: EditorView, keys: string) {
  for (const key of keys) {
    const { from, to } = view.state.selection.main
    const insert = () =>
      view.state.update({
        changes: { from, to, insert: key },
        selection: { anchor: from + 1 },
        userEvent: 'input.type',
      })
    const handled = view.state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(view, from, to, key, insert))
    if (!handled) view.dispatch(insert())
  }
}

const textAndCursor = (view: EditorView) => {
  const { head } = view.state.selection.main
  const doc = view.state.doc.toString()
  return `${doc.slice(0, head)}^${doc.slice(head)}`
}

const PLAN: OfferedLink = {
  space: 'team',
  path: 'docs/q4-plan.md',
  title: 'Q4 plan',
  kind: 'docs',
  target: 'docs/q4-plan',
  detail: 'Doc',
}
const BEN: OfferedLink = {
  space: '',
  path: 'people/ben@acme.test',
  title: 'Ben Cogan',
  kind: 'person',
  target: 'Ben Cogan',
  detail: 'Person',
}

async function pick(view: EditorView, item: OfferedLink, more: Partial<WikiLinkServices> = {}) {
  const suggestLinks = vi.fn(async () => [item])
  const at = view.state.selection.main.head
  const source = wikiLinkSource({ suggestLinks, ...more })
  const result = await source(new CompletionContext(view.state, at, true))
  const option = result?.options[0]
  if (!result || typeof option?.apply !== 'function') return null
  option.apply(view, option, result.from, at)
  return suggestLinks
}

describe('picking a link', () => {
  it('keeps the brackets, with a path and the name', async () => {
    const view = mount('See [[q4]]', 8)
    expect(await pick(view, PLAN)).toHaveBeenCalledWith('q4')
    expect(textAndCursor(view)).toBe('See [[docs/q4-plan|Q4 plan]]^')
  })

  it('keeps the ! of a page shown in place', async () => {
    const view = mount('')
    type(view, '![[')
    expect(textAndCursor(view)).toBe('![[^]]')
    type(view, 'q4')
    expect(await pick(view, PLAN)).toHaveBeenCalledWith('q4')
    expect(textAndCursor(view)).toBe('![[docs/q4-plan|Q4 plan]]^')
  })

  it('writes only the name for a person, and the alias something was found by', async () => {
    const person = mount('[[be')
    await pick(person, BEN)
    expect(person.state.doc.toString()).toBe('[[Ben Cogan]]')
    const alias = mount('[[bud')
    await pick(alias, { ...PLAN, alias: 'Budget' })
    expect(alias.state.doc.toString()).toBe('[[docs/q4-plan|Budget]]')
  })

  it('escapes the bar in a table row', async () => {
    const view = mount('| a | b |\n| - | - |\n| [[q')
    await pick(view, PLAN)
    expect(view.state.doc.line(3).text).toBe('| [[docs/q4-plan\\|Q4 plan]]')
  })

  it('asks first when it has to, and leaves the text on no', async () => {
    const no = mount('[[q4]]', 4)
    await pick(no, PLAN, { allowLink: async () => false })
    await Promise.resolve()
    expect(no.state.doc.toString()).toBe('[[q4]]')
    const yes = mount('[[q4]]', 4)
    await pick(yes, PLAN, { allowLink: async () => true })
    await vi.waitFor(() => expect(yes.state.doc.toString()).toBe('[[docs/q4-plan|Q4 plan]]'))
  })

  it('offers nothing while the link’s own words are typed', async () => {
    expect(await pick(mount('[[docs/q4-plan|the'), PLAN)).toBeNull()
  })
})

describe('typing brackets', () => {
  it('closes [[ and types over the closing ones', () => {
    const view = mount('See ')
    type(view, '[[')
    expect(textAndCursor(view)).toBe('See [[^]]')
    type(view, 'Q4 plan]]')
    expect(textAndCursor(view)).toBe('See [[Q4 plan]]^')
  })

  it('leaves checkboxes, ordinary links and brackets before a word alone', () => {
    const view = mount('')
    type(view, '- [ ] [a](b)')
    expect(view.state.doc.toString()).toBe('- [ ] [a](b)')
    const before = mount('plan', 0)
    type(before, '[[')
    expect(before.state.doc.toString()).toBe('[[plan')
  })

  it('offers the headings after a #, from the page named or this one', async () => {
    const suggestHeadings = vi.fn(async () => [{ text: 'Goals' }, { text: 'Decisions' }])
    const other = mount('[[Q4 plan#dec]]', 13)
    await pick(other, PLAN, { suggestHeadings })
    expect(suggestHeadings).toHaveBeenCalledWith('Q4 plan')
    expect(textAndCursor(other)).toBe('[[Q4 plan#Decisions]]^')
    const own = mount('# Title\n## Risks\n[[#ri')
    await pick(own, PLAN, { suggestHeadings })
    expect(own.state.doc.line(3).text).toBe('[[#Risks]]')
  })

  it('leaves the link on Enter instead of breaking it in two', () => {
    const view = mount('')
    type(view, '[[Q4 plan')
    const enter = () =>
      runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Enter' }), 'editor')
    expect(enter()).toBe(true)
    expect(textAndCursor(view)).toBe('[[Q4 plan]]^')
    expect(enter()).toBe(false)
  })

  it('goes around selected words', () => {
    const view = mount('Ask Ben Cogan today', 4, 13)
    type(view, '[[')
    expect(textAndCursor(view)).toBe('Ask [[Ben Cogan^]] today')
  })
})
