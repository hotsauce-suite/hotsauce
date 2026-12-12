// A published page's HTML (ARCHITECTURE §20.2), walled off from Hotsauce: a sandboxed frame without
// `allow-same-origin` runs its scripts in an opaque origin, so it can't read Hotsauce's cookies,
// storage or API, and it can't navigate the app.
export const PAGE_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms'

const DEFAULT_PAGE_CSP =
  '<meta http-equiv="Content-Security-Policy" content="object-src \'none\'; base-uri \'none\'">'

/**
 * Adds a baseline Content-Security-Policy meta tag to a published HTML page unless it already
 * declares one, blocking plugins (`object-src 'none'`) and base-URL hijacking (`base-uri 'none'`)
 * while keeping inline and CDN scripts/styles working inside the opaque sandbox.
 */
export function hardenPageHtml(html: string): string {
  if (/http-equiv\s*=\s*["']?content-security-policy/i.test(html)) return html
  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${DEFAULT_PAGE_CSP}`)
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
