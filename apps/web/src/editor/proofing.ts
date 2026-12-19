// CodeMirror 6 offline spellcheck & grammar extension for Hotsauce Docs.
// Uses crates/proof (proof.wasm in a Web Worker) + Hotsauce's personal & team word lists
// from /api/dictation/words. Underlines spelling (wavy) and grammar (dotted) issues and opens
// a viewport-clamped popover on click/tap with suggestions, Ignore, and Add to word list.

import { type Extension, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'
import { DICTATION_WORDS_CHANGED, dictationApi } from '../api/dictation'
import { copyEpoch } from '../lib/deviceCopy'
import { getProofPrefs, type ProofPrefs, subscribeProofPrefs } from '../lib/proof/prefs'
import type { ProofIssue, ProofLang } from '../lib/proof/proofWasm'
import { extractMarkdownProse } from './markdownProse'

export interface ProofingOptions {
  /** Optional toast callback when a word is added to the user's word list. */
  onNotify?: ((message: string) => void) | undefined
  /** Optional error callback if saving a word to the server fails. */
  onError?: ((message: string) => void) | undefined
}

const setProofIssues = StateEffect.define<ProofIssue[]>()

function buildDecorations(issues: ProofIssue[], docLen: number): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  const sorted = [...issues].sort((a, b) => a.start - b.start || a.end - b.end)
  let lastEnd = 0
  for (const issue of sorted) {
    const from = Math.max(0, Math.min(issue.start, docLen))
    const to = Math.max(from, Math.min(issue.end, docLen))
    if (to <= from || from < lastEnd) continue
    builder.add(
      from,
      to,
      Decoration.mark({
        class: issue.kind === 'spelling' ? 'cm-proof-spelling' : 'cm-proof-grammar',
        attributes: {
          'data-proof-kind': issue.kind,
          'data-proof-word': issue.word,
        },
      }),
    )
    lastEnd = to
  }
  return builder.finish()
}

interface ProofFieldState {
  issues: ProofIssue[]
  decorations: DecorationSet
}

export const proofField = StateField.define<ProofFieldState>({
  create: () => ({ issues: [], decorations: Decoration.none }),
  update(value, tr) {
    // Clear synchronously inside state update when switching to read-only (avoids re-entrant dispatch).
    if (!tr.state.facet(EditorView.editable)) {
      if (value.issues.length === 0) return value
      return { issues: [], decorations: Decoration.none }
    }
    for (const effect of tr.effects) {
      if (effect.is(setProofIssues)) {
        return {
          issues: effect.value,
          decorations: buildDecorations(effect.value, tr.state.doc.length),
        }
      }
    }
    if (!tr.docChanged || value.issues.length === 0) return value
    const nextIssues: ProofIssue[] = []
    for (const issue of value.issues) {
      // Drop any issue touched by the user's edit so underlines vanish immediately while retyping.
      let touched = false
      tr.changes.iterChangedRanges((fromA, toA) => {
        if (fromA <= issue.end && toA >= issue.start) touched = true
      })
      if (touched) continue
      const start = tr.changes.mapPos(issue.start, 1)
      const end = tr.changes.mapPos(issue.end, -1)
      if (end > start) {
        nextIssues.push({ ...issue, start, end })
      }
    }
    return {
      issues: nextIssues,
      decorations: buildDecorations(nextIssues, tr.state.doc.length),
    }
  },
  provide: (field) => EditorView.decorations.from(field, (s) => s.decorations),
})

// Share dismissals across editors until the member signs out or switches accounts.
// A late save can only update the session that started it.
function newSession() {
  return {
    epoch: copyEpoch(),
    localAddedWords: new Set<string>(),
    ignoredSpelling: new Set<string>(),
    ignoredGrammar: new Set<string>(),
  }
}

let session = newSession()

export function resetProofWordCache(): void {
  session = newSession()
}

function currentSession() {
  if (session.epoch !== copyEpoch()) resetProofWordCache()
  return session
}

function mergedWords(fromServer: string[] | null, localAddedWords: Set<string>): string[] {
  if (!fromServer && localAddedWords.size === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const w of [...(fromServer ?? []), ...localAddedWords]) {
    const key = w.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(w.trim())
  }
  return out
}

function normWord(word: string): string {
  return word.trim().replaceAll('’', "'").toLowerCase()
}

function grammarKey(issue: Pick<ProofIssue, 'word' | 'message'>, context: string): string {
  return `${issue.message}::${issue.word}::${context}`
}

function contextAround(docText: string, start: number, end: number): string {
  const from = Math.max(0, start - 16)
  const to = Math.min(docText.length, end + 16)
  return docText.slice(from, to)
}

function isDismissedSpelling(word: string, dismissed: string): boolean {
  const a = normWord(word)
  const b = normWord(dismissed)
  if (a === b || a === `${b}'s`) return true
  // Parity with crates/proof: accept simple -s plural for base length >= 3.
  if (b.length >= 3 && a === `${b}s`) return true
  return false
}

/**
 * Floating popover anchored to a clicked/tapped underlined word, clamped to visualViewport
 * bounds so it stays visible above iOS virtual keyboards and never clips inside scroll containers.
 */
class ProofPopover {
  private el: HTMLDivElement | null = null
  private activeIssue: ProofIssue | null = null
  private requestId = 0
  private onOutside: ((e: Event) => void) | null = null
  private onKey: ((e: KeyboardEvent) => void) | null = null
  private onReposition: (() => void) | null = null

  constructor(
    private readonly view: EditorView,
    private readonly callbacks: {
      getLang: () => ProofLang
      onIgnore: (issue: ProofIssue) => void
      onAddWord: (word: string) => void
    },
  ) {}

  contains(target: EventTarget | null): boolean {
    return Boolean(this.el && target instanceof Node && this.el.contains(target))
  }

  open(issue: ProofIssue): void {
    this.close()
    this.activeIssue = issue
    const req = ++this.requestId

    if (!this.view.coordsAtPos(issue.start)) return

    const pop = document.createElement('div')
    pop.className = 'cm-proof-popover'
    pop.setAttribute('role', 'dialog')
    pop.setAttribute(
      'aria-label',
      issue.kind === 'spelling' ? 'Spelling suggestion' : 'Grammar suggestion',
    )
    pop.setAttribute('data-testid', 'proof-popover')
    pop.setAttribute('data-proof-kind', issue.kind)

    const header = document.createElement('div')
    header.className = 'cm-proof-popover-header'
    const badge = document.createElement('span')
    badge.className =
      issue.kind === 'spelling'
        ? 'cm-proof-badge cm-proof-badge-spelling'
        : 'cm-proof-badge cm-proof-badge-grammar'
    badge.textContent = issue.kind === 'spelling' ? 'Spelling' : 'Grammar'
    const msg = document.createElement('span')
    msg.className = 'cm-proof-popover-msg'
    msg.textContent = issue.message
    header.append(badge, msg)
    pop.append(header)

    const list = document.createElement('div')
    list.className = 'cm-proof-popover-suggestions'
    list.setAttribute('data-testid', 'proof-suggestions')
    pop.append(list)

    const renderSuggestions = (suggestions: string[]) => {
      list.textContent = ''
      if (suggestions.length === 0) {
        const empty = document.createElement('span')
        empty.className = 'cm-proof-popover-empty'
        empty.textContent = 'No suggestions'
        list.append(empty)
        return
      }
      for (const s of suggestions) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'cm-proof-suggestion-btn'
        btn.setAttribute('data-testid', 'proof-suggestion')
        btn.textContent = s === ' ' ? 'Single space' : s
        btn.addEventListener('mousedown', (e) => e.preventDefault())
        btn.addEventListener('click', () => {
          this.applyFix(s)
        })
        list.append(btn)
      }
    }

    if (issue.kind === 'grammar' || issue.suggestions.length > 0) {
      renderSuggestions(issue.suggestions)
    } else {
      const loading = document.createElement('span')
      loading.className = 'cm-proof-popover-empty'
      loading.textContent = 'Looking up suggestions…'
      list.append(loading)
      void import('../lib/proof/proofWasm')
        .then(({ suggestProof }) => suggestProof(issue.word, this.callbacks.getLang(), 5))
        .then(
          (suggestions) => {
            if (req !== this.requestId || !this.el) return
            renderSuggestions(suggestions)
            this.reposition()
          },
          () => {
            if (req !== this.requestId || !this.el) return
            renderSuggestions([])
          },
        )
    }

    const actions = document.createElement('div')
    actions.className = 'cm-proof-popover-actions'

    const ignoreBtn = document.createElement('button')
    ignoreBtn.type = 'button'
    ignoreBtn.className = 'cm-proof-action-btn'
    ignoreBtn.setAttribute('data-testid', 'proof-ignore')
    ignoreBtn.textContent = 'Ignore'
    ignoreBtn.addEventListener('mousedown', (e) => e.preventDefault())
    ignoreBtn.addEventListener('click', () => {
      this.close()
      this.callbacks.onIgnore(issue)
    })
    actions.append(ignoreBtn)

    if (issue.kind === 'spelling') {
      const addBtn = document.createElement('button')
      addBtn.type = 'button'
      addBtn.className = 'cm-proof-action-btn cm-proof-action-primary'
      addBtn.setAttribute('data-testid', 'proof-add-word')
      addBtn.textContent = 'Add to word list'
      addBtn.addEventListener('mousedown', (e) => e.preventDefault())
      addBtn.addEventListener('click', () => {
        const word = issue.word
        this.close()
        this.callbacks.onAddWord(word)
      })
      actions.append(addBtn)
    }

    pop.append(actions)
    document.body.append(pop)
    this.el = pop
    this.reposition()

    this.onOutside = (e: Event) => {
      if (this.el && e.target instanceof Node && !this.el.contains(e.target)) {
        this.close()
      }
    }
    this.onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.close()
    }
    this.onReposition = () => this.reposition()

    window.setTimeout(() => {
      if (!this.el) return
      if (this.onOutside) document.addEventListener('pointerdown', this.onOutside, true)
      if (this.onKey) document.addEventListener('keydown', this.onKey, true)
      if (this.onReposition) {
        this.view.scrollDOM.addEventListener('scroll', this.onReposition, { passive: true })
        window.visualViewport?.addEventListener('resize', this.onReposition)
        window.visualViewport?.addEventListener('scroll', this.onReposition)
      }
    }, 0)
  }

  private reposition(): void {
    const pop = this.el
    const issue = this.activeIssue
    if (!pop || !issue) return
    const coords = this.view.coordsAtPos(Math.min(issue.start, this.view.state.doc.length))
    if (!coords) {
      this.close()
      return
    }
    const pad = 8
    const vv = window.visualViewport
    const vpLeft = vv?.offsetLeft ?? 0
    const vpTop = vv?.offsetTop ?? 0
    const vpWidth = vv?.width ?? window.innerWidth
    const vpHeight = vv?.height ?? window.innerHeight

    // Close if the underlined word has scrolled completely outside the visible viewport.
    if (coords.bottom < vpTop || coords.top > vpTop + vpHeight) {
      this.close()
      return
    }

    // Set maxWidth BEFORE measuring so wrapped height is accurate on narrow phones.
    pop.style.maxWidth = `${Math.max(200, Math.round(vpWidth - pad * 2))}px`
    const rect = pop.getBoundingClientRect()
    const width = Math.min(rect.width || 260, vpWidth - pad * 2)
    const height = rect.height || 120
    const left = Math.max(vpLeft + pad, Math.min(coords.left, vpLeft + vpWidth - width - pad))
    const fitsBelow = coords.bottom + 6 + height <= vpTop + vpHeight - pad
    const top = fitsBelow ? coords.bottom + 6 : Math.max(vpTop + pad, coords.top - height - 6)
    pop.style.left = `${Math.round(left)}px`
    pop.style.top = `${Math.round(top)}px`
  }

  private applyFix(replacement: string): void {
    const issue = this.activeIssue
    this.close()
    if (!issue) return
    if (!this.view.state.facet(EditorView.editable)) return
    const len = this.view.state.doc.length
    const from = Math.max(0, Math.min(issue.start, len))
    const to = Math.max(from, Math.min(issue.end, len))
    if (this.view.state.doc.sliceString(from, to) !== issue.word) return
    this.view.dispatch({
      changes: { from, to, insert: replacement },
      selection: { anchor: from + replacement.length },
    })
    this.view.focus()
  }

  close(): void {
    this.requestId++
    this.activeIssue = null
    if (this.onOutside) document.removeEventListener('pointerdown', this.onOutside, true)
    if (this.onKey) document.removeEventListener('keydown', this.onKey, true)
    if (this.onReposition) {
      this.view.scrollDOM.removeEventListener('scroll', this.onReposition)
      window.visualViewport?.removeEventListener('resize', this.onReposition)
      window.visualViewport?.removeEventListener('scroll', this.onReposition)
    }
    this.onOutside = null
    this.onKey = null
    this.onReposition = null
    if (this.el) {
      this.el.remove()
      this.el = null
    }
  }
}

export function proofingExtension(options: ProofingOptions = {}): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      private prefs: ProofPrefs = getProofPrefs()
      private timer: number | null = null
      private runId = 0
      private destroyed = false
      private unsubPrefs: () => void
      private onWordsUpdated: () => void
      private popover: ProofPopover
      private engineFailed = false
      private session = currentSession()
      private words: Promise<string[] | null> | null = null

      constructor(private readonly view: EditorView) {
        this.popover = new ProofPopover(view, {
          getLang: () => this.prefs.lang,
          onIgnore: (issue) => this.ignoreIssue(issue),
          onAddWord: (word) => this.addUserWord(word),
        })
        this.unsubPrefs = subscribeProofPrefs((next) => {
          this.prefs = next
          this.popover.close()
          this.cancelPending()
          // Recompute CodeMirror's content attributes even when there were no issues.
          this.view.dispatch({ effects: setProofIssues.of([]) })
          if (next.enabled) this.schedule(50)
        })
        this.onWordsUpdated = () => {
          this.words = null
          if (this.prefs.enabled && !this.destroyed) this.schedule(50)
        }
        window.addEventListener(DICTATION_WORDS_CHANGED, this.onWordsUpdated)
        window.addEventListener('online', this.onWordsUpdated)
        window.addEventListener('focus', this.onWordsUpdated)
        if (this.prefs.enabled && this.view.state.facet(EditorView.editable)) {
          this.schedule(180)
        }
      }

      get nativeSpellcheck(): boolean {
        return (
          !this.prefs.enabled || this.engineFailed || !this.view.state.facet(EditorView.editable)
        )
      }

      // Cache per editor, not per page. An old request must never replace a newer list.
      private async loadWords(): Promise<string[]> {
        this.words ??= dictationApi
          .words()
          .then(({ mine, team }) => [...team, ...mine])
          .catch(() => null)
        const request = this.words
        const words = await request
        if (words === null && request === this.words) this.words = null
        return mergedWords(words, this.session.localAddedWords)
      }

      private cancelPending(): void {
        this.runId++
        if (this.timer !== null) {
          window.clearTimeout(this.timer)
          this.timer = null
        }
      }

      private dismissSpellingLocally(word: string): void {
        const current = this.view.state.field(proofField).issues
        const filtered = current.filter(
          (i) => i.kind !== 'spelling' || !isDismissedSpelling(i.word, word),
        )
        if (filtered.length !== current.length) {
          this.view.dispatch({ effects: setProofIssues.of(filtered) })
        }
      }

      private ignoreIssue(issue: ProofIssue): void {
        if (issue.kind === 'spelling') {
          this.session.ignoredSpelling.add(normWord(issue.word))
          this.dismissSpellingLocally(issue.word)
          return
        }
        const docText = this.view.state.doc.toString()
        const key = grammarKey(issue, contextAround(docText, issue.start, issue.end))
        this.session.ignoredGrammar.add(key)
        const current = this.view.state.field(proofField).issues
        const filtered = current.filter(
          (i) => !(i.kind === 'grammar' && i.start === issue.start && i.end === issue.end),
        )
        if (filtered.length !== current.length) {
          this.view.dispatch({ effects: setProofIssues.of(filtered) })
        }
      }

      private addUserWord(word: string): void {
        const clean = word.trim()
        if (!clean) return
        const { localAddedWords } = this.session
        localAddedWords.add(clean)
        window.dispatchEvent(new Event(DICTATION_WORDS_CHANGED))
        this.dismissSpellingLocally(clean)
        void dictationApi.addWords('mine', [clean]).then(
          () => {
            localAddedWords.delete(clean)
            options.onNotify?.(`Added “${clean}” to your word list.`)
          },
          (err: unknown) => {
            options.onError?.(
              err instanceof Error ? err.message : `Couldn’t save “${clean}” to your word list.`,
            )
          },
        )
      }

      handleClick(event: MouseEvent): boolean {
        if (!this.prefs.enabled || !this.view.state.facet(EditorView.editable)) return false
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        ) {
          return false
        }
        // Do not hijack drag-selections or double-click word selections.
        if (!this.view.state.selection.main.empty) return false

        const issues = this.view.state.field(proofField).issues
        if (issues.length === 0) return false

        // Prefer the caret position CodeMirror placed on mousedown (survives livePreview layout shifts
        // when revealing `## `, `**`, or `[` on click), falling back to click coordinates.
        const head = this.view.state.selection.main.head
        const coordPos = this.view.posAtCoords({ x: event.clientX, y: event.clientY })
        const clickedProofSpan =
          event.target instanceof Element && event.target.closest('[data-proof-kind]') !== null

        let hit: ProofIssue | undefined
        if (clickedProofSpan && coordPos !== null) {
          hit = issues.find((i) => coordPos >= i.start && coordPos <= i.end)
        }
        if (!hit) {
          hit = issues.find((i) => head >= i.start && head <= i.end)
        }
        if (!hit) return false
        this.popover.open(hit)
        return false
      }

      update(update: ViewUpdate): void {
        if (update.docChanged) {
          this.popover.close()
        }
        if (update.focusChanged && !update.view.hasFocus) {
          if (!this.popover.contains(document.activeElement)) {
            this.popover.close()
          }
        }
        const editable = update.state.facet(EditorView.editable)
        if (editable !== update.startState.facet(EditorView.editable)) {
          if (!editable) {
            // proofField.update() clears decorations synchronously; never call view.dispatch() here.
            this.popover.close()
            this.cancelPending()
            return
          }
          if (this.prefs.enabled) this.schedule(100)
        }
        if (update.docChanged && this.prefs.enabled && editable) {
          this.schedule(350)
        }
      }

      private schedule(delayMs: number): void {
        // Invalidate pending checks as soon as an edit or dictionary change is scheduled.
        this.cancelPending()
        this.timer = window.setTimeout(() => {
          this.timer = null
          void this.runCheck()
        }, delayMs)
      }

      private async runCheck(): Promise<void> {
        if (this.destroyed || !this.prefs.enabled) return
        if (!this.view.state.facet(EditorView.editable)) return
        const active = currentSession()
        if (active !== this.session) {
          this.session = active
          this.words = null
        }
        const id = ++this.runId
        const docText = this.view.state.doc.toString()
        const segments = extractMarkdownProse(docText)
        if (segments.length === 0) {
          if (id === this.runId && !this.destroyed) {
            this.view.dispatch({ effects: setProofIssues.of([]) })
          }
          return
        }
        try {
          const [userWords, { checkProof }] = await Promise.all([
            this.loadWords(),
            import('../lib/proof/proofWasm'),
          ])
          if (id !== this.runId || this.destroyed || active !== currentSession()) return
          const ignoreWords = [...this.session.ignoredSpelling]
          const rawIssues = await checkProof({
            lang: this.prefs.lang,
            grammar: true,
            userWords,
            ignoreWords,
            segments,
          })
          if (id !== this.runId || this.destroyed || active !== currentSession()) return
          if (!this.view.state.facet(EditorView.editable)) return
          if (this.view.state.doc.toString() !== docText) return
          this.engineFailed = false
          // Ignore can be clicked after the worker takes its snapshot.
          const recentIgnores = [...this.session.ignoredSpelling].slice(ignoreWords.length)
          const issues = rawIssues.filter((issue) => {
            if (issue.kind === 'spelling') {
              return !recentIgnores.some((word) => isDismissedSpelling(issue.word, word))
            }
            if (this.session.ignoredGrammar.size === 0) return true
            return !this.session.ignoredGrammar.has(
              grammarKey(issue, contextAround(docText, issue.start, issue.end)),
            )
          })
          this.view.dispatch({ effects: setProofIssues.of(issues) })
        } catch {
          if (id !== this.runId || this.destroyed) return
          this.engineFailed = true
          this.popover.close()
          this.view.dispatch({ effects: setProofIssues.of([]) })
        }
      }

      destroy(): void {
        this.destroyed = true
        this.unsubPrefs()
        window.removeEventListener(DICTATION_WORDS_CHANGED, this.onWordsUpdated)
        window.removeEventListener('online', this.onWordsUpdated)
        window.removeEventListener('focus', this.onWordsUpdated)
        this.popover.close()
        this.cancelPending()
      }
    },
    {
      eventHandlers: {
        click(event) {
          return this.handleClick(event)
        },
      },
    },
  )

  return [
    proofField,
    plugin,
    EditorView.contentAttributes.of((view) => ({
      spellcheck: String(view.plugin(plugin)?.nativeSpellcheck ?? true),
    })),
  ]
}
