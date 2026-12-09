/**
 * Word list imports (docs/PLAN-dictate-polish.md, R16–R18): reads a word list exported from another
 * dictation app, or written by hand, and works out what adding it to a list would change. Nothing
 * here saves anything; the Dictate page shows the plan and saves it when the member says so.
 */

/** One entry of an imported file: a word, and the way it gets misheard when the file says so. */
export interface ImportRow {
  word: string
  heard?: string
}

/** What adding a file to a list would do. Nothing on the list is ever removed. */
export interface ImportPlan {
  /** Words to add, in the file's order, as the file spells them. */
  add: string[]
  /** Words of the file the list already has. */
  already: string[]
  /** Each word's full "also heard as" list after the import, for the words it changes. */
  heardAs: Record<string, string[]>
  /** How many new "also heard as" spellings the import brings. */
  newHeard: number
  /** Entries left out, each with the reason. */
  skipped: Array<{ entry: string; reason: string }>
}

export interface ImportLimits {
  maxWords: number
  maxWordLength: number
  maxHeardPerWord: number
}

/** The server's limits (apps/server/src/dictation/store.ts). */
export const IMPORT_LIMITS: ImportLimits = { maxWords: 200, maxWordLength: 60, maxHeardPerWord: 10 }

/** The largest file we read: a word list is a few kilobytes. */
export const MAX_IMPORT_BYTES = 1_000_000

export const IMPORT_ACCEPT = '.csv,.tsv,.txt,.json,text/csv,text/plain,application/json'

/** Header names: the "heard" (said, misheard) column and the "written" (word) column. */
const HEARD_HEADERS = new Set([
  'from',
  'heard',
  'heard as',
  'said',
  'spoken',
  'misspelling',
  'misspelled',
  'original',
  'input',
  'trigger',
])
const WORD_HEADERS = new Set([
  'to',
  'word',
  'words',
  'term',
  'terms',
  'written',
  'correction',
  'corrected',
  'replacement',
  'replace with',
  'output',
  'phrase',
  'name',
  'vocabulary',
])

/**
 * The entries of a word list file. One column is a word; two columns are "heard, written" (Wispr
 * Flow's and Aqua Voice's order); a header row is skipped; lines starting with # are comments.
 * JSON may be a list of words, a list of `{from, to}`-style objects, or an object holding a list.
 * Throws when the file holds no word list at all.
 */
export function parseWordFile(name: string, text: string): ImportRow[] {
  const body = text.replace(/^﻿/, '')
  const ext = name.toLowerCase().split('.').pop() ?? ''
  const trimmed = body.trimStart()
  if (ext === 'json' || ((ext === 'txt' || ext === '') && /^[[{]/.test(trimmed))) {
    let data: unknown
    try {
      data = JSON.parse(body)
    } catch {
      throw new Error('This JSON file can’t be read')
    }
    return fromJson(data)
  }
  const lines = body.split(/\r\n|\r|\n/)
  const sep = separatorOf(ext, lines)
  const rows = lines
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .map((line) => (sep ? splitLine(line, sep) : [unquote(line.trim())]))
  return fromTable(rows)
}

function separatorOf(ext: string, lines: string[]): string | null {
  if (ext === 'tsv') return '\t'
  if (ext === 'csv') return lines.some((l) => l.includes('\t') && !l.includes(',')) ? '\t' : ','
  // A text file: one word per line, unless it is tab-separated or every line is "heard, written".
  if (lines.some((l) => l.includes('\t'))) return '\t'
  const entries = lines.filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'))
  return entries.length && entries.every((l) => l.split(',').length === 2) ? ',' : null
}

/** A CSV or TSV line's cells, with quoted cells ("a, b" and "say ""hi""") kept whole. */
function splitLine(line: string, sep: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && cell.trim() === '') {
      quoted = true
      cell = ''
    } else if (c === sep) {
      cells.push(cell.trim())
      cell = ''
    } else cell += c
  }
  cells.push(cell.trim())
  return cells
}

function unquote(cell: string): string {
  return cell.length >= 2 && cell.startsWith('"') && cell.endsWith('"')
    ? cell.slice(1, -1).replace(/""/g, '"')
    : cell
}

function fromTable(rows: string[][]): ImportRow[] {
  let heardCol = 0
  let wordCol = 1
  let first = 0
  const header = rows[0]?.map((c) => c.toLowerCase().trim())
  if (header?.some((c) => HEARD_HEADERS.has(c) || WORD_HEADERS.has(c))) {
    first = 1
    const w = header.findIndex((c) => WORD_HEADERS.has(c))
    const h = header.findIndex((c) => HEARD_HEADERS.has(c))
    wordCol = w >= 0 ? w : h === 0 ? 1 : 0
    heardCol = h >= 0 ? h : -1
  }
  const out: ImportRow[] = []
  for (const cells of rows.slice(first)) {
    if (first === 0) {
      // No header: one column is a word, two are "heard, written".
      const [a = '', b = ''] = cells
      out.push(b ? row(b, a) : row(a, ''))
    } else {
      const word = cells[wordCol] ?? ''
      const heard = heardCol >= 0 ? (cells[heardCol] ?? '') : ''
      out.push(word ? row(word, heard) : row(heard, ''))
    }
  }
  return out.filter((r) => r.word !== '')
}

function row(word: string | undefined, heard: string | undefined): ImportRow {
  const w = clean(word ?? '')
  const h = clean(heard ?? '')
  return h && h.toLowerCase() !== w.toLowerCase() ? { word: w, heard: h } : { word: w }
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

const LIST_KEYS = ['words', 'terms', 'vocabulary', 'dictionary', 'replacements', 'entries', 'items']
const HEARD_KEYS = [
  'from',
  'heard',
  'said',
  'spoken',
  'misspelling',
  'original',
  'input',
  'trigger',
]
const WORD_KEYS = ['to', 'word', 'term', 'written', 'correction', 'replacement', 'output', 'phrase']

function fromJson(data: unknown): ImportRow[] {
  if (Array.isArray(data)) return data.flatMap(entryOf)
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    const lists = LIST_KEYS.map((k) => obj[k]).filter(Array.isArray)
    if (lists.length) return lists.flatMap((list) => list.flatMap(entryOf))
    const one = entryOf(obj)
    if (one.length) return one
    // A plain map of "heard": "written".
    const pairs = Object.entries(obj).filter(([, v]) => typeof v === 'string')
    if (pairs.length) return pairs.map(([h, w]) => row(w as string, h)).filter((r) => r.word)
  }
  throw new Error('This file has no word list in it')
}

function entryOf(item: unknown): ImportRow[] {
  if (typeof item === 'string') return clean(item) ? [row(item, '')] : []
  if (!item || typeof item !== 'object' || Array.isArray(item)) return []
  const obj = item as Record<string, unknown>
  const pick = (keys: string[]) => {
    for (const k of keys) if (typeof obj[k] === 'string') return obj[k] as string
    return ''
  }
  const word = pick(WORD_KEYS)
  const heard = pick(HEARD_KEYS)
  const r = row(word || heard, word ? heard : '')
  return r.word ? [r] : []
}

/**
 * What adding these entries to a list would do: new words go on the end, words already there stay
 * as the list spells them, and each "heard" spelling joins its word's "also heard as" list unless
 * it is a word on the list or already written as another word (the server refuses both).
 */
export function planImport(
  rows: readonly ImportRow[],
  list: readonly string[],
  heardAs: Readonly<Record<string, readonly string[]>>,
  limits: ImportLimits = IMPORT_LIMITS,
): ImportPlan {
  const spelling = new Map(list.map((w) => [w.toLowerCase(), w]))
  const add: string[] = []
  const already: string[] = []
  const skipped: ImportPlan['skipped'] = []
  const seenAlready = new Set<string>()
  // Who writes each spelling now: a spelling belongs to one word of the list.
  const owner = new Map<string, string>()
  for (const [word, spellings] of Object.entries(heardAs)) {
    for (const h of spellings) owner.set(h.toLowerCase(), word.toLowerCase())
  }

  for (const r of rows) {
    const key = r.word.toLowerCase()
    if (r.word.length > limits.maxWordLength) {
      skipped.push({ entry: r.word, reason: `longer than ${limits.maxWordLength} letters` })
      continue
    }
    if (spelling.has(key)) {
      if (list.some((w) => w.toLowerCase() === key) && !seenAlready.has(key)) {
        seenAlready.add(key)
        already.push(spelling.get(key) as string)
      }
      continue
    }
    const writtenAs = owner.get(key)
    if (writtenAs) {
      // On the list, it would stop being written as that word, and lock that word's spellings.
      skipped.push({ entry: r.word, reason: `written as “${spelling.get(writtenAs)}” now` })
      continue
    }
    if (list.length + add.length >= limits.maxWords) {
      skipped.push({ entry: r.word, reason: `the list holds at most ${limits.maxWords} words` })
      continue
    }
    spelling.set(key, r.word)
    add.push(r.word)
  }

  const next: Record<string, string[]> = {}
  let newHeard = 0
  for (const r of rows) {
    if (!r.heard) continue
    const key = r.word.toLowerCase()
    const word = spelling.get(key)
    if (!word) continue // the word itself was left out
    const h = r.heard
    const hk = h.toLowerCase()
    if (h.length > limits.maxWordLength) {
      skipped.push({ entry: h, reason: `longer than ${limits.maxWordLength} letters` })
      continue
    }
    if (spelling.has(hk)) {
      skipped.push({
        entry: `${h} → ${word}`,
        reason: `“${spelling.get(hk)}” is a word on the list`,
      })
      continue
    }
    const taken = owner.get(hk)
    if (taken === key) continue // already there
    if (taken) {
      skipped.push({ entry: `${h} → ${word}`, reason: `already written as another word` })
      continue
    }
    const current = next[word] ?? [...(heardAs[word] ?? [])]
    if (current.length >= limits.maxHeardPerWord) {
      skipped.push({
        entry: `${h} → ${word}`,
        reason: `a word has at most ${limits.maxHeardPerWord} other spellings`,
      })
      continue
    }
    next[word] = [...current, h]
    owner.set(hk, key)
    newHeard++
  }
  return { add, already, heardAs: next, newHeard, skipped }
}

/** One line for the preview: "12 new words, 3 already there, 4 “heard as” spellings". */
export function describePlan(plan: ImportPlan): string {
  const parts: string[] = []
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
  if (plan.add.length) parts.push(n(plan.add.length, 'new word', 'new words'))
  if (plan.already.length) parts.push(`${plan.already.length} already there`)
  if (plan.newHeard)
    parts.push(n(plan.newHeard, '“also heard as” spelling', '“also heard as” spellings'))
  if (plan.skipped.length) parts.push(`${plan.skipped.length} left out`)
  return parts.length ? parts.join(', ') : 'Nothing in this file'
}
