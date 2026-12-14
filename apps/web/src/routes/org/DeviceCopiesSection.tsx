import { useState } from 'react'
import { sharesApi } from '../../api/shares'
import { org } from '../../brand/product'
import { SettingsBlock, SettingsCard } from '../../components/SettingsCard'
import { setCopiesAllowed } from '../../lib/deviceCopy'
import { useSession } from '../../state/session'

/**
 * Settings → Organization → People: whether members' phones and computers keep a copy of what
 * they read, so it opens with no connection (docs/PLAN-offline.md, B10). On by default; off wipes
 * each device's copy the next time the app starts there. Saved on its own and live at once.
 */
export function DeviceCopiesSection() {
  const { me, setDeviceCopies } = useSession()
  const [on, setOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const value = on ?? (me ? me.settings.deviceCopies !== false : null)
  const change = async (next: boolean) => {
    setBusy(true)
    setError(null)
    try {
      const saved = (await sharesApi.setDeviceCopies(next)).deviceCopies
      setOn(saved)
      setDeviceCopies(saved)
      setCopiesAllowed(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save')
    } finally {
      setBusy(false)
    }
  }
  const who = org() || 'your organization'
  return (
    <section data-testid="org-device-copies" className="flex flex-col gap-4">
      <div>
        <h2 className="font-display text-[1.6rem] leading-tight font-semibold tracking-tight text-ink">
          Offline copies
        </h2>
        <p className="mt-2 text-ink-soft">
          So the app works on a plane or with bad signal, each member’s phone and computer keeps a
          copy of their tasks, notes, Today, and the docs, links and meeting notes they opened in
          the last 30 days (up to 50 MB). Signing out removes it.
        </p>
      </div>
      <SettingsCard flush>
        <SettingsBlock className="flex flex-col gap-4">
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              data-testid="device-copies"
              checked={value === true}
              disabled={value === null || busy}
              onChange={(e) => void change(e.target.checked)}
              className="mt-0.5 accent-[var(--ember)]"
            />
            <span>
              Keep copies on devices for reading offline
              <span className="block text-ink-faint">
                {value
                  ? `On: members of ${who} can open what they used recently with no connection.`
                  : 'Off: devices keep nothing to read offline, and remove what they kept the next time the app opens. Edits made offline are still kept until they’re sent.'}
              </span>
            </span>
          </label>
          {error ? (
            <p role="alert" className="text-sm text-ember-strong">
              {error}
            </p>
          ) : null}
        </SettingsBlock>
      </SettingsCard>
    </section>
  )
}
