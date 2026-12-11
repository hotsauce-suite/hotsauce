import { type FormEvent, useEffect, useState } from 'react'
import { type DictationDevice, dictationApi } from '../api/dictation'
import { product } from '../brand/product'
import { Icon } from './Icon'

const help = 'https://hotsauce.work/help/iphone-dictation'

/** A Copy button for one value; says Copied for a moment. */
function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        // A server on plain http has no clipboard; say so rather than doing nothing.
        const write =
          navigator.clipboard?.writeText(value) ?? Promise.reject(new Error('no clipboard'))
        void write.then(
          () => setCopied('yes'),
          () => setCopied('no'),
        )
        setTimeout(() => setCopied(null), 2000)
      }}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-ash-strong px-2.5 text-sm text-ink hover:border-ember"
    >
      <Icon name={copied === 'yes' ? 'check' : 'copy'} className="size-3.5" />
      {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Couldn’t copy' : 'Copy'}
    </button>
  )
}

function Value({ value, label }: { value: string; label: string }) {
  return (
    <div className="mt-1.5 flex items-center gap-3 rounded-lg border border-ash bg-paper-raised px-3 py-2">
      <span className="min-w-0 flex-1 font-mono text-xs break-all text-ink-soft select-all">
        {value}
      </span>
      <CopyValue value={value} label={label} />
    </div>
  )
}

/**
 * Settings → Apps, iPhone dictation (docs/PLAN-iphone-dictation.md R6): connects an iPhone, whose
 * key an Apple Shortcuts shortcut uses to send a recording and copy back the written-up text, with
 * the steps to make the shortcut and put it on Back Tap, the Action Button or Control Center.
 */
export function IphoneDictationCard({ origin = window.location.origin }: { origin?: string }) {
  const [iphones, setIphones] = useState<DictationDevice[] | null>(null)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('My iPhone')
  const [key, setKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const app = product()
  const address = `${origin}/api/dictation/transcribe`

  useEffect(() => {
    let cancelled = false
    dictationApi.devices('iphone').then(
      (list) => {
        if (!cancelled) setIphones(list)
      },
      () => {
        if (!cancelled) setIphones([])
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  const connect = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const { token, ...device } = await dictationApi.connectIphone(name.trim() || 'My iPhone')
      setIphones((list) => [device, ...(list ?? [])])
      setKey(token)
      setNaming(false)
      setError(null)
    } catch {
      setError('Couldn’t connect an iPhone. Try again.')
    }
  }
  const disconnect = async (iphone: DictationDevice) => {
    try {
      await dictationApi.revoke(iphone.id)
      setIphones((list) => list?.filter((p) => p.id !== iphone.id) ?? null)
      setError(null)
    } catch {
      setError(`Couldn’t disconnect ${iphone.name}. Try again.`)
    }
  }

  return (
    <section
      id="iphone-dictation"
      aria-labelledby="iphone-dictation-title"
      data-testid="iphone-dictation"
      className="scroll-mt-6 rounded-xl border border-ash bg-paper-raised/60 p-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Icon name="mic" className="size-5 shrink-0 text-ember" />
        <span className="min-w-0 flex-1 basis-56">
          <h3 id="iphone-dictation-title" className="font-medium text-ink">
            iPhone dictation
          </h3>
          <span className="block text-sm text-ink-soft">
            Two taps on the back of your iPhone (or the Action Button), talk, tap to stop: {app}{' '}
            writes it up with your word lists and puts it on the clipboard to paste anywhere.
          </span>
        </span>
        {!naming && !key ? (
          <button
            type="button"
            onClick={() => setNaming(true)}
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-ash-strong px-4 text-sm text-ink hover:border-ember"
          >
            Connect an iPhone
          </button>
        ) : null}
      </div>

      {naming ? (
        <form onSubmit={(e) => void connect(e)} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="min-w-0 flex-1 basis-56 text-sm text-ink">
            Name this iPhone
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              className="mt-1 block h-10 w-full rounded-lg border border-ash-strong bg-paper px-3 text-base"
            />
          </label>
          <button
            type="submit"
            className="h-10 rounded-lg bg-ember px-4 text-sm font-medium text-paper hover:bg-ember-strong"
          >
            Connect
          </button>
          <button
            type="button"
            onClick={() => setNaming(false)}
            className="h-10 rounded-lg px-3 text-sm text-ink-soft hover:text-ink"
          >
            Cancel
          </button>
        </form>
      ) : null}

      {key ? (
        <div
          data-testid="iphone-dictation-steps"
          className="mt-4 space-y-4 border-t border-ash/70 pt-4 text-sm text-ink"
        >
          <p className="text-ink-soft">
            On the iPhone, open the Shortcuts app and make a new shortcut called “Dictate”. This key
            is shown only now: copy it into the shortcut before you press Done. It can only dictate
            as you, so don’t share the shortcut with anyone; Disconnect below stops it.
          </p>
          <ol className="list-decimal space-y-3 pl-5">
            <li>
              Add <b>Record Audio</b>. Tap its arrow and set Start Recording to <b>Immediately</b>{' '}
              and Finish Recording to <b>On Tap</b>.
            </li>
            <li>
              Add <b>Get Contents of URL</b> and paste this address:
              <Value value={address} label="Copy the address" />
            </li>
            <li>
              Tap its arrow. Set Method to <b>POST</b>. Under Headers add one: Key{' '}
              <b>Authorization</b>, and as its Text this key:
              <Value value={`Bearer ${key}`} label="Copy the key" />
              Set Request Body to <b>File</b> and pick <b>Recorded Audio</b>.
            </li>
            <li>
              Add <b>Get Dictionary Value</b>: Value for <b>text</b> in Contents of URL.
            </li>
            <li>
              Add <b>Copy to Clipboard</b>. If you like, add <b>Show Notification</b> with the
              Dictionary Value to see what was copied.
            </li>
          </ol>
          <div>
            <p className="font-medium">Start it with one move</p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5">
              <li>
                <b>Back Tap</b>, any iPhone 8 or newer: Settings → Accessibility → Touch → Back Tap
                → Double Tap → Dictate.
              </li>
              <li>
                <b>Action Button</b>, iPhone 15 Pro and newer: Settings → Action Button → Shortcut →
                Dictate.
              </li>
              <li>
                <b>Control Center</b>: open it, tap +, Add a Control, Shortcut → Dictate.
              </li>
            </ul>
          </div>
          <p className="text-ink-soft">
            Try it: double-tap the back of the phone, say a sentence, tap Stop, then paste. If
            nothing pastes, run Dictate from the Shortcuts app to see what went wrong.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => setKey(null)}
              className="h-9 rounded-lg bg-ember px-4 text-sm font-medium text-paper hover:bg-ember-strong"
            >
              Done
            </button>
            <a
              href={help}
              target="_blank"
              rel="noreferrer"
              className="text-sm underline decoration-ash-strong underline-offset-2 hover:text-ink"
            >
              Step-by-step help
            </a>
          </div>
        </div>
      ) : null}

      {iphones && iphones.length > 0 ? (
        <div className="mt-4 border-t border-ash/70 pt-3">
          <h4 className="text-sm font-medium text-ink">Your iPhones</h4>
          <ul data-testid="iphone-dictation-devices" className="mt-1 divide-y divide-ash/70">
            {iphones.map((iphone) => (
              <li key={iphone.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-ink">{iphone.name}</p>
                  <p className="text-xs text-ink-faint">
                    {iphone.lastUsedAt
                      ? `Last dictated ${new Date(iphone.lastUsedAt).toLocaleString()}`
                      : 'Not used yet'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void disconnect(iphone)}
                  aria-label={`Disconnect ${iphone.name}`}
                  className="rounded-md px-2 py-1 text-sm text-ink-soft hover:bg-rust-wash hover:text-ember-strong"
                >
                  Disconnect
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
    </section>
  )
}
