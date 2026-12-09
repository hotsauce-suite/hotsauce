// docs/PLAN-mac-update-push.md R2: the server's "new Mac build" event reaches the socket's
// listeners, and checkMacUpdate asks the app's bridge to look now.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hotsauceSocket } from '../api/ws'
import { mockApi } from '../test/mockServer'
import { checkMacUpdate } from './macUpdate'

type Handlers = Record<string, { postMessage(m: unknown): Promise<unknown> }>

afterEach(() => {
  hotsauceSocket.stop()
  delete (window as { webkit?: unknown }).webkit
})

describe('a new Mac build, pushed', () => {
  it('reaches the socket listeners', async () => {
    hotsauceSocket.start()
    const heard = vi.fn()
    const off = hotsauceSocket.onMacApp(heard)
    await vi.waitFor(() => {
      mockApi().broadcast({ type: 'mac-app', version: '0.80.0', build: '187' })
      expect(heard).toHaveBeenCalledWith({ type: 'mac-app', version: '0.80.0', build: '187' })
    })
    off()
  })

  it('asks the Mac app to check for its update now', async () => {
    const postMessage = vi.fn(async () => ({ state: 'downloading', version: '0.80.0' }))
    ;(window as { webkit?: { messageHandlers: Handlers } }).webkit = {
      messageHandlers: { hotsauceMacUpdate: { postMessage } },
    }
    expect(await checkMacUpdate()).toEqual({ state: 'downloading', version: '0.80.0' })
    expect(postMessage).toHaveBeenCalledWith('check')
  })
})
