// docs/PLAN-speed-cost-hunt.md requirement 5: background refreshes wait while the page is hidden
// and catch up once, at once, when it's visible again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshWhileVisible, whenVisible } from './pageVisibility'

let state: DocumentVisibilityState = 'visible'
function show(next: DocumentVisibilityState) {
  state = next
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  state = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('refreshWhileVisible', () => {
  it('refreshes every interval while the page is visible', () => {
    const refresh = vi.fn()
    const r = refreshWhileVisible(refresh, 60_000)
    vi.advanceTimersByTime(3 * 60_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    r.stop()
  })

  it('skips while hidden, then refreshes once, at once, when visible again', () => {
    const refresh = vi.fn()
    const r = refreshWhileVisible(refresh, 60_000)
    show('hidden')
    vi.advanceTimersByTime(60 * 60_000)
    expect(refresh).not.toHaveBeenCalled()
    show('visible')
    expect(refresh).toHaveBeenCalledTimes(1)
    // And the timer carries on as before.
    vi.advanceTimersByTime(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    r.stop()
  })

  it('a short hide with nothing due refreshes nothing on return', () => {
    const refresh = vi.fn()
    const r = refreshWhileVisible(refresh, 60_000)
    show('hidden')
    vi.advanceTimersByTime(30_000)
    show('visible')
    expect(refresh).not.toHaveBeenCalled()
    r.stop()
  })

  it('a poke runs now when visible; pokes while hidden become one refresh on return', () => {
    const refresh = vi.fn()
    const r = refreshWhileVisible(refresh, 60_000)
    r.poke()
    expect(refresh).toHaveBeenCalledTimes(1)
    show('hidden')
    r.poke()
    r.poke()
    vi.advanceTimersByTime(2 * 60_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    show('visible')
    expect(refresh).toHaveBeenCalledTimes(2)
    r.stop()
  })

  it('a throttled tick just after coming back does not load a second time', () => {
    const refresh = vi.fn()
    const r = refreshWhileVisible(refresh, 60_000)
    show('hidden')
    vi.advanceTimersByTime(30_000)
    // A tick falls due while hidden and waits.
    vi.advanceTimersByTime(30_000)
    expect(refresh).toHaveBeenCalledTimes(0)
    // Back just before the next tick: one catch-up run, and the tick a moment later is skipped.
    vi.advanceTimersByTime(59_000)
    show('visible')
    expect(refresh).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    // The tick after that runs as usual.
    vi.advanceTimersByTime(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    r.stop()
  })

  it('after stop, nothing runs, not even a refresh that was waiting', () => {
    const refresh = vi.fn()
    const r = refreshWhileVisible(refresh, 60_000)
    show('hidden')
    vi.advanceTimersByTime(60_000)
    r.stop()
    show('visible')
    vi.advanceTimersByTime(5 * 60_000)
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('whenVisible', () => {
  it('runs now when visible, or once when the page comes back, and can be cancelled', () => {
    const now = vi.fn()
    whenVisible(now)
    expect(now).toHaveBeenCalledTimes(1)

    show('hidden')
    const later = vi.fn()
    whenVisible(later)
    expect(later).not.toHaveBeenCalled()
    show('visible')
    show('hidden')
    show('visible')
    expect(later).toHaveBeenCalledTimes(1)

    show('hidden')
    const cancelled = vi.fn()
    whenVisible(cancelled)()
    show('visible')
    expect(cancelled).not.toHaveBeenCalled()
  })
})
