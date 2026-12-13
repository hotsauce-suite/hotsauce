import { afterEach, describe, expect, it, vi } from 'vitest'
import { withDraftLock } from './draftsIdb'

describe('withDraftLock', () => {
  const originalLocks = navigator.locks

  afterEach(() => {
    Object.defineProperty(navigator, 'locks', {
      value: originalLocks,
      configurable: true,
    })
  })

  it('uses navigator.locks.request when available', async () => {
    const request = vi.fn(async (_name: string, cb: () => Promise<string>) => cb())
    Object.defineProperty(navigator, 'locks', {
      value: { request },
      configurable: true,
    })
    const out = await withDraftLock('hotsauce-send-waiting', async () => 'done')
    expect(out).toBe('done')
    expect(request).toHaveBeenCalledWith('hotsauce-send-waiting', expect.any(Function))
  })

  it('falls back cleanly when navigator.locks is unavailable', async () => {
    Object.defineProperty(navigator, 'locks', {
      value: undefined,
      configurable: true,
    })
    await expect(withDraftLock('hotsauce-send-waiting', async () => 42)).resolves.toBe(42)
  })
})
