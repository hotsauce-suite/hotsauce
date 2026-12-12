#!/usr/bin/env node
// Keeps each card's `data-k` search index in site/public/help/index.html in sync with its
// corresponding site/public/help/<slug>.html article. Run with `--check` to verify without writing.

import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HELP_DIR = resolve(import.meta.dirname, '..', 'site', 'public', 'help')

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  rarr: '→',
}

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code) => {
    const lower = code.toLowerCase()
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower]
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : match
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : match
    }
    return match
  })
}

function escapeAttr(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Extracts plain lowercase search text from a help article's <main> body. */
export function extractKeywords(articleHtml) {
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(articleHtml)
  const body = mainMatch ? mainMatch[1] : articleHtml
  const stripped = body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<p\s+class="crumbs"[^>]*>[\s\S]*?<\/p>/gi, ' ')
    .replace(/<p\s+class="try"[^>]*>[\s\S]*?<\/p>/gi, ' ')
    .replace(/<nav\s+class="pager"[^>]*>[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  return decodeEntities(stripped).replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Rewrites `data-k="..."` for every `/help/<slug>` card in index.html. */
export function syncHelpIndex(indexHtml, readArticle) {
  return indexHtml.replace(
    /<li\s+data-k="[^"]*">(<a\s+href="\/help\/([a-z0-9-]+)">)/g,
    (_match, anchor, slug) => {
      const keywords = extractKeywords(readArticle(slug))
      return `<li data-k="${escapeAttr(keywords)}">${anchor}`
    },
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const indexPath = join(HELP_DIR, 'index.html')
  const before = readFileSync(indexPath, 'utf8')
  const after = syncHelpIndex(before, (slug) =>
    readFileSync(join(HELP_DIR, `${slug}.html`), 'utf8'),
  )
  if (check) {
    if (after !== before) {
      console.error(
        'site/public/help/index.html search keywords (data-k) are out of sync with help pages.\nRun: node scripts/update-help-keywords.mjs',
      )
      process.exit(1)
    }
    console.log('Help Center search keywords are in sync.')
  } else if (after !== before) {
    writeFileSync(indexPath, after, 'utf8')
    console.log('Updated data-k search keywords in site/public/help/index.html')
  } else {
    console.log('Help Center search keywords already up to date.')
  }
}
