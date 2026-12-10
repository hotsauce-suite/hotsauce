// Seasonal touches (docs/PLAN-seasonal-touches.md), mounted once in the app shell. Marks <html>
// with the season so styles can add frost and the like without any script, and draws the
// moving parts: falling snow and the string lights.

import { useEffect } from 'react'
import { useLive } from '../../apps/meetings/live/liveState'
import { tellMacSeason } from './mac'
import { Snowfall } from './Snowfall'
import { StringLights } from './StringLights'
import { useSeason } from './useSeason'

export function SeasonalTouches() {
  const season = useSeason()
  const live = useLive()
  const { look, winter, lights } = season

  useEffect(() => {
    const root = document.documentElement
    if (winter) root.setAttribute('data-season', 'winter')
    else root.removeAttribute('data-season')
    if (look !== 'off' && (winter || lights)) root.setAttribute('data-seasonal', look)
    else root.removeAttribute('data-seasonal')
    return () => {
      root.removeAttribute('data-season')
      root.removeAttribute('data-seasonal')
    }
  }, [look, winter, lights])

  // The Mac app's Dock icon wears a snow cap in winter, unless seasonal touches are off (S9).
  const dockSnow = winter && look !== 'off'
  useEffect(() => {
    tellMacSeason(dockSnow)
  }, [dockSnow])

  return (
    <>
      {winter ? (
        <Snowfall still={look === 'still'} heavy={season.heavy} paused={live !== null} />
      ) : null}
      {lights ? <StringLights /> : null}
    </>
  )
}
