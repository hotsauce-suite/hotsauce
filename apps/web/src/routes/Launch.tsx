import { Navigate, useSearchParams } from 'react-router'
import { isVoiceEdition } from '../brand/product'
import { TOUCH_QUERY, useMediaQuery } from '../hooks/useMediaQuery'

/**
 * `/`: Today (the home page), except in Voice edition (always Meetings home) or when the
 * home-screen icon opens the full suite on a phone or tablet (`start_url` is `/?launch=home`),
 * which goes straight to recording a voice note.
 */
export function Launch() {
  const [params] = useSearchParams()
  const touch = useMediaQuery(TOUCH_QUERY)
  if (isVoiceEdition()) return <Navigate to="/meetings" replace />
  const home = params.get('launch') === 'home'
  return <Navigate to={home && touch ? '/dictate/voice' : '/today'} replace />
}
