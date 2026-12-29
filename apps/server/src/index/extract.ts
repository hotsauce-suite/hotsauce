import {
  boardSearchText,
  highlightsOf,
  highlightsSearchText,
  isCommentPath,
  plainWikiLinks,
} from '@hotsauce/format'
import { parse as parseYaml } from 'yaml'

/**
 * `meeting` is a note under `meetings/`, `transcript` its `.transcript.md` sibling (ARCHITECTURE
 * §7.1), `task` a file under `tasks/` (§12.1), `note` a file under `notes/` (§14.1), `board` a
 * whiteboard under `boards/` (§15.1), `person` a person's About under `people/` (§17.3),
 * `file` a Hotsauce Files pointer under `files/` (§18.1), `page` a published page's pointer under
 * `pages/` (§20.2), `form` a form under `forms/` and `form-answer` one of its answers beside it
 * (§21.1), `table` a table under `tables/` (§22.1), `link` a saved link under `links/` (§23.1), `checkin` a check-in
 * question under `checkins/` and `checkin-answer` an answer or summary beside it (§24.1),
 * `comment` one comment under `.hearth/comments/<item id>/` (§27.1),
 * `envelope` a document sent for signature under `sign/` (docs/PLAN-sign.md R7).
 */
export type FileKind =
  | 'docs'
  | 'meeting'
  | 'transcript'
  | 'task'
  | 'note'
  | 'board'
  | 'person'
  | 'file'
  | 'page'
  | 'form'
  | 'form-answer'
  | 'table'
  | 'link'
  | 'checkin'
  | 'checkin-answer'
  | 'comment'
  | 'envelope'
  | 'deck'
  | 'other'

export interface ExtractedDoc {
  id: string | null
  title: string
  kind: FileKind
  /** Markdown with the frontmatter block removed; this is what full-text search sees. */
  body: string
  /** The parsed frontmatter mapping; null when there is none, or it isn't a valid YAML mapping. */
  frontmatter: Record<string, unknown> | null
  /** The file's line (1-based) where `body` starts: 1 without frontmatter. */
  bodyLine: number
}

const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const ATX_H1 = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/

/**
 * Markdown files outside hidden folders (.hearth metadata, .trash, editor config), and comments,
 * which live in a hidden folder but are read from the index like everything else.
 */
export function isIndexable(path: string): boolean {
  if (isCommentPath(path)) return true
  return path.toLowerCase().endsWith('.md') && !path.split('/').some((s) => s.startsWith('.'))
}

export function kindOf(path: string): FileKind {
  if (isCommentPath(path)) return 'comment'
  const top = path.split('/', 1)[0]
  if (top === 'docs') return 'docs'
  if (top === 'tasks') return 'task'
  if (top === 'notes') return 'note'
  if (top === 'boards') return 'board'
  if (top === 'people') return 'person'
  if (top === 'files') return 'file'
  if (top === 'pages') return 'page'
  if (top === 'tables') return 'table'
  if (top === 'links') return 'link'
  if (top === 'sign') return 'envelope'
  if (top === 'send') return 'deck'
  if (top === 'checkins') return path.split('/').length > 2 ? 'checkin-answer' : 'checkin'
  if (top === 'forms') return path.split('/').length > 2 ? 'form-answer' : 'form'
  if (top !== 'meetings') return 'other'
  return path.toLowerCase().endsWith('.transcript.md') ? 'transcript' : 'meeting'
}

/**
 * Title is frontmatter `title`, else the first H1, else the filename without `.md`. A
 * double-bracket link in it gives its words, as titles are shown where links can't be.
 */
export function extractDoc(path: string, text: string): ExtractedDoc {
  const { frontmatter, body, bodyLine } = splitFrontmatter(text)
  const data = frontmatter ?? {}
  const kind = kindOf(path)
  return {
    id: typeof data.id === 'string' ? data.id : null,
    title:
      frontmatterTitle(data) ??
      (kind === 'board' ? 'Untitled board' : (firstH1(body) ?? fileStem(path))),
    kind,
    // A board's drawing data isn't text anyone searches for; search sees the text on it.
    // A saved link's highlights and notes are searched with its copy.
    body:
      kind === 'board'
        ? boardSearchText(body)
        : kind === 'link'
          ? withHighlights(body, frontmatter)
          : body,
    frontmatter,
    bodyLine,
  }
}

function withHighlights(body: string, data: Record<string, unknown> | null): string {
  // A paper's authors and abstract are searched too (docs/PLAN-links-pdfs.md R12).
  const authors = Array.isArray(data?.authors)
    ? data.authors.filter((a): a is string => typeof a === 'string').join(', ')
    : ''
  const abstract = typeof data?.abstract === 'string' ? data.abstract : ''
  const text = [authors, abstract, highlightsSearchText(highlightsOf(data))]
    .filter(Boolean)
    .join('\n\n')
  return text ? `${body.replace(/\s+$/, '')}\n\n${text}\n` : body
}

function splitFrontmatter(text: string): {
  frontmatter: Record<string, unknown> | null
  body: string
  bodyLine: number
} {
  const match = FRONTMATTER.exec(text)
  if (!match) return { frontmatter: null, body: text, bodyLine: 1 }
  return {
    frontmatter: parseYamlObject(match[1] ?? ''),
    body: text.slice(match[0].length),
    bodyLine: match[0].split('\n').length,
  }
}

function parseYamlObject(yaml: string): Record<string, unknown> | null {
  // An empty block is an empty mapping.
  if (yaml.trim() === '') return {}
  try {
    const value: unknown = parseYaml(yaml)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    // Files pushed from outside Hotsauce can carry broken YAML; still index them.
    return null
  }
}

function frontmatterTitle(data: Record<string, unknown>): string | null {
  const t = data.title
  if (typeof t !== 'string' && typeof t !== 'number') return null
  return plainWikiLinks(String(t).trim()) || null
}

function firstH1(body: string): string | null {
  let fence: string | null = null
  for (const line of body.split(/\r?\n/)) {
    const marker = FENCE.exec(line)?.[1]
    if (marker) {
      if (fence === null) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
      continue
    }
    if (fence !== null) continue
    const heading = ATX_H1.exec(line)?.[1]?.trim()
    if (heading) return plainWikiLinks(heading)
  }
  return null
}

function fileStem(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
}
