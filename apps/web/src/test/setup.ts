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

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))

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
  resetFolders()
  resetBreaksForTests()
  resetBreakSettingsForTests()
  forgetPins()
  forgetForYou()
  resetFeedbackForTests()
  // A test that cut the network leaves the app "offline"; the next one starts online.
  resetConnectionForTests(async () => true)
})

afterAll(() => server.close())
