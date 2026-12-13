import { describe, expect, it } from 'vitest'
import { hardenPageHtml } from './PageFrame'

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

  it('keeps an existing Content-Security-Policy meta tag untouched', () => {
    const html =
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head></html>'
    expect(hardenPageHtml(html)).toBe(html)
  })
})
