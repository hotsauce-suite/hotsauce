// The UI guide (docs/PLAN-ui-guide.md): step-by-step answers to "how do I … in the app?", looked up
// by Ask and connected AI tools with the how_to tool. The text is docs/ui-guide/*.md, copied into
// guide.generated.ts by apps/web/src/guide/uiGuide.test.ts with its keys from the keyboard catalog.

import { GUIDE_FILES, GUIDE_KEYS } from './guide.generated.js'

export type Platform = 'mac' | 'other' | 'both'

export interface GuideFileData {
  slug: string
  title: string
  about: string
  help?: string
  intro: string
  sections: { heading: string; body: string }[]
}

export interface HowToMatch {
  /** The app or area, like "Meetings". */
  area: string
  heading: string
  /** The steps, in Markdown, with the keys for the platform asked for. */
  steps: string
  /** The help center page for the same app, if there is one. */
  help?: string
}

const TOKEN = /\{key:([a-zA-Z0-9.-]+)\}/g

/** The text with its key tokens written out for one platform, or for either. */
export function renderKeys(
  text: string,
  platform: Platform,
  keys: Record<string, { mac: string; other: string }> = GUIDE_KEYS,
): string {
  return text.replace(TOKEN, (token, id: string) => {
    const k = keys[id]
    if (!k) return token
    if (platform === 'mac' || k.mac === k.other) return k.mac
    if (platform === 'other') return k.other
    return `${k.mac} (${k.other} on Windows)`
  })
}

const STOP = new Set(
  'a an and are can do does for from get how i in is it me my of on or the this that to what where which with you your'.split(
    ' ',
  ),
)

/** Lower-case word stems, so "deleting", "deleted" and "deletes" all meet "delete". */
export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOP.has(w))
    .map((w) => w.replace(/(ing|ed|es|s)$/, '').replace(/e$/, ''))
    .filter((w) => w.length > 1)
}

/** Words that mean the same thing to a member, folded to one. */
const SAME: Record<string, string> = {
  remov: 'delet',
  trash: 'delet',
  bin: 'delet',
  eras: 'delet',
  recover: 'restor',
  undelet: 'restor',
  back: 'restor',
  renam: 'renam',
  titl: 'renam',
  mak: 'creat',
  new: 'creat',
  add: 'creat',
  start: 'creat',
  whiteboard: 'board',
  spreadsheet: 'tabl',
  sheet: 'tabl',
  recording: 'record',
  call: 'meet',
  transcript: 'meet',
  version: 'history',
  histori: 'history',
  sticky: 'not',
  checklist: 'not',
  todo: 'task',
  publish: 'shar',
  link: 'shar',
  sign: 'sign',
  signatur: 'sign',
  screen: 'clip',
  video: 'clip',
  shortcut: 'key',
  keyboard: 'key',
}

function folded(text: string): string[] {
  return words(text).map((w) => SAME[w] ?? w)
}

/**
 * The sections that best answer a question: words in the heading count three times as much as
 * words in the steps, and the app's own name counts too ("delete a meeting" leans to Meetings).
 */
export function howTo(
  question: string,
  options: { area?: string; platform?: Platform; limit?: number } = {},
  files: readonly GuideFileData[] = GUIDE_FILES,
): HowToMatch[] {
  const platform = options.platform ?? 'both'
  const limit = options.limit ?? 3
  const asked = new Set(folded(question))
  const area = options.area?.toLowerCase()
  const scored: { score: number; match: HowToMatch }[] = []
  for (const file of files) {
    const fileWords = new Set(folded(`${file.title} ${file.slug}`))
    const inArea = area ? file.slug === area || file.title.toLowerCase() === area : false
    for (const section of file.sections) {
      const head = folded(section.heading)
      const body = new Set(folded(section.body))
      let score = 0
      for (const w of asked) {
        if (head.includes(w)) score += 3
        else if (body.has(w)) score += 1
        if (fileWords.has(w)) score += 2
      }
      if (inArea) score += 2
      if (score > 0) {
        scored.push({
          score,
          match: {
            area: file.title,
            heading: section.heading,
            steps: renderKeys(section.body, platform),
            ...(file.help ? { help: file.help } : {}),
          },
        })
      }
    }
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((s) => s.match)
}

/** The table of contents: every area and its headings, for a question no section matches. */
export function contents(files: readonly GuideFileData[] = GUIDE_FILES): string {
  return files.map((f) => `${f.title}: ${f.sections.map((s) => s.heading).join('; ')}`).join('\n')
}

/** One area's whole page, for "walk me through Tasks". */
export function area(
  name: string,
  platform: Platform = 'both',
  files: readonly GuideFileData[] = GUIDE_FILES,
): string | null {
  const key = name.toLowerCase()
  const file = files.find((f) => f.slug === key || f.title.toLowerCase() === key)
  return file ? renderFile(file, platform, 2) : null
}

/** A file as Markdown, its title at `level`. */
export function renderFile(file: GuideFileData, platform: Platform, level = 1): string {
  const hashes = '#'.repeat(level)
  const parts = [`${hashes} ${file.title}`]
  if (file.intro) parts.push(renderKeys(file.intro, platform))
  for (const s of file.sections)
    parts.push(`${hashes}# ${s.heading}\n\n${renderKeys(s.body, platform)}`)
  return parts.join('\n\n')
}

export const TEAM_COPY_PATH = 'docs/hotsauce-ui-guide.md'

/**
 * The whole guide as one document for the team space, keys written for both platforms. The
 * product name is the workspace's own ("Hotsauce" unless the organization renamed it).
 */
export function teamCopy(product: string, files: readonly GuideFileData[] = GUIDE_FILES): string {
  const name = product || 'Hotsauce'
  const toc = files.map((f) => `- ${f.title}: ${f.about}`).join('\n')
  return [
    `# How to use ${name}`,
    `> ${name} keeps this page up to date itself: a release that changes the guide replaces it, edits included. Ask can answer from it too: press ${renderKeys('{key:global.assistant}', 'both')} and ask "how do I…".`,
    toc,
    ...files.map((f) => renderFile(f, 'both', 2)),
  ]
    .join('\n\n')
    .concat('\n')
}
