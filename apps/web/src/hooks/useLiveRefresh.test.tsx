// docs/PLAN-speed-cost-hunt.md requirement 5: Today's refreshes (the 60 s timer and the socket's
// changes) wait while the page is hidden and catch up once when it's visible again.
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ChangedEvent, hotsauceSocket } from '../api/ws'
import { mockApi } from '../test/mockServer'
import { useLiveRefresh } from './useLiveRefresh'

let state: DocumentVisibilityState = 'visible'
function show(next: DocumentVisibilityState) {
  state = next
  document.dispatchEvent(new Event('visibilitychange'))
}
const changed: ChangedEvent = {
  type: 'changed',
  space: 'team',
  headOid: 'abc',
  paths: ['docs/a.md'],
}

beforeEach(() => {
  state = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
})
afterEach(() => {
  vi.useRealTimers()
  hotsauceSocket.stop()
})

describe('useLiveRefresh', () => {
  it('loads at once and every minute while visible; hidden, it waits and catches up once', () => {
    vi.useFakeTimers()
    const load = vi.fn()
    const { unmount } = renderHook(() => useLiveRefresh(load, { everyMs: 60_000 }))
    expect(load).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2 * 60_000)
    expect(load).toHaveBeenCalledTimes(3)

    show('hidden')
    vi.advanceTimersByTime(60 * 60_000)
    expect(load).toHaveBeenCalledTimes(3)
    show('visible')
    expect(load).toHaveBeenCalledTimes(4)

    unmount()
    vi.advanceTimersByTime(5 * 60_000)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('holds server changes while hidden and loads once on return', async () => {
    hotsauceSocket.start()
    const heard = vi.fn()
    const off = hotsauceSocket.onChanged(heard)
    // The socket is connected once a broadcast reaches it.
    await vi.waitFor(() => {
      mockApi().broadcast(changed)
      expect(heard).toHaveBeenCalled()
    })
    const load = vi.fn()
    renderHook(() => useLiveRefresh(load, { everyMs: 60_000, debounceMs: 10 }))
    expect(load).toHaveBeenCalledTimes(1)

    // Visible: a change loads (after the debounce).
    heard.mockClear()
    mockApi().broadcast(changed)
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))

    // Hidden: changes are heard but nothing loads.
    show('hidden')
    heard.mockClear()
    mockApi().broadcast(changed)
    mockApi().broadcast(changed)
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2))
    await new Promise((r) => setTimeout(r, 50))
    expect(load).toHaveBeenCalledTimes(2)

    show('visible')
    expect(load).toHaveBeenCalledTimes(3)
    off()
  })
})
