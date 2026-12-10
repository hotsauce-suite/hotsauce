// The season in effect on this device right now (docs/PLAN-seasonal-touches.md S1, S2, S4).

import { useEffect, useState } from 'react'
import { sunPlace } from '../../apps/today/sky/followSun'
import { useSkyWeather } from '../../apps/today/sky/skyState'
import { useDelight } from '../../lib/delight'
import {
  lightsAt,
  lookFor,
  type SeasonalLook,
  snowingIn,
  useSeasonalChoice,
  winterAt,
} from '../../lib/seasons'

export interface Season {
  look: SeasonalLook
  winter: boolean
  lights: boolean
  /** S4: it is snowing where the member is, by the weather Today shows. */
  heavy: boolean
}

const REDUCE = '(prefers-reduced-motion: reduce)'

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    try {
      return window.matchMedia(REDUCE).matches
    } catch {
      return false
    }
  })
  useEffect(() => {
    let media: MediaQueryList
    try {
      media = window.matchMedia(REDUCE)
    } catch {
      return
    }
    const change = () => setReduced(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return reduced
}

/** The clock, read again every ten minutes so a season starts without a reload. */
function useTenMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10 * 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

export function useSeason(): Season {
  const choice = useSeasonalChoice()
  const delight = useDelight()
  const reduced = useReducedMotion()
  const now = useTenMinuteClock()
  const symbol = useSkyWeather()
  const look = lookFor(choice, delight, reduced)
  const lat = sunPlace()?.lat ?? null
  const shown = look !== 'off'
  return {
    look,
    winter: shown && winterAt(now, lat),
    lights: shown && lightsAt(now),
    heavy: snowingIn(symbol),
  }
}
