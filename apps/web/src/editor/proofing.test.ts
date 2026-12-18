import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dictationApi } from '../api/dictation'
import { setCopyOwner } from '../lib/deviceCopy'
import { setProofEnabled, setProofLang } from '../lib/proof/prefs'
import * as engine from '../lib/proof/proofWasm'
import { proofField, proofingExtension, resetProofWordCache } from './proofing'
import { editorExtensions } from './setup'

describe('proofingExtension', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resetProofWordCache()
    setProofEnabled(true)
    setProofLang('en-US')
    document.body.innerHTML = ''
  })

  it('underlines spelling and grammar issues, skips code & team words, clears safely on readOnly switch, and honors toggles', async () => {
    vi.spyOn(dictationApi, 'words').mockResolvedValue({
      mine: ['HavenReady'],
      team: ['Hotsauce'],
    })

    const editable = new Compartment()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Hotsauce and HavenReady wrote a apple documnt with `blargle_code`.',
        extensions: [editable.of(EditorView.editable.of(true)), proofingExtension()],
      }),
      parent: host,
    })

    try {
      await vi.waitFor(
        () => {
          const issues = view.state.field(proofField).issues
          expect(issues.length).toBeGreaterThanOrEqual(2)
        },
        { timeout: 5000 },
      )

      const issues = view.state.field(proofField).issues
      expect(issues.some((i) => i.kind === 'spelling' && i.word === 'documnt')).toBe(true)
      expect(issues.some((i) => i.kind === 'grammar' && i.word === 'a')).toBe(true)
      expect(issues.some((i) => i.word === 'Hotsauce')).toBe(false)
      expect(issues.some((i) => i.word === 'HavenReady')).toBe(false)
      expect(issues.some((i) => i.word === 'blargle_code')).toBe(false)
      expect(view.contentDOM.getAttribute('spellcheck')).toBe('false')

      // Switching to readOnly must synchronously clear decorations without a CM6 re-entrant dispatch crash.
      expect(() => {
        view.dispatch({ effects: editable.reconfigure(EditorView.editable.of(false)) })
      }).not.toThrow()
      expect(view.state.field(proofField).issues).toEqual([])
      expect(view.contentDOM.getAttribute('spellcheck')).toBe('true')

      // Switching back to editable re-runs proofing; turning proofing off clears decorations.
      view.dispatch({ effects: editable.reconfigure(EditorView.editable.of(true)) })
      await vi.waitFor(
        () => {
          expect(view.state.field(proofField).issues.length).toBeGreaterThanOrEqual(2)
        },
        { timeout: 5000 },
      )

      setProofEnabled(false)
      await vi.waitFor(() => {
        expect(view.state.field(proofField).issues).toEqual([])
        expect(view.contentDOM.getAttribute('spellcheck')).toBe('true')
      })
    } finally {
      view.destroy()
    }
  })

  function editor(doc: string) {
    return new EditorView({
      doc,
      parent: document.body,
      extensions: editorExtensions({
        onChange() {},
        upload: async () => '',
        findTargets: async () => [],
        currentPath: () => 'docs/test.md',
        onError() {},
      }),
    })
  }

  it('uses only one checker on mount, engine failure and recovery', async () => {
    const check = vi.spyOn(engine, 'checkProof').mockRejectedValueOnce(new Error('Offline'))
    const view = editor('This documnt.')
    try {
      expect(view.contentDOM.getAttribute('spellcheck')).toBe('false')
      await vi.waitFor(() => expect(view.contentDOM.getAttribute('spellcheck')).toBe('true'))
      expect(check).toHaveBeenCalledOnce()
      window.dispatchEvent(new Event('online'))
      await vi.waitFor(() => expect(view.state.field(proofField).issues.length).toBeGreaterThan(0))
      expect(view.contentDOM.getAttribute('spellcheck')).toBe('false')
    } finally {
      view.destroy()
    }
  })

  it('refreshes open editors after changes to the Dictate word lists', async () => {
    await dictationApi.setWords('mine', ['Zylophoxqnr'])
    const view = editor('The documnt mentions Zylophoxqnr.')
    const names = () => view.state.field(proofField).issues.map((i) => i.word)
    try {
      await vi.waitFor(() => expect(names()).toContain('documnt'))
      expect(names()).not.toContain('Zylophoxqnr')
      await dictationApi.setWords('mine', [])
      await vi.waitFor(() => expect(names()).toContain('Zylophoxqnr'))
      await dictationApi.addWords('team', ['Zylophoxqnr'])
      await vi.waitFor(() => expect(names()).not.toContain('Zylophoxqnr'))
    } finally {
      view.destroy()
    }
  })

  function clickSpellingAction(view: EditorView, action: 'ignore' | 'add-word') {
    view.dispatch({ selection: { anchor: 5 } })
    vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 10, bottom: 20, left: 25, right: 30 })
    vi.spyOn(view, 'posAtCoords').mockReturnValue(5)
    view.contentDOM.querySelector<HTMLElement>('[data-proof-word="documnt"]')?.click()
    document.querySelector<HTMLElement>(`[data-testid=proof-${action}]`)?.click()
  }

  it('keeps a failed Add for this session only, even if a different member signs in', async () => {
    vi.spyOn(dictationApi, 'addWords').mockRejectedValue(new Error('Offline'))
    vi.spyOn(dictationApi, 'words').mockResolvedValue({ mine: [], team: [] })
    setCopyOwner('one')
    const doc = 'The documnt has a typoo.'
    let view = editor(doc)
    const names = () => view.state.field(proofField).issues.map((issue) => issue.word)
    try {
      await vi.waitFor(() => expect(names()).toContain('documnt'))
      clickSpellingAction(view, 'add-word')
      expect(names()).not.toContain('documnt')
      view.destroy()
      view = editor(doc)
      await vi.waitFor(() => expect(names()).toContain('typoo'))
      expect(names()).not.toContain('documnt')
      view.destroy()
      setCopyOwner('two')
      view = editor(doc)
      await vi.waitFor(() => expect(names()).toContain('typoo'))
      expect(names()).toContain('documnt')
    } finally {
      view.destroy()
      setCopyOwner(null)
    }
  })

  it('honors Ignore while the next check is in flight', async () => {
    const view = editor('The documnt is here.')
    const issues = () => view.state.field(proofField).issues
    try {
      await vi.waitFor(() => expect(issues().some((i) => i.word === 'documnt')).toBe(true))
      const previous = issues()
      let finish: (() => void) | undefined
      vi.spyOn(engine, 'checkProof').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(previous)
          }),
      )
      view.dispatch({ changes: { from: view.state.doc.length, insert: ' ' } })
      await vi.waitFor(() => expect(finish).toBeDefined())
      clickSpellingAction(view, 'ignore')
      expect(issues()).toEqual([])
      finish?.()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(issues()).toEqual([])
    } finally {
      view.destroy()
    }
  })
})
