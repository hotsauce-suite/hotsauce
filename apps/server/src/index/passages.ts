import { createHash } from 'node:crypto'
import { chunkMarkdown } from '@hotsauce/format'
import type { FileKind } from './extract.js'

/** One piece of a file that search by meaning embeds (docs/PLAN-search-by-meaning.md R1). */
export interface Passage {
  /** The file's title and the heading the passage sits under, embedded with it. */
  context: string
  /** The passage itself: what a meaning match shows as its snippet. */
  text: string
  /** Of context and text together: two passages with the same hash share one vector. */
  hash: string
}

/**
 * Kinds whose text is worth finding by meaning. Comments are left out as in word search; tables,
 * signing envelopes, forms and answers are data rather than prose.
 */
export const MEANING_KINDS: ReadonlySet<FileKind> = new Set<FileKind>([
  'docs',
  'meeting',
  'transcript',
  'task',
  'note',
  'board',
  'person',
  'file',
  'page',
  'link',
  'checkin',
  'other',
])

// Changing how passages are cut needs a migration that empties file_passages and sync_state:
// passages are only rewritten when their file changes.
// About 200 tokens: what the model reads at its best speed, and a snippet's worth of text.
export const PASSAGE_CHARS = 900
// A long PDF or transcript is found by its first 200 passages (180,000 characters).
export const MAX_PASSAGES = 200

/** The passages of one file, in order; none for a kind left out. */
export function passagesOf(kind: FileKind, title: string, body: string): Passage[] {
  if (!MEANING_KINDS.has(kind)) return []
  const passages = chunkMarkdown(body, PASSAGE_CHARS)
    // A section starts with its heading line, which the context already carries.
    .map((chunk) => ({ ...chunk, text: chunk.text.replace(LEADING_HEADING, '').trim() }))
    .filter((chunk) => chunk.text !== '')
    .slice(0, MAX_PASSAGES)
    .map((chunk) => {
      // The file's own H1 is usually its title: "Plan > Plan > Budget" reads "Plan > Budget".
      const heading =
        chunk.heading === null || chunk.heading === title
          ? null
          : chunk.heading.startsWith(`${title} > `)
            ? chunk.heading.slice(title.length + 3)
            : chunk.heading
      return passage(heading ? `${title} > ${heading}` : title, chunk.text)
    })
  // A file with a title and no body (a task, say) is still found by its title.
  if (passages.length === 0 && title.trim() !== '') return [passage(title.trim(), '')]
  return passages
}

const LEADING_HEADING = /^ {0,3}#{1,6}(?:[ \t][^\n]*)?(?:\n|$)/

function passage(context: string, text: string): Passage {
  const hash = createHash('sha1').update(context).update('\0').update(text).digest('hex')
  return { context, text, hash }
}

/** What the model reads for a passage: its context, then the text. */
export function embeddingInput(p: Pick<Passage, 'context' | 'text'>): string {
  return p.text === '' ? p.context : `${p.context}\n\n${p.text}`
}
