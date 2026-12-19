import { afterEach, expect, it, vi } from 'vitest'
import { sendViewApi } from '../../api/send'
import { trackRenderedPage } from './pageTracking'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('does not count a rendered page closed in the background', () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const track = vi.spyOn(sendViewApi, 'track').mockResolvedValue(undefined)
  const beacon = vi.spyOn(sendViewApi, 'trackBeacon').mockImplementation(() => {})
  const stop = trackRenderedPage('token', 1)
  vi.advanceTimersByTime(10_000)
  window.dispatchEvent(new Event('pagehide'))
  stop()
  expect(track).not.toHaveBeenCalled()
  expect(beacon).not.toHaveBeenCalled()
})

it('counts entry once on first visibility and flushes only the visible time', () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const track = vi.spyOn(sendViewApi, 'track').mockResolvedValue(undefined)
  const beacon = vi.spyOn(sendViewApi, 'trackBeacon').mockImplementation(() => {})
  const stop = trackRenderedPage('token', 2)
  vi.advanceTimersByTime(5_000)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(1_000)
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(10_000)
  stop()
  expect(track).toHaveBeenCalledTimes(1)
  expect(track).toHaveBeenCalledWith('token', 2, 0)
  expect(beacon).toHaveBeenCalledTimes(1)
  expect(beacon).toHaveBeenCalledWith('token', 2, 1000)
})
