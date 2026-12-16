import { useEffect, useState } from 'react'
import { dictationApi } from '../api/dictation'

/**
 * Fits dictated text to the text around the cursor (docs/PLAN-dictate-polish.md, R1 to R6): a
 * space after a word and none after a space; lower case and no closing full stop in the middle of
 * a sentence. The Mac app's `SmartSpacing` (apps/dictate-mac/Sources/DictateCore/SmartSpacing.swift)
 * follows the same rules, tested against the same cases (apps/dictate-mac/Tests/fixtures/smart-spacing.json).
 */

const SENTENCE_ENDS = new Set(['.', '!', '?', '…', '。', '！', '？'])
const BRACKETS = new Set(['(', '[', '{'])
/** Quotes that only ever open. Straight quotes open after a space or at the start, and close otherwise. */
const QUOTES = new Set(['“', '‘', '«', '„'])
const STRAIGHT_QUOTES = new Set(['"', "'"])
const CLOSERS = new Set([')', ']', '}', '”', '’', '»', '"', "'"])
const CLOSING = new Set([',', '.', ';', ':', '!', '?', ')', ']', '}', '”', '’', '…', '%'])
const BULLETS = new Set(['-', '*', '•', '–', '—', '>'])

/** Days and months keep their capitals (May is left out: it is also a verb). */
export const ALWAYS_CAPITAL = new Set(
  'Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April June July August September October November December'.split(
    ' ',
  ),
)

const NEWLINES = new Set(['\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'])
const isNewline = (c: string) => NEWLINES.has(c)
/** Spaces, tabs and the invisible U+FEFF; never a new line. Matches the Mac's `isSpace`. */
const isSpace = (c: string) => !isNewline(c) && /[\s﻿]/u.test(c)
const isLetter = (c: string) => /\p{L}/u.test(c)
const isLetterOrNumber = (c: string) => /[\p{L}\p{N}]/u.test(c)
const isUpper = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase()

export function isCJK(c: string): boolean {
  const code = c.codePointAt(0) ?? 0
  return (
    (code >= 0x3000 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0xac00 && code <= 0xd7af)
  )
}

function trimChars(chars: string[], drop: (c: string) => boolean): string[] {
  let a = 0
  let b = chars.length
  while (a < b && drop(chars[a] as string)) a++
  while (b > a && drop(chars[b - 1] as string)) b--
  return chars.slice(a, b)
}

/** Whether this character opens something, so no space follows it. */
function opens(c: string, previous: string | undefined): boolean {
  if (BRACKETS.has(c) || QUOTES.has(c) || c === '/' || c === '@' || c === '#') return true
  if (STRAIGHT_QUOTES.has(c)) return previous === undefined || isSpace(previous)
  return false
}

function isBullet(line: string): boolean {
  if (BULLETS.has(line)) return true
  return /^\d{1,3}[.)]$/u.test(line)
}

/** Whether the cursor is at the start of a field, line, bullet, quotation or sentence. */
function isStart(beforeChars: string[]): boolean {
  const last = beforeChars.at(-1)
  if (last === undefined || isNewline(last)) return true
  if (opens(last, beforeChars.at(-2))) return !(BRACKETS.has(last) || '/@#'.includes(last))
  let lineStart = beforeChars.length
  while (lineStart > 0 && !isNewline(beforeChars[lineStart - 1] as string)) lineStart--
  const line = trimChars(beforeChars.slice(lineStart), isSpace)
  if (line.length === 0 || isBullet(line.join(''))) return true
  // A sentence that ended inside quotes or brackets: `He said "Stop."` or `(done.)`.
  while (line.length && CLOSERS.has(line.at(-1) as string)) line.pop()
  const mark = line.at(-1)
  if (mark === undefined) return true
  return SENTENCE_ENDS.has(mark) || isCJK(mark)
}

function continuesOnSameLine(after: string | null): boolean {
  if (after === null) return false
  for (const c of after) {
    if (isNewline(c)) return false
    if (!isSpace(c)) return true
  }
  return false
}

function lowercasingFirstWord(chars: string[], keep: ReadonlySet<string>): string[] {
  const start = chars.findIndex(isLetter)
  if (start < 0) return chars
  let end = chars.findIndex((c, i) => i > start && (isSpace(c) || isNewline(c)))
  if (end < 0) end = chars.length
  const word = chars.slice(start, end)
  const core: string[] = []
  for (const c of word) {
    if (isLetterOrNumber(c) || c === '-') core.push(c)
    else break
  }
  const initial = core[0]
  if (!initial || !isUpper(initial)) return chars
  if (word.slice(1).some(isUpper)) return chars
  const name = core.join('')
  if (name === 'I') return chars
  if (ALWAYS_CAPITAL.has(name) || keep.has(name) || keep.has(word.join(''))) return chars
  const rest = chars.slice(start).join('')
  for (const k of keep) if (k.includes(' ') && rest.startsWith(k)) return chars
  const out = [...chars]
  out[start] = initial.toLowerCase()
  return out
}

/**
 * `before` and `after`: the text either side of the cursor, or null when it can't be read (the
 * text then goes in as heard). `keep`: words always written with their capitals.
 */
export function fitDictation(
  text: string,
  before: string | null,
  after: string | null,
  keep: ReadonlySet<string> = new Set(),
): string {
  if (before === null) return text
  let body = trimChars([...text], (c) => isSpace(c) || isNewline(c))
  if (body.length === 0) return ''
  const beforeChars = [...before]
  const last = beforeChars.at(-1)
  const first = body[0] as string
  if (!isStart(beforeChars)) {
    body = lowercasingFirstWord(body, keep)
    const joined = body.join('')
    if (
      continuesOnSameLine(after) &&
      body.length > 1 &&
      joined.endsWith('.') &&
      !joined.endsWith('..')
    )
      body = body.slice(0, -1)
  }
  const lead =
    last !== undefined &&
    !isSpace(last) &&
    !isNewline(last) &&
    !opens(last, beforeChars.at(-2)) &&
    !CLOSING.has(first) &&
    !isCJK(last) &&
    !isCJK(first)
      ? ' '
      : ''
  const next = after === null ? undefined : [...after][0]
  const tail = body.at(-1) as string
  const trail =
    next !== undefined && isLetterOrNumber(next) && !isCJK(next) && !isCJK(tail) ? ' ' : ''
  return lead + body.join('') + trail
}

/**
 * Puts dictated text into a text box's value at its cursor (or replacing its selection), fitted.
 * Returns the new value and where the cursor goes.
 */
export function insertDictation(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  text: string,
  keep?: ReadonlySet<string>,
): { value: string; cursor: number } {
  const before = value.slice(0, selectionStart)
  const after = value.slice(selectionEnd)
  const fitted = fitDictation(text, before, after, keep)
  return { value: before + fitted + after, cursor: before.length + fitted.length }
}

let keepWordsAsk: Promise<ReadonlySet<string>> | null = null

/** The member's and the team's words, asked for once per page load; none until they arrive. */
export function useKeepWords(enabled = true): ReadonlySet<string> {
  const [words, setWords] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!enabled) return
    let live = true
    keepWordsAsk ??= dictationApi.words().then(
      (w) => new Set([...w.mine, ...w.team]),
      () => {
        keepWordsAsk = null
        return new Set<string>()
      },
    )
    void keepWordsAsk.then((w) => {
      if (live) setWords(w)
    })
    return () => {
      live = false
    }
  }, [enabled])
  return words
}
