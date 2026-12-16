import { describe, expect, it } from 'vitest'
import { REMEMBERED_MAX, snowKey, snowMemory } from './snowMemory'

function panelAt(pathname: string, html: string): { el: Element; remove: () => void } {
  const main = document.createElement('main')
  main.innerHTML = html
  document.body.append(main)
  const el = main.querySelector('[data-snow-ledge]')
  if (!el) throw new Error('no panel')
  snowKey(el, pathname)
  return { el, remove: () => main.remove() }
}

// docs/PLAN-seasonal-touches.md S17

function panelIn(app: string): { el: Element; remove: () => void } {
  const main = document.createElement('main')
  main.innerHTML = `<section><div class="card"></div><div class="card" data-snow-ledge></div></section>`
  document.body.append(main)
  const el = main.querySelector('[data-snow-ledge]')
  if (!el) throw new Error('no panel')
  snowKey(el, `/${app}/some-page`)
  return { el, remove: () => main.remove() }
}

describe('snow kept for the visit', () => {
  it('S17: a panel that leaves the page and comes back keeps its snow', () => {
    const memory = snowMemory<string>()
    const first = panelIn('today')
    memory.set(first.el, 'deep')
    first.remove()
    const again = panelIn('today')
    expect(again.el).not.toBe(first.el)
    expect(memory.get(again.el)).toBe('deep')
    again.remove()
  })

  it('S17: the same spot in another app has its own snow', () => {
    const memory = snowMemory<string>()
    const today = panelIn('today')
    memory.set(today.el, 'deep')
    today.remove()
    const docs = panelIn('docs')
    expect(memory.get(docs.el)).toBeUndefined()
    docs.remove()
  })

  it('S17: other pages in the same app share a panel spot, and a sibling panel has its own', () => {
    const memory = snowMemory<string>()
    const a = panelIn('docs')
    memory.set(a.el, 'deep')
    const sibling = a.el.previousElementSibling
    if (!sibling) throw new Error('no sibling')
    expect(memory.get(sibling)).toBeUndefined()
    a.remove()
  })

  it('S17: another page of the same app finds the same panel spot', () => {
    const memory = snowMemory<string>()
    const html = '<div data-testid="app"><section><div data-snow-ledge></div></section></div>'
    const a = panelAt('/docs/one', html)
    memory.set(a.el, 'deep')
    a.remove()
    const b = panelAt('/docs/two', html)
    expect(memory.get(b.el)).toBe('deep')
    b.remove()
  })

  it('S17: a bar that comes and goes above the app does not lose the snow', () => {
    const memory = snowMemory<string>()
    const a = panelAt(
      '/today',
      '<div data-testid="app"><section><div data-snow-ledge></div></section></div>',
    )
    memory.set(a.el, 'deep')
    a.remove()
    const b = panelAt(
      '/today',
      '<div>offline</div><div data-testid="app"><section><div data-snow-ledge></div></section></div>',
    )
    expect(memory.get(b.el)).toBe('deep')
    b.remove()
  })

  it('S17: two panels on the page at once never share one pile', () => {
    const memory = snowMemory<string>()
    const main = document.createElement('main')
    main.innerHTML = '<form data-snow-ledge></form>'
    document.body.append(main)
    const first = main.querySelector('form')
    if (!first) throw new Error('no panel')
    memory.set(first, 'deep')
    // A new form slides in before it: same spot the first one was keyed by.
    const second = document.createElement('form')
    main.prepend(second)
    expect(memory.get(second)).toBeUndefined()
    expect(memory.get(first)).toBe('deep')
    main.remove()
  })

  it('S17: clearing forgets every panel, and it never holds more than its limit', () => {
    const memory = snowMemory<number>()
    const made: Element[] = []
    for (let i = 0; i < REMEMBERED_MAX + 20; i++) {
      const el = document.createElement('div')
      document.body.append(el)
      made.push(el)
      memory.set(el, i)
    }
    expect(memory.size).toBe(REMEMBERED_MAX)
    const last = made.at(-1)
    if (last) expect(memory.get(last)).toBe(REMEMBERED_MAX + 19)
    memory.clear()
    expect(memory.size).toBe(0)
    for (const el of made) el.remove()
  })
})
