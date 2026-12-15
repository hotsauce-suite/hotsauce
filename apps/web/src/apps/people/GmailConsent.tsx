import { useUser } from '@clerk/react'
import { useState } from 'react'
export default function GmailConsent() {
  const { isLoaded, user } = useUser()
  const account = user?.externalAccounts.find((a) => a.provider === 'google')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!isLoaded) return null
  if (!account) return <p>Sign in with Google to connect Gmail.</p>
  return (
    <div className="mt-2">
      <p>
        Google will ask for Gmail metadata access. After granting it, return to People → Network and
        choose Sync Gmail again.
      </p>
      <button
        type="button"
        className="mt-2 font-medium text-ember-strong"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          try {
            const result = await account.reauthorize({
              additionalScopes: ['https://www.googleapis.com/auth/gmail.metadata'],
              redirectUrl: new URL('/people', window.location.origin).href,
            })
            const url = result.verification?.externalVerificationRedirectURL
            if (!url) throw new Error('Missing consent URL')
            window.location.assign(url.href)
          } catch {
            setBusy(false)
            setError('Could not start Google consent. Ask your admin to check Gmail access.')
          }
        }}
      >
        Connect {account.emailAddress}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
