// The UI guide (docs/PLAN-ui-guide.md): how to do things in the app, step by step, one Markdown
// file per app in docs/ui-guide/. This reads those files and renders their key tokens from the
// keyboard catalog, so a guide can never show a key the app doesn't use. uiGuide.test.ts writes
// the result for the server (apps/server/src/ui-guide/guide.generated.ts), where Ask and connected
// AI tools look it up with the how_to tool, and fails when the two drift apart.

import { SHORTCUTS, type ShortcutId } from '../keyboard/catalog'
import { formatSpec } from '../keyboard/keys'

export interface GuideSection {
  /** The section's heading, phrased the way members ask ("Delete a meeting note"). */
  heading: string
  /** Its Markdown, with `{key:<id>}` tokens still in it. */
  body: string
}

export interface GuideFile {
  /** The file's name without `.md`. */
  slug: string
  title: string
  /** One line saying what the file covers, from the front matter. */
  about: string
  /** The help center page for the same app, if there is one. */
  help?: string
  /** Text before the first `##`: what the app is. */
  intro: string
  sections: GuideSection[]
}

/** How a key token reads: on a Mac, elsewhere, and both together for readers on either. */
export interface KeyText {
  mac: string
  other: string
}

const TOKEN = /\{key:([a-zA-Z0-9.-]+)\}/g

/** Splits one guide file into its front matter, intro and `##` sections. */
export function parseGuideFile(slug: string, text: string): GuideFile {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!match) throw new Error(`${slug}.md has no front matter`)
  const meta = Object.fromEntries(
    (match[1] ?? '')
      .split('\n')
      .map((line) => /^(\w+):\s*(.*)$/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => [m[1], (m[2] ?? '').trim()]),
  ) as Record<string, string>
  const rest = text.slice(match[0].length)
  const titleLine = /^# (.+)$/m.exec(rest)
  const title = titleLine?.[1]?.trim() ?? meta.title ?? slug
  const afterTitle = titleLine ? rest.slice((titleLine.index ?? 0) + titleLine[0].length) : rest
  const parts = afterTitle.split(/^## /m)
  const intro = (parts.shift() ?? '').trim()
  const sections = parts.map((part) => {
    const nl = part.indexOf('\n')
    const heading = (nl === -1 ? part : part.slice(0, nl)).trim()
    const body = (nl === -1 ? '' : part.slice(nl + 1)).trim()
    return { heading, body }
  })
  return {
    slug,
    title,
    about: meta.about ?? '',
    ...(meta.help ? { help: meta.help } : {}),
    intro,
    sections,
  }
}

/** Every `{key:…}` id a text uses, in order. */
export function keyTokens(text: string): string[] {
  return [...text.matchAll(TOKEN)].map((m) => m[1] ?? '')
}

/** How one catalog shortcut reads: alternatives joined with "or", strokes with "then". */
export function keyText(id: string): KeyText | null {
  const def = (SHORTCUTS as Record<string, { keys: readonly string[] } | undefined>)[id]
  if (!def) return null
  const render = (mac: boolean) =>
    def.keys.map((spec) => formatSpec(spec, mac).join(' then ')).join(' or ')
  return { mac: render(true), other: render(false) }
}

/** Every catalog id with its keys, for the server to render tokens with. */
export function keyTable(): Record<string, KeyText> {
  const table: Record<string, KeyText> = {}
  for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
    const text = keyText(id)
    if (text) table[id] = text
  }
  return table
}

/**
 * The text with its key tokens filled in: for a Mac, for Windows and Linux, or both ("⌘K, or
 * Ctrl+K on Windows") when the reader could be on either.
 */
export function renderKeys(text: string, platform: 'mac' | 'other' | 'both'): string {
  return text.replace(TOKEN, (token, id: string) => {
    const keys = keyText(id)
    if (!keys) return token
    if (platform === 'mac' || keys.mac === keys.other) return keys.mac
    if (platform === 'other') return keys.other
    return `${keys.mac} (${keys.other} on Windows)`
  })
}

/** Bold labels (`**Delete**`) in a text: the guide's names for buttons, menus and items. */
export function boldLabels(text: string): string[] {
  return [...text.matchAll(/\*\*([^*\n]+?)\*\*/g)].map((m) => (m[1] ?? '').trim())
}
