// A published page's HTML (ARCHITECTURE §20.2), walled off from Hotsauce: a sandboxed frame without
// `allow-same-origin` runs its scripts in an opaque origin, so it can't read Hotsauce's cookies,
// storage or API, and it can't navigate the app.
export const PAGE_SANDBOX = 'allow-scripts allow-popups allow-forms'

const DEFAULT_PAGE_CSP =
  '<meta http-equiv="Content-Security-Policy" content="object-src \'none\'; base-uri \'none\'">'

/**
 * Always injects a baseline Content-Security-Policy meta tag into a published HTML page, blocking
 * plugins (`object-src 'none'`) and base-URL hijacking (`base-uri 'none'`) while keeping inline
 * and CDN scripts/styles working inside the opaque sandbox. Browsers intersect multiple CSP meta
 * tags, so a page's own stricter policy stays effective while a weaker or misplaced tag cannot
 * opt out of the baseline.
 */
export function hardenPageHtml(html: string): string {
  // Match either an HTML comment (left untouched) or the first real <head...> tag outside comments.
  const tagOrComment = /<!--[\s\S]*?-->|<head(?:\s[^>]*)?>/gi
  for (let match = tagOrComment.exec(html); match !== null; match = tagOrComment.exec(html)) {
    if (match[0].startsWith('<!--')) continue
    const insertAt = match.index + match[0].length
    return `${html.slice(0, insertAt)}${DEFAULT_PAGE_CSP}${html.slice(insertAt)}`
  }
  return `${DEFAULT_PAGE_CSP}${html}`
}

export function PageFrame({ html, title }: { html: string; title: string }) {
  return (
    <iframe
      data-testid="page-frame"
      title={title}
      srcDoc={hardenPageHtml(html)}
      sandbox={PAGE_SANDBOX}
      referrerPolicy="no-referrer"
      className="h-full min-h-[70vh] w-full flex-1 border-0 bg-white"
    />
  )
}
