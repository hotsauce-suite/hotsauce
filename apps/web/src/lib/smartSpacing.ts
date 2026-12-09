/**
 * Fits dictated text to the text around the cursor (docs/PLAN-dictate-polish.md, R1 to R6): a
 * space after a word and none after a space; lower case and no closing full stop in the middle of
 * a sentence. The Mac app's `SmartSpacing` (apps/dictate-mac/Sources/DictateCore/SmartSpacing.swift)
 * follows the same rules, tested against the same cases (apps/dictate-mac/Tests/fixtures/smart-spacing.json).
 */

const SENTENCE_ENDS = new Set(['.', '!', '?', '…', '。', '！', '？'])
const BRACKETS = new Set(['(', '[', '{'])
const QUOTES = new Set(['“', '‘', '"', '«', '„'])
const OPENING = new Set([...BRACKETS, ...QUOTES, '/', '@', '#'])
const CLOSING = new Set([',', '.', ';', ':', '!', '?', ')', ']', '}', '”', '’', '…', '%'])
const BULLETS = new Set(['-', '*', '•', '–', '—', '>'])

/** Days and months keep their capitals (May is left out: it is also a verb). */
export const ALWAYS_CAPITAL = new Set(
  'Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April June July August September October November December'.split(
    ' ',
  ),
)

const isSpace = (c: string) => /\s/u.test(c)
const isNewline = (c: string) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029'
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

function isBullet(line: string): boolean {
  if (BULLETS.has(line)) return true
  return /^\d{1,3}[.)]$/u.test(line)
}

/** Whether the cursor is at the start of a field, line, bullet, quotation or sentence. */
function isStart(before: string): boolean {
  const chars = [...before]
  const last = chars.at(-1)
  if (last === undefined || isNewline(last) || QUOTES.has(last)) return true
  if (BRACKETS.has(last)) return false
  const line = (before.split(/[\n\r\u2028\u2029]/u).at(-1) ?? before).replace(
    /^[ \t]+|[ \t]+$/gu,
    '',
  )
  if (line === '' || isBullet(line)) return true
  const mark = [...line].at(-1) as string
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

function lowercasingFirstWord(text: string, keep: ReadonlySet<string>): string {
  const chars = [...text]
  const start = chars.findIndex(isLetter)
  if (start < 0) return text
  let end = chars.findIndex((c, i) => i > start && isSpace(c))
  if (end < 0) end = chars.length
  const word = chars.slice(start, end)
  const core: string[] = []
  for (const c of word) {
    if (isLetterOrNumber(c) || c === '-') core.push(c)
    else break
  }
  const initial = core[0]
  if (!initial || !isUpper(initial)) return text
  if (core.slice(1).some(isUpper)) return text
  if (core.join('') === 'I' && (word.length === 1 || "'’".includes(word[1] ?? ''))) return text
  const name = core.join('')
  if (ALWAYS_CAPITAL.has(name) || keep.has(name) || keep.has(word.join(''))) return text
  chars[start] = initial.toLowerCase()
  return chars.join('')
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
  let body = text.trim()
  if (!body) return ''
  const last = [...before].at(-1)
  const first = [...body][0] as string
  if (!isStart(before)) {
    body = lowercasingFirstWord(body, keep)
    if (continuesOnSameLine(after) && body.endsWith('.') && !body.endsWith('..'))
      body = body.slice(0, -1)
  }
  const lead =
    last !== undefined &&
    !isSpace(last) &&
    !OPENING.has(last) &&
    !CLOSING.has(first) &&
    !isCJK(last) &&
    !isCJK(first)
      ? ' '
      : ''
  const next = after === null ? undefined : [...after][0]
  const tail = [...body].at(-1) as string
  const trail =
    next !== undefined && isLetterOrNumber(next) && !isCJK(next) && !isCJK(tail) ? ' ' : ''
  return lead + body + trail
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
