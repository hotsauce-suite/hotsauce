// The UI guide stays true to the app (docs/PLAN-ui-guide.md G1-G10). Each check here fails in the
// PR that changes the app without changing docs/ui-guide/, or the guide without the app.
//
// After changing docs/ui-guide/, refresh the server's copy:
//   UPDATE_UI_GUIDE=1 pnpm exec vitest run --project web apps/web/src/guide/uiGuide.test.ts

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GUIDE_FILES, GUIDE_KEYS } from '../../../server/src/ui-guide/guide.generated'
import { APPS } from '../apps/registry'
import { SHORTCUTS } from '../keyboard/catalog'
import { boldLabels, type GuideFile, keyTable, keyText, keyTokens, parseGuideFile } from './uiGuide'

const GUIDE_DIR = 'docs/ui-guide'
const GENERATED = 'apps/server/src/ui-guide/guide.generated.ts'

function repoRoot(): string {
  let dir = process.cwd()
  while (!existsSync(join(dir, GUIDE_DIR)) && dirname(dir) !== dir) dir = dirname(dir)
  return dir
}

const root = repoRoot()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

/** The overview first, then the order in docs/ui-guide/order.json. */
function loadGuide(): GuideFile[] {
  const order: string[] = JSON.parse(read(`${GUIDE_DIR}/order.json`))
  const present = readdirSync(join(root, GUIDE_DIR))
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .map((f) => f.slice(0, -3))
  const missing = present.filter((slug) => !order.includes(slug))
  if (missing.length > 0) throw new Error(`Add ${missing.join(', ')} to order.json`)
  return order.map((slug) => parseGuideFile(slug, read(`${GUIDE_DIR}/${slug}.md`)))
}

function allFiles(dir: string, ext: RegExp): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
      const full = join(d, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (ext.test(name) && !/\.test\./.test(name)) out.push(full)
    }
  }
  walk(join(root, dir))
  return out
}

/**
 * The text of each `<MenuItem …>text</MenuItem>` whose label is plain words: the opening tag ends
 * at the first `>` outside braces, so props like `onSelect={() => …}` don't cut it short.
 */
function menuItemLabels(src: string): string[] {
  const out: string[] = []
  let at = src.indexOf('<MenuItem')
  while (at !== -1) {
    let depth = 0
    let i = at + '<MenuItem'.length
    for (; i < src.length; i++) {
      const ch = src[i]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0) break
    }
    const selfClosing = src[i - 1] === '/'
    const close = src.indexOf('</MenuItem>', i)
    if (!selfClosing && close !== -1) {
      const inner = src.slice(i + 1, close)
      const label = inner.replace(/\s+/g, ' ').trim()
      if (label && !/[<>{}]/.test(label)) out.push(label)
    }
    at = src.indexOf('<MenuItem', i)
  }
  return out
}

const guide = loadGuide()
const text = guide
  .map((f) => [f.intro, ...f.sections.map((s) => `${s.heading}\n${s.body}`)].join('\n'))
  .join('\n')
const notCovered: {
  screens?: Record<string, string>
  menuItems: Record<string, string>
  macMenus?: Record<string, string>
} = JSON.parse(read(`${GUIDE_DIR}/not-covered.json`))

describe('the UI guide', () => {
  it('has a file for every app and area (G1)', () => {
    const slugs = new Set(guide.map((f) => f.slug))
    const needed = [
      ...APPS.map((a) => a.id),
      'overview',
      'pages',
      'ask',
      'settings',
      'mac-app',
      'chrome-extension',
      'phone',
    ]
    expect(needed.filter((s) => !slugs.has(s))).toEqual([])
  })

  it('covers making, renaming, moving, deleting, restoring and sharing in each app (G2)', () => {
    const VERBS: Record<string, RegExp> = {
      create: /^(Make|Create|Start|Add|Record|Write|Save|Upload|Take|Send|Ask|Set up|Import)\b/,
      rename: /\b(Rename|rename)\b/,
      move: /\b(Move|move|Share .* team)\b/,
      delete: /\b(Delete|delete|Remove|remove|Archive)\b/,
      restore: /\b(Restore|restore|Get back|Undo|undo|bring back|Bring back)\b/,
      share: /\b(Share|share|Publish|publish|Send)\b/,
    }
    const gaps: string[] = []
    for (const file of guide) {
      if (!APPS.some((a) => a.id === file.slug) && file.slug !== 'pages') continue
      const headings = file.sections.map((s) => s.heading)
      const cant = file.sections.find((s) => s.heading === "What you can't do here")?.body ?? ''
      for (const [verb, pattern] of Object.entries(VERBS)) {
        if (!headings.some((h) => pattern.test(h)) && !pattern.test(cant)) {
          gaps.push(`${file.slug}: ${verb}`)
        }
      }
    }
    expect(gaps).toEqual([])
  })

  it('starts each app with where it is, and the overview has Troubleshooting and Ask (G3, G4)', () => {
    for (const file of guide.filter((f) => APPS.some((a) => a.id === f.slug))) {
      expect(file.sections[0]?.heading, file.slug).toBe(`Find ${file.title}`)
    }
    const overview = guide.find((f) => f.slug === 'overview')
    const headings = overview?.sections.map((s) => s.heading) ?? []
    expect(headings).toContain('Troubleshooting')
    expect(headings).toContain('When Ask does it for you')
  })

  it('names every keyboard shortcut, and only real ones (G5, G6)', () => {
    const used = new Set(keyTokens(text))
    const unknown = [...used].filter((id) => keyText(id) === null)
    expect(unknown).toEqual([])
    const missing = Object.keys(SHORTCUTS).filter((id) => !used.has(id))
    expect(missing).toEqual([])
  })

  it('links every screen a member can open (G7)', () => {
    const router = read('apps/web/src/router.tsx')
    const tops = [...router.matchAll(/path: '(\/[a-z-]+)', children: (\w+)Routes/g)].map(
      (m) => [m[1] ?? '', m[2] ?? ''] as const,
    )
    const screens = new Set<string>(['/docs', '/settings'])
    for (const [top, name] of tops) {
      screens.add(top)
      const file = `apps/web/src/apps/${name === 'forYou' ? 'for-you' : name}/routes.tsx`
      if (!existsSync(join(root, file))) continue
      for (const m of read(file).matchAll(/path: '([a-z-]+)'/g)) screens.add(`${top}/${m[1]}`)
    }
    for (const m of read('apps/web/src/routes/settings/routes.tsx').matchAll(
      /path: '([a-z0-9-]+)'/g,
    )) {
      screens.add(`/settings/${m[1]}`)
    }
    const linked = new Set([...text.matchAll(/\]\((\/[a-z0-9/-]*)\)/g)].map((m) => m[1]))
    const missing = [...screens]
      .filter((s) => !linked.has(s) && !(s in (notCovered.screens ?? {})))
      .sort()
    expect(missing).toEqual([])
  })

  it('names every menu item in the web app (G8)', () => {
    const labels = new Set<string>()
    for (const file of allFiles('apps/web/src', /\.tsx$/)) {
      if (file.includes('/mocks/')) continue
      const src = readFileSync(file, 'utf8')
      for (const label of menuItemLabels(src)) labels.add(label)
    }
    const bold = new Set(boldLabels(text))
    const missing = [...labels].filter((l) => !bold.has(l) && !(l in notCovered.menuItems)).sort()
    expect(missing).toEqual([])
  })

  it('names every Mac app menu item (G9)', () => {
    const mac = guide.find((f) => f.slug === 'mac-app')
    const macText = mac ? [mac.intro, ...mac.sections.map((s) => s.body)].join('\n') : ''
    const titles = new Set<string>()
    for (const file of allFiles('apps/dictate-mac/Sources', /\.swift$/)) {
      const src = readFileSync(file, 'utf8')
      if (!/NSMenu/.test(src)) continue
      for (const m of src.matchAll(
        /(?:addItem\(withTitle: |NSMenuItem\(title: |entry\(|submenu\()"([^"\\]+)"/g,
      )) {
        titles.add((m[1] ?? '').trim())
      }
    }
    for (const file of ['AppMenuLayout.swift', 'QuickActions.swift']) {
      const path = `apps/dictate-mac/Sources/DictateCore/${file}`
      if (!existsSync(join(root, path))) continue
      for (const m of read(path).matchAll(/(?:title: |\(\s*)"([^"\\]+)",? "?\/?/g)) {
        if (!(m[0] ?? '').includes('"/') && !(m[0] ?? '').startsWith('title')) continue
        titles.add((m[1] ?? '').trim())
      }
    }
    const missing = [...titles]
      .filter((t) => t && !macText.includes(t) && !(t in (notCovered.macMenus ?? {})))
      .sort()
    expect(missing).toEqual([])
  })

  it('names only buttons and menus that exist (G10)', () => {
    const sources = [
      ...allFiles('apps/web/src', /\.(tsx?|json)$/),
      ...allFiles('apps/dictate-mac/Sources', /\.swift$/),
      ...allFiles('apps/ios/App', /\.swift$/),
      ...allFiles('apps/ios/Keyboard', /\.swift$/),
      ...allFiles('apps/extension/src', /\.(tsx?|html|json)$/),
      ...allFiles('site/public', /^apps\.json$/),
    ]
      .filter((f) => !f.includes('/mocks/'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n')
    const missing = [...new Set(boldLabels(text))].filter((l) => !sources.includes(l)).sort()
    expect(missing).toEqual([])
  })

  it('is what the server serves (run with UPDATE_UI_GUIDE=1 to refresh it)', () => {
    const files = guide.map(({ slug, title, about, help, intro, sections }) => ({
      slug,
      title,
      about,
      ...(help ? { help } : {}),
      intro,
      sections,
    }))
    const keys = keyTable()
    if (process.env.UPDATE_UI_GUIDE) {
      writeFileSync(
        join(root, GENERATED),
        `// Generated from docs/ui-guide/*.md and the keyboard catalog by
// apps/web/src/guide/uiGuide.test.ts. Don't edit: change the guide, then run
//   UPDATE_UI_GUIDE=1 pnpm exec vitest run --project web apps/web/src/guide/uiGuide.test.ts

import type { GuideFileData } from './index.js'

export const GUIDE_FILES: GuideFileData[] = ${JSON.stringify(files, null, 2)}

export const GUIDE_KEYS: Record<string, { mac: string; other: string }> = ${JSON.stringify(keys, null, 2)}
`,
      )
      execFileSync('pnpm', ['exec', 'biome', 'format', '--write', GENERATED], { cwd: root })
      return
    }
    expect(GUIDE_FILES).toEqual(files)
    expect(GUIDE_KEYS).toEqual(keys)
  })
})
