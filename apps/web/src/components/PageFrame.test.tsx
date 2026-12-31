import { describe, expect, it } from 'vitest'
import { hardenPageHtml, PAGE_SANDBOX } from './PageFrame'

describe('hardenPageHtml', () => {
  it('injects object-src and base-uri CSP after <head>', () => {
    const html = '<!doctype html><html><head><title>Plan</title></head><body>Hi</body></html>'
    const out = hardenPageHtml(html)
    expect(out).toContain(
      '<head><meta http-equiv="Content-Security-Policy" content="object-src \'none\'; base-uri \'none\'"><title>Plan</title>',
    )
  })

  it('prepends CSP when there is no <head> tag', () => {
    expect(hardenPageHtml('<p>Hello</p>')).toBe(
      '<meta http-equiv="Content-Security-Policy" content="object-src \'none\'; base-uri \'none\'"><p>Hello</p>',
    )
  })

  it('still injects baseline CSP alongside a page-supplied CSP (browsers intersect both)', () => {
    const html =
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head></html>'
    expect(hardenPageHtml(html)).toBe(
      '<html><head><meta http-equiv="Content-Security-Policy" content="object-src \'none\'; base-uri \'none\'"><meta http-equiv="Content-Security-Policy" content="default-src *"></head></html>',
    )
  })

  it('skips commented <head> tags so comments cannot neutralize CSP injection', () => {
    const html = '<!-- <head> --><html><head><title>Hi</title></head><body>ok</body></html>'
    expect(hardenPageHtml(html)).toBe(
      '<!-- <head> --><html><head><meta http-equiv="Content-Security-Policy" content="object-src \'none\'; base-uri \'none\'"><title>Hi</title></head><body>ok</body></html>',
    )
  })

  it('never allows popups to escape the iframe sandbox', () => {
    expect(PAGE_SANDBOX).not.toContain('allow-popups-to-escape-sandbox')
    expect(PAGE_SANDBOX).not.toContain('allow-same-origin')
  })
})
