import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { LinkResolution } from '@hotsauce/format'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mentionsApi } from '../api/mentions'
import { WikiLinks } from '../lib/wikiLinks'
import { type LivePreviewOptions, livePreview } from './livePreview'

const PLAN = { space: 'team', path: 'docs/q4-plan.md', title: 'Q4 plan', kind: 'docs' }

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  vi.restoreAllMocks()
})

function mount(doc: string, more: Partial<LivePreviewOptions> = {}) {
  const resolve = vi
    .spyOn(mentionsApi, 'resolve')
    .mockImplementation(async (_space, links) =>
      links.map(
        (l): LinkResolution =>
          /q4/i.test(l.target) ? { status: 'found', item: PLAN } : { status: 'none' },
      ),
    )
  const openWikiLink = vi.fn<NonNullable<LivePreviewOptions['openWikiLink']>>()
  const parent = document.createElement('div')
  document.body.append(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreview({ wikiLinks: new WikiLinks('team'), openWikiLink, ...more }),
      ],
    }),
    parent,
  })
  views.push(view)
  return { view, openWikiLink, resolve }
}

const linkNamed = (view: EditorView, words: string) =>
  [...view.contentDOM.querySelectorAll('.cm-lp-link')].find((el) => el.textContent === words)

function press(el: Element | undefined, keys: MouseEventInit = {}) {
  el?.dispatchEvent(
    new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...keys }),
  )
  window.dispatchEvent(new MouseEvent('mouseup', { button: 0, ...keys }))
}

describe('double-bracket links in the live preview', () => {
  it('shows their words without the brackets, except on the line being edited', () => {
    const { view } = mount('Intro\n\nSee [[docs/q4-plan|the plan]] and [[Ben]]\n')
    expect(view.contentDOM.textContent).toContain('See the plan and Ben')
    view.focus()
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from } })
    expect(view.contentDOM.textContent).toContain('See [[docs/q4-plan|the plan]] and [[Ben]]')
  })

  it('reads an address inside a link as part of it, not as an email link', () => {
    const { view, openWikiLink } = mount(
      'Intro\n\nAsk [[people/ben@acme.test|Ben]] or amy@acme.test\n',
    )
    const plain = [...view.contentDOM.querySelectorAll('[data-href]')].map((el) => el.textContent)
    expect(plain).toEqual(['amy@acme.test'])
    press(linkNamed(view, 'Ben'))
    expect(openWikiLink.mock.calls[0]?.[0]).toEqual({ target: 'people/ben@acme.test', text: 'Ben' })
  })

  it('fades a name with no page once the server says so, asking about them together', async () => {
    const { view, resolve } = mount('Intro\n\n[[Q4 plan]] or [[New thing]]\n')
    expect(view.contentDOM.querySelector('.cm-lp-link-missing')).toBeNull()
    await vi.waitFor(() => expect(linkNamed(view, 'New thing')).toHaveClass('cm-lp-link-missing'))
    expect(linkNamed(view, 'Q4 plan')).not.toHaveClass('cm-lp-link-missing')
    const asked = resolve.mock.calls.filter(([, links]) =>
      links.some((l) => l.target === 'New thing'),
    )
    expect(asked).toEqual([['team', [{ target: 'Q4 plan' }, { target: 'New thing' }]]])
  })

  it('opens on a click, in a new tab with Cmd or Ctrl', () => {
    const { view, openWikiLink } = mount('Intro\n\nSee [[docs/q4-plan|the plan]]\n')
    press(linkNamed(view, 'the plan'))
    const link = { target: 'docs/q4-plan', text: 'the plan' }
    expect(openWikiLink).toHaveBeenLastCalledWith(link, expect.objectContaining({ newTab: false }))
    press(linkNamed(view, 'the plan'), { metaKey: true })
    expect(openWikiLink).toHaveBeenLastCalledWith(link, expect.objectContaining({ newTab: true }))
  })

  it('can pin which of several a name means, keeping its words', () => {
    const { view, openWikiLink } = mount('Intro\n\nAsk [[Sam]] and [[Ben]]\n')
    press(linkNamed(view, 'Ben'))
    openWikiLink.mock.calls[0]?.[1].pin?.('people/ben@acme.test')
    expect(view.state.doc.line(3).text).toBe('Ask [[Sam]] and [[people/ben@acme.test|Ben]]')
  })

  it('works in a table, where the bar is escaped', () => {
    const { view, openWikiLink } = mount(
      'Intro\n\n| A | B |\n| - | - |\n| [[docs/q4-plan\\|the plan]] | [[Ben]] |\n',
    )
    const table = view.contentDOM.querySelector('.cm-lp-table-widget')
    expect(table?.querySelectorAll('td')[0]?.textContent).toBe('the plan')
    press(linkNamed(view, 'the plan'))
    expect(openWikiLink).toHaveBeenCalledWith(
      { target: 'docs/q4-plan', text: 'the plan' },
      expect.objectContaining({ newTab: false }),
    )
  })

  it('opens at a heading, in this page too', () => {
    const { view, openWikiLink } = mount('Intro\n\nSee [[docs/q4-plan#Goals]] and [[#Risks]]\n')
    press(
      linkNamed(view, 'docs/q4-plan > Goals') ??
        view.contentDOM.querySelector('.cm-lp-link') ??
        undefined,
    )
    expect(openWikiLink.mock.calls[0]?.[0]).toEqual({ target: 'docs/q4-plan', heading: 'Goals' })
    const own = linkNamed(view, 'Risks')
    expect(own?.className).not.toContain('missing')
    press(own)
    expect(openWikiLink.mock.calls[1]?.[0]).toEqual({ target: '', heading: 'Risks' })
  })

  it('leaves code alone', () => {
    const { view } = mount('Intro\n\nType `[[name]]` here\n')
    expect(view.contentDOM.querySelector('.cm-lp-link')).toBeNull()
  })
})
