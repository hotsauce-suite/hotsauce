import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router'
import { api, request } from '../api/client'
import { dictationApi } from '../api/dictation'
import { useAuthState } from '../auth/AuthContext'
import { product } from '../brand/product'
import { shownEmail } from '../lib/myEmails'
import {
  iosCallback,
  iosDeclined,
  isPhoneState,
  phoneAppFrom,
  phoneCallback,
  phoneDeclined,
} from '../lib/phone'
import { DesktopPage } from './DesktopPage'

/**
 * Opened by the Android app in its Chrome shell after sign-in: allow this phone's home-screen
 * widgets to show your Hotsauce (docs/PLAN-android.md R5). A click is required, so a link from
 * anywhere else connects nothing; the app takes the token only with the nonce it sent.
 */
export default function PhoneConnectRoute() {
  const auth = useAuthState()
  const location = useLocation()
  const params = new URLSearchParams(location.search)
  const state = params.get('state')
  const ios = phoneAppFrom(params.get('app')) === 'ios'
  const workspace = ios && params.get('view') === 'workspace'
  const today = ios && params.get('view') === 'today'
  const [email, setEmail] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const [phase, setPhase] = useState<'confirm' | 'working' | 'done'>('confirm')
  const [link, setLink] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (auth.status !== 'signed-in') return
    api
      .me()
      .then((me) => setEmail(shownEmail(me.principal) ?? me.principal.email))
      .catch(() => {})
  }, [auth.status])

  if (auth.status === 'loading') return null
  if (!isPhoneState(state)) {
    return (
      <DesktopPage title="Connect your phone">
        <p className="text-ink-soft">
          This link didn’t come from the app. Open {product()} on your phone to connect it.
        </p>
      </DesktopPage>
    )
  }
  if (auth.status === 'signed-out') {
    return <Navigate to="/sign-in" replace state={{ from: location.pathname + location.search }} />
  }

  const allow = async () => {
    setPhase('working')
    setError(null)
    try {
      const { token } = workspace
        ? await request<{ token: string }>('/api/tokens/iphone', { method: 'POST' })
        : today
          ? await dictationApi.connectPhone('iPhone Today')
          : ios
            ? await dictationApi.connectIphone('iPhone')
            : await dictationApi.connectPhone('Android phone', recording)
      const callback = ios ? iosCallback(state, token) : phoneCallback(state, token)
      setLink(callback)
      setPhase('done')
      window.location.href = callback
    } catch (err) {
      setPhase('confirm')
      setError(err instanceof Error ? err.message : 'That didn’t work. Try again.')
    }
  }

  if (phase === 'done') {
    return (
      <DesktopPage title="Phone connected">
        <p className="text-ink-soft">
          {workspace
            ? 'Return to your workspace on this iPhone.'
            : today
              ? 'Return to Today on your iPhone.'
              : ios
                ? `Back in the ${product()} app, turn on its keyboard to dictate anywhere.`
                : `Your widgets will fill in shortly. Long-press your home screen, tap Widgets and find ${product()} to add one.`}
        </p>
        {link ? (
          <a
            href={link}
            className="mt-6 inline-flex rounded-lg bg-ember px-4 py-2.5 font-medium text-paper-raised shadow-sm hover:bg-ember-strong"
          >
            Back to {product()}
          </a>
        ) : null}
      </DesktopPage>
    )
  }

  return (
    <DesktopPage
      title={
        workspace
          ? 'Connect your workspace on this iPhone?'
          : today
            ? 'Show Today on this iPhone?'
            : ios
              ? `Let this iPhone dictate?`
              : `Show ${product()} on your home screen?`
      }
    >
      <p className="text-ink-soft">
        {workspace ? (
          <>
            Allow this iPhone to read your calendar, people, meetings and files, search, record
            meetings, create and edit tasks and notes, and register for alerts
            {email ? (
              <>
                {' '}
                as <strong>{email}</strong>
              </>
            ) : null}
            . Only connect a phone you control.
          </>
        ) : today ? (
          <>
            Let this iPhone show your next meeting, due tasks and weather
            {email ? (
              <>
                {' '}
                for <strong>{email}</strong>
              </>
            ) : null}
            , and mark tasks complete. This does not enable dictation.
          </>
        ) : ios ? (
          <>
            The {product()} keyboard on this iPhone will turn what you say into clean text, with
            your word lists
            {email ? (
              <>
                , as <span className="font-medium text-ink">{email}</span>
              </>
            ) : null}
            .
          </>
        ) : email ? (
          <>
            Let this phone show your next meeting, tasks and weather and mark tasks complete for{' '}
            <span className="font-medium text-ink">{email}</span>.
          </>
        ) : (
          'Let this phone show your next meeting, tasks and weather and mark tasks complete.'
        )}
      </p>
      {!ios && (
        <label className="mt-4 flex items-start gap-2 text-ink">
          <input
            type="checkbox"
            className="mt-1"
            checked={recording}
            disabled={phase === 'working'}
            onChange={(event) => setRecording(event.target.checked)}
          />
          Also allow recording voice notes and in-person meetings, including with the screen off.
        </label>
      )}
      <button
        type="button"
        onClick={allow}
        disabled={phase === 'working'}
        className="mt-6 w-full rounded-lg bg-ember px-4 py-3 font-medium text-paper-raised shadow-sm hover:bg-ember-strong disabled:opacity-60"
      >
        {phase === 'working' ? 'Connecting…' : 'Allow'}
      </button>
      <a
        href={ios ? iosDeclined(state) : phoneDeclined(state)}
        className="mt-3 block w-full rounded-lg px-4 py-3 text-center font-medium text-ink-soft hover:bg-paper-sunk"
      >
        Not now
      </a>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
      <p className="mt-4 text-sm text-ink-faint">
        {workspace
          ? 'Disconnect from the app or revoke iPhone Workspace under personal tokens in Settings.'
          : today
            ? 'Disconnect Today any time from the iPhone app.'
            : ios
              ? `It can only dictate. You can disconnect it any time from the app or Settings → ${product()} Apps.`
              : 'The phone can’t read your docs or notes. You can disconnect it any time from the app.'}
      </p>
    </DesktopPage>
  )
}
