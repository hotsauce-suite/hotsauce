import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dictationApi } from '../api/dictation'
import { setProofEnabled, setProofLang } from '../lib/proof/prefs'
import { proofField, proofingExtension, resetProofWordCache } from './proofing'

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
})
