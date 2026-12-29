import {
  extractLinks,
  type Link,
  relativeLink,
  resolveRelative,
  rewriteWikiPaths,
} from '@hotsauce/format'

interface Edit {
  from: number
  to: number
  text: string
}

/**
 * Rewrites the links in the markdown file at `filePath` that point at `from` (a file, or a folder
 * and anything under it) so they point at the same file after it moved to `to`. Only relative
 * links change, inline (`[t](href)`, `![a](src)`) or in a reference definition, and only their
 * href text, and double-bracket links that hold its path (`space` catches those that name it); everything else keeps its exact bytes. The moved file's own links are
 * `rewriteLinksForMove`'s job.
 */
export function rewriteLinksToMoved(
  markdown: string,
  filePath: string,
  from: string,
  to: string,
  space?: string,
): string {
  const edits = new Map<number, Edit>()
  for (const link of extractLinks(markdown)) {
    if (link.kind !== 'relative') continue
    const { path, suffix } = splitHref(link.href)
    // Root-absolute hrefs are left alone, as rewriteLinksForMove does.
    if (path === '' || path.startsWith('/')) continue
    const target = resolveRelative(filePath, path)
    const moved =
      target === from ? to : target.startsWith(`${from}/`) ? to + target.slice(from.length) : null
    if (moved === null) continue
    const site = hrefSite(markdown, link)
    if (site === null) continue
    const href = relativeLink(filePath, moved) + (path.endsWith('/') ? '/' : '') + suffix
    // Reference links that share a definition share one edit.
    edits.set(site.from, { ...site, text: href })
  }
  if (edits.size === 0) return rewriteWikiPaths(markdown, { from, to }, space)
  let out = ''
  let cursor = 0
  for (const edit of [...edits.values()].sort((a, b) => a.from - b.from)) {
    out += markdown.slice(cursor, edit.from) + edit.text
    cursor = edit.to
  }
  return rewriteWikiPaths(out + markdown.slice(cursor), { from, to }, space)
}

/**
 * An extended regex that every file `rewriteLinksToMoved` would change for a move of `from` must
 * match, for `git grep` to pick the files worth parsing. Null when it would match too much to help
 * (a name with no run of 3 ASCII letters or digits): read every file then.
 *
 * Why it can't miss: a link resolves to `from` or under it only if the last segment of `from`
 * appears in the decoded href. Resolving only percent-decodes, `..` only drops segments, and a
 * segment taken from the linking file's own folder would put that file inside `from`, which is
 * never rewritten here. A reference definition lives in the same file as its link. So the file
 * holds that name plainly, which contains its longest letter-and-digit run, or percent-encoded in
 * part, which contains a `%XX`. HTML entities are never decoded, so they need no alternative.
 * A double-bracket link holds the same name in any case, so there each letter matches in both, or
 * with accents (`[[Résumé plan]]` is `resume-plan.md`), so there any other letter matches too.
 */
export function linkCandidatePattern(from: string): string | null {
  const name = from.slice(from.lastIndexOf('/') + 1)
  let run = ''
  for (const match of name.matchAll(/[A-Za-z0-9]+/g)) {
    if (match[0].length > run.length) run = match[0]
  }
  if (run.length < 3) return null
  const anyCase = run.replace(/[A-Za-z]/g, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`)
  return `${run}|\\[\\[[^]]*(${anyCase}|[^ -~])|%[0-9A-Fa-f]{2}`
}

function splitHref(href: string): { path: string; suffix: string } {
  const cut = href.search(/[?#]/)
  return cut === -1
    ? { path: href, suffix: '' }
    : { path: href.slice(0, cut), suffix: href.slice(cut) }
}

/**
 * Where a link's href is written: inside its parentheses, or in its reference definition. Null
 * when the source spells it differently from the parsed href (backslash escapes), which is left
 * alone rather than guessed at.
 */
function hrefSite(markdown: string, link: Link): { from: number; to: number } | null {
  const open = link.from + (markdown[link.from] === '!' ? 1 : 0)
  const close = open + 1 + link.text.length
  if (markdown[open] !== '[' || markdown[close] !== ']') return null
  if (markdown[close + 1] === '(') {
    let i = close + 2
    while (i < link.to && /\s/.test(markdown.charAt(i))) i++
    if (markdown[i] === '<') i++
    return markdown.startsWith(link.href, i) ? { from: i, to: i + link.href.length } : null
  }
  // Reference forms: [text][label], [text][], [text].
  let label = link.text
  if (markdown[close + 1] === '[') {
    const end = markdown.indexOf(']', close + 2)
    if (end > close + 2) label = markdown.slice(close + 2, end)
  }
  return definitionSite(markdown, label, link.href)
}

const DEFINITION = /^[ \t]*(?:>[ \t]*)*\[((?:[^\\[\]]|\\.)+)\]:[ \t]*<?/gm

function definitionSite(
  markdown: string,
  label: string,
  href: string,
): { from: number; to: number } | null {
  const wanted = normalizeLabel(label)
  for (const match of markdown.matchAll(DEFINITION)) {
    if (normalizeLabel(match[1] ?? '') !== wanted) continue
    // The first definition of a label is the one that counts.
    const start = match.index + match[0].length
    return markdown.startsWith(href, start) ? { from: start, to: start + href.length } : null
  }
  return null
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}
