import { sendViewApi } from '../../api/send'

const FLUSH_INTERVAL_MS = 5_000
const IDLE_CUTOFF_MS = 60_000

/** Start after the page renders. Flush remaining active time on page change or close. */
export function trackRenderedPage(token: string, page: number) {
  let activeStart: number | null = null
  let lastInteraction = Date.now()
  let accumulatedMs = 0
  let entered = false

  const enter = () => {
    if (document.hidden) return
    lastInteraction = Date.now()
    activeStart = lastInteraction
    if (!entered) {
      entered = true
      void sendViewApi.track(token, page, 0)
    }
  }
  enter()

  const harvest = () => {
    if (activeStart === null) return
    const now = Date.now()
    const cappedEnd = Math.min(now, lastInteraction + IDLE_CUTOFF_MS)
    if (cappedEnd > activeStart) {
      accumulatedMs += cappedEnd - activeStart
    }
    activeStart = document.hidden ? null : now
  }

  const flush = (useBeacon: boolean) => {
    harvest()
    if (accumulatedMs <= 0) return
    const delta = accumulatedMs
    accumulatedMs = 0
    if (useBeacon) sendViewApi.trackBeacon(token, page, delta)
    else void sendViewApi.track(token, page, delta)
  }

  const onInteract = () => {
    const now = Date.now()
    if (document.hidden) return
    if (activeStart === null) enter()
    else if (now - lastInteraction > IDLE_CUTOFF_MS) {
      harvest()
      activeStart = now
    }
    lastInteraction = now
  }

  const onVisibility = () => {
    if (document.hidden) {
      flush(true)
      activeStart = null
    } else {
      enter()
    }
  }

  const onPageHide = () => flush(true)

  const timer = window.setInterval(() => flush(false), FLUSH_INTERVAL_MS)

  window.addEventListener('pointerdown', onInteract, { passive: true })
  window.addEventListener('keydown', onInteract, { passive: true })
  window.addEventListener('wheel', onInteract, { passive: true })
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onPageHide)

  return () => {
    window.clearInterval(timer)
    window.removeEventListener('pointerdown', onInteract)
    window.removeEventListener('keydown', onInteract)
    window.removeEventListener('wheel', onInteract)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', onPageHide)
    flush(true)
  }
}
