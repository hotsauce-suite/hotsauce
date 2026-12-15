// Snow only settles on panels nothing covers (seasonal touches, the Add tile menu over Today's sky).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followScroll, uncovered } from './snowLedges'

function panel(): HTMLElement {
  const el = document.createElement('div')
  document.body.append(el)
  el.getBoundingClientRect = () =>
    ({ left: 100, top: 50, width: 800, height: 100, right: 900, bottom: 150 }) as DOMRect
  return el
}

describe('uncovered', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('takes snow when its whole top edge is its own', () => {
    const el = panel()
    document.elementFromPoint = vi.fn(() => el)
    expect(uncovered(el)).toBe(true)
  })

  it('takes no snow when a menu covers only its left end', () => {
    const el = panel()
    const menu = document.createElement('div')
    document.body.append(menu)
    // The menu spans x 100–400: the left end of the panel, not its middle.
    document.elementFromPoint = vi.fn((x: number) => (x < 400 ? menu : el))
    expect(uncovered(el)).toBe(false)
  })

  it('takes no snow with a list open inside it', () => {
    const el = panel()
    el.innerHTML = '<button aria-expanded="true"></button>'
    document.elementFromPoint = vi.fn(() => el)
    expect(uncovered(el)).toBe(false)
  })
})

describe('followScroll (S16)', () => {
  afterEach(() => vi.useRealTimers())

  it('answers every scroll at once and looks again for panels at most every 120 ms', () => {
    vi.useFakeTimers()
    const onScroll = vi.fn()
    const onRefind = vi.fn()
    const stop = followScroll(onScroll, onRefind)
    const inner = document.createElement('div')
    document.body.append(inner)
    for (let i = 0; i < 5; i++) inner.dispatchEvent(new Event('scroll'))
    expect(onScroll).toHaveBeenCalledTimes(5)
    expect(onRefind).not.toHaveBeenCalled()
    vi.advanceTimersByTime(120)
    expect(onRefind).toHaveBeenCalledTimes(1)
    stop()
    window.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(200)
    expect(onScroll).toHaveBeenCalledTimes(5)
    expect(onRefind).toHaveBeenCalledTimes(1)
    inner.remove()
  })
})
