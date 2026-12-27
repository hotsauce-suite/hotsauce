import { autocompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { search, searchKeymap } from '@codemirror/search'
import { Annotation, type Extension, type Text } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { insertLink, setHeading, toggleCheckbox, toggleList, toggleMarker } from './commands'
import { imageUpload } from './imagePaste'
import { type LivePreviewOptions, livePreview } from './livePreview'
import { proofingExtension } from './proofing'
import { type LinkTarget, wikiLinkSource } from './wikiLink'

/** Marks transactions that adopt text from the server, so they don't count as user edits. */
export const remoteChange = Annotation.define<boolean>()

// Colors come from tokens.css so code follows the light/dark theme.
const hotsauceHighlight = HighlightStyle.define([
  {
    tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword],
    color: 'var(--code-keyword)',
  },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--code-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
  {
    tag: [t.comment, t.lineComment, t.blockComment],
    color: 'var(--code-comment)',
    fontStyle: 'italic',
  },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--code-function)' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--code-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--code-property)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--ink-faint)' },
  { tag: t.quote, color: 'var(--ink-soft)' },
  { tag: t.url, color: 'var(--ink-faint)' },
])

export interface EditorServices extends LivePreviewOptions {
  onChange: (text: Text) => void
  upload: (file: File) => Promise<string>
  uploadMany?: ((files: File[]) => Promise<string[]>) | undefined
  findTargets: (query: string) => Promise<LinkTarget[]>
  currentPath: () => string
  onError: (message: string) => void
  onNotify?: ((message: string) => void) | undefined
}

export function editorExtensions(services: EditorServices): Extension[] {
  return [
    history(),
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    syntaxHighlighting(hotsauceHighlight),
    search({ top: true }),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      'data-testid': 'editor-content',
      'aria-label': 'Document text',
      autocapitalize: 'sentences',
    }),
    keymap.of([
      { key: 'Mod-b', run: toggleMarker('**') },
      { key: 'Mod-i', run: toggleMarker('*') },
      { key: 'Mod-k', run: insertLink },
      { key: 'Mod-e', run: toggleMarker('`') },
      { key: 'Shift-Mod-x', run: toggleMarker('~~') },
      { key: 'Alt-Mod-1', run: setHeading(1) },
      { key: 'Alt-Mod-2', run: setHeading(2) },
      { key: 'Alt-Mod-3', run: setHeading(3) },
      { key: 'Alt-Mod-0', run: setHeading(0) },
      { key: 'Shift-Mod-7', run: toggleList('numbered') },
      { key: 'Shift-Mod-8', run: toggleList('bullet') },
      { key: 'Shift-Mod-9', run: toggleList('checklist') },
      { key: 'Mod-Enter', run: toggleCheckbox },
      ...searchKeymap,
      ...historyKeymap,
      ...defaultKeymap,
      indentWithTab,
    ]),
    autocompletion({
      override: [wikiLinkSource(services.findTargets, services.currentPath)],
      icons: false,
    }),
    livePreview(services),
    proofingExtension({ onNotify: services.onNotify, onError: services.onError }),
    imageUpload({
      upload: services.upload,
      uploadMany: services.uploadMany,
      onError: services.onError,
    }),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return
      if (update.transactions.every((tr) => tr.annotation(remoteChange))) return
      services.onChange(update.state.doc)
    }),
  ]
}
