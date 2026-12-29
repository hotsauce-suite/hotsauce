import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { livePreview } from './livePreview'

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

function mount(doc: string) {
  const unmount = vi.fn()
  const mountEmbed = vi.fn((link: { target: string }, host: HTMLElement) => {
    host.textContent = `(${link.target})`
    return unmount
  })
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), livePreview({ mountEmbed })],
    }),
    parent: document.body.appendChild(document.createElement('div')),
  })
  views.push(view)
  const shown = () => [...view.dom.querySelectorAll('.cm-lp-embed > div')].map((e) => e.textContent)
  return { view, mountEmbed, unmount, shown }
}

describe('an embed in the live preview', () => {
  it('stands in for its line, and not beside words or in code', () => {
    const { mountEmbed, shown } = mount(
      'Intro\n\n![[Plan#Costs]]\n\nSee ![[Other]]\n\n```\n![[Code]]\n```\n',
    )
    expect(shown()).toEqual(['(Plan)'])
    expect(mountEmbed.mock.calls[0]?.[0]).toEqual({ target: 'Plan', heading: 'Costs' })
  })

  it('shows its source while the cursor is on it', () => {
    const { view, unmount, shown } = mount('Intro\n\n![[Plan]]\n')
    view.focus()
    view.dispatch({ selection: { anchor: view.state.doc.line(3).to } })
    expect(shown()).toEqual([])
    expect(unmount).toHaveBeenCalledOnce()
    expect(view.contentDOM.textContent).toContain('![[Plan]]')
  })

  it('keeps up with edits around it, without drawing it again', () => {
    const { view, mountEmbed, shown } = mount('Intro\n\n![[Plan]]\n\nEnd\n')
    view.dispatch({ changes: { from: 0, insert: 'More\n' } })
    expect(shown()).toEqual(['(Plan)'])
    expect(mountEmbed).toHaveBeenCalledOnce()
    const end = view.state.doc.length
    view.dispatch({ changes: { from: end, insert: '![[Next]]\n\n' } })
    expect(shown()).toEqual(['(Plan)', '(Next)'])
    const line = view.state.doc.line(4)
    view.dispatch({ changes: { from: line.from, to: line.to, insert: 'gone' } })
    expect(shown()).toEqual(['(Next)'])
  })
})
