import { describe, expect, it, vi } from 'vitest'
import { setCopyOwner } from './deviceCopy'
import { shareInFlight } from './shareInFlight'

describe('shareInFlight', () => {
  it('shares a pending call, then forgets it once it settles, on success or failure', async () => {
    const ok = vi.fn(async () => 'answer')
    const [a, b] = [shareInFlight('k', ok), shareInFlight('k', ok)]
    expect(await a).toBe('answer')
    expect(await b).toBe('answer')
    expect(ok).toHaveBeenCalledTimes(1)
    await shareInFlight('k', ok)
    expect(ok).toHaveBeenCalledTimes(2)

    const fail = vi.fn(async () => {
      throw new Error('offline')
    })
    await expect(Promise.all([shareInFlight('f', fail), shareInFlight('f', fail)])).rejects.toThrow(
      'offline',
    )
    expect(fail).toHaveBeenCalledTimes(1)
    await expect(shareInFlight('f', fail)).rejects.toThrow('offline')
    expect(fail).toHaveBeenCalledTimes(2)
  })

  it('keeps different keys and different sign-ins apart', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const load = vi.fn(async () => {
      await gate
      return 1
    })
    const first = shareInFlight('x', load)
    const other = shareInFlight('y', load)
    setCopyOwner(null)
    const afterSignOut = shareInFlight('x', load)
    expect(load).toHaveBeenCalledTimes(3)
    release()
    await Promise.all([first, other, afterSignOut])
  })
})
