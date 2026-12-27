import { forgetForYou } from '../apps/for-you/store'
import { reloadDelight } from '../lib/delight'
import { reloadSeasonal } from '../lib/seasons'
import { forgetMemberPhotos } from '../profile/memberPhotos'
import { forgetPhotos } from '../profile/photo'
import { reloadRailWide } from '../rail/railWide'
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { setAuthHeaders, setUnauthorizedHandler } from '../api/client'
import { resetFeedbackForTests } from '../api/feedback'
import { hotsauceSocket } from '../api/ws'
import { resetTemplates } from '../apps/meetings/components/common'
import { resetFolders } from '../apps/meetings/folders/store'
import { forgetPins } from '../apps/pins'
import { resetBreaksForTests } from '../breaks/breaks'
import { resetBreakSettingsForTests } from '../breaks/settings'
import { resetRecipes } from '../components/recipes/store'
import { resetConnectionForTests } from '../lib/connection'
import { resetDeviceCopyForTests } from '../lib/deviceCopy'
import { resetMusicForTests } from '../music/player'
import { resetMockApi, server, TEST_USER } from './mockServer'

// jsdom gaps that CodeMirror and cmdk touch.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
}
Range.prototype.getBoundingClientRect = () => new DOMRect()
Element.prototype.scrollIntoView = () => {}
// jsdom has no canvas: say so quietly instead of logging "not implemented" (the winter snow).
HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }) as MediaQueryList

// Requests a test started but never awaited (a page that loads on mount, then unmounts) still
// answer after the file's last test. Answered once jsdom is gone, React's setState throws
// "window is not defined" and fails the whole run, so the file waits for them before closing.
// A request counts until its body is read to the end or dropped: a streamed answer (Ask) keeps
// arriving after fetch itself has resolved.
let inFlight = 0
const DRAIN_LIMIT_MS = 2_000

function countedUntilRead(res: Response, done: () => void): Response {
  if (!res.body) {
    done()
    return res
  }
  const body = res.body.pipeThrough(
    new TransformStream({ flush: done, cancel: () => done() } as Transformer),
  )
  const counted = new Response(body, res)
  for (const key of ['url', 'redirected', 'type'] as const) {
    Object.defineProperty(counted, key, { value: res[key] })
  }
  return counted
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' })
  const fetchThroughMsw = globalThis.fetch
  globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
    inFlight++
    let settled = false
    const done = () => {
      if (!settled) inFlight--
      settled = true
    }
    try {
      return countedUntilRead(await fetchThroughMsw(...args), done)
    } catch (err) {
      done()
      throw err
    }
  }
})

beforeEach(() => {
  resetMockApi()
  setAuthHeaders(() => ({ 'x-hearth-dev-user': TEST_USER }))
})

afterEach(async () => {
  cleanup()
  await resetDeviceCopyForTests()
  hotsauceSocket.stop()
  setUnauthorizedHandler(null)
  localStorage.clear()
  reloadRailWide()
  forgetPhotos()
  forgetMemberPhotos()
  reloadDelight()
  reloadSeasonal()
  resetMusicForTests()
  resetRecipes()
  resetTemplates()
  resetFolders()
  resetBreaksForTests()
  resetBreakSettingsForTests()
  forgetPins()
  forgetForYou()
  resetFeedbackForTests()
  // A test that cut the network leaves the app "offline"; the next one starts online.
  resetConnectionForTests(async () => true)
})

afterAll(async () => {
  const until = Date.now() + DRAIN_LIMIT_MS
  while (inFlight > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 10))
  // Let the callers' then-handlers run while the page environment still exists.
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))
  server.close()
})
