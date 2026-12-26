import { useUser } from '@clerk/react'
import { useState } from 'react'
import { product } from '../brand/product'

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly'

function isMacApp(): boolean {
  return typeof window !== 'undefined' && 'hotsauceMacApp' in window
}

export default function GoogleDriveConsent({ onRetry }: { onRetry: () => void }) {
  const { isLoaded, user } = useUser()
  const account = user?.externalAccounts.find((a) => a.provider === 'google')
  const [busy, setBusy] = useState(false)
  const [consentUrl, setConsentUrl] = useState<string | null>(null)
  const [error, setError] = useState('')

  if (!isLoaded) return <p className="text-sm text-ink-faint">Checking Google account…</p>
  if (!account) {
    return (
      <p className="text-sm text-ink-soft">
        Sign in with Google to browse and import files from Google Drive.
      </p>
    )
  }

  const startConsent = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await account.reauthorize({
        additionalScopes: [DRIVE_SCOPE],
        redirectUrl: window.location.href,
      })
      const url = result.verification?.externalVerificationRedirectURL
      if (!url) throw new Error('Missing consent URL')
      if (isMacApp()) {
        // Store the URL so the member always has a direct user-gesture link if WKWebView blocks
        // window.open after an async await.
        setConsentUrl(url.href)
        window.open(url.href, '_blank', 'noopener')
        setBusy(false)
      } else {
        window.location.assign(url.href)
      }
    } catch {
      setBusy(false)
      setError(
        'Couldn’t start Google Drive approval. Ask your admin to make sure Google Drive access is enabled.',
      )
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-soft">
        Google will ask for read-only access to your Google Drive so you can browse and import files
        into {product()}. {product()} never changes or deletes files in your Drive.
      </p>
      {consentUrl ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full text-sm text-ink">
            Approve Google Drive access in your browser, then return here and continue.
          </p>
          <a
            href={consentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg bg-ember px-3 py-1.5 text-sm font-medium text-paper hover:bg-ember-strong"
          >
            Open Google in browser
          </a>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg border border-ash px-3 py-1.5 text-sm text-ink hover:bg-paper-sunk"
          >
            I’ve approved — continue
          </button>
        </div>
      ) : (
        <div>
          <button
            type="button"
            disabled={busy}
            onClick={startConsent}
            data-testid="google-drive-connect"
            className="rounded-lg bg-ember px-3.5 py-1.5 text-sm font-medium text-paper hover:bg-ember-strong disabled:opacity-60"
          >
            {busy ? 'Opening Google…' : `Connect Google Drive (${account.emailAddress})`}
          </button>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
    </div>
  )
}
