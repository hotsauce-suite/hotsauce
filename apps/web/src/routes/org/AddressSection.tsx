import { useId, useState } from 'react'
import {
  type AddressCheckResult,
  type AddressState,
  addressApi,
  type OrgState,
} from '../../api/org'
import { primaryButton, secondaryButton } from '../../apps/meetings/components/common'
import { product } from '../../brand/product'
import { Icon } from '../../components/Icon'
import { SettingsBlock, SettingsCard } from '../../components/SettingsCard'
import { CopyValue, inputClass, messageOf } from './fields'

/**
 * Settings → Organization → Workspace → Address (docs/PLAN-change-address.md R10): where this
 * instance lives, the old addresses that forward to it, and the guided move to a new address. The
 * checks run on the server, which can reach the new address and Clerk; the switch restarts it.
 */
export function AddressSection({
  state,
  onState,
}: {
  state: OrgState
  onState: (next: OrgState) => void
}) {
  const a = state.address
  if (!a) return null
  return (
    <section data-testid="org-address" className="flex flex-col gap-4">
      <div>
        <h2 className="font-display text-[1.6rem] leading-tight font-semibold tracking-tight text-ink">
          Address
        </h2>
        <p className="mt-2 text-ink-soft">
          Where everyone opens this workspace. You can move it to a new address: the old one keeps
          forwarding, and the Mac app, browser extensions and AI tools follow by themselves.
        </p>
      </div>
      <SettingsCard flush>
        <SettingsBlock className="flex flex-col gap-3">
          <p className="text-sm text-ink" data-testid="address-current">
            Lives at{' '}
            <a className="font-medium underline" href={a.url}>
              {a.url.replace(/^https?:\/\//, '')}
            </a>
            {a.movedHere && a.envUrl && a.envUrl.replace(/\/+$/, '') !== a.url ? (
              <span className="text-ink-faint">
                {' '}
                (moved here in Settings; this wins over PUBLIC_URL in the server’s environment)
              </span>
            ) : null}
          </p>
          <OldAddresses address={a} />
        </SettingsBlock>
      </SettingsCard>
      {a.pending ? (
        <PendingMove address={a} onState={onState} />
      ) : (
        <ChangeAddress address={a} state={state} />
      )}
    </section>
  )
}

function OldAddresses({ address }: { address: AddressState }) {
  const [error, setError] = useState<string | null>(null)
  const [restarting, setRestarting] = useState(false)
  if (address.oldHosts.length === 0) return null
  const remove = async (host: string) => {
    setError(null)
    try {
      await addressApi.removeOld(host)
      setRestarting(true)
      setTimeout(() => window.location.reload(), 4000)
    } catch (err) {
      setError(messageOf(err))
    }
  }
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <p className="text-ink-soft">These old addresses forward here:</p>
      <ul className="flex flex-col gap-1" data-testid="address-old">
        {address.oldHosts.map((o) => (
          <li key={o.host} className="flex items-center gap-3">
            <code className="font-mono text-xs text-ink">{o.host}</code>
            {o.setBy === 'host' ? (
              <span className="text-xs text-ink-faint">set by the server’s environment</span>
            ) : (
              <button
                type="button"
                className="text-xs text-ink-faint underline hover:text-ink"
                disabled={restarting}
                onClick={() => void remove(o.host)}
              >
                Stop forwarding
              </button>
            )}
          </li>
        ))}
      </ul>
      {restarting ? <p className="text-ink-faint">Restarting…</p> : null}
      {error ? (
        <p role="alert" className="text-ember-strong">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function PendingMove({
  address,
  onState,
}: {
  address: AddressState
  onState: (s: OrgState) => void
}) {
  const p = address.pending
  const [error, setError] = useState<string | null>(null)
  if (!p) return null
  return (
    <div
      data-testid="address-pending"
      className="flex flex-col gap-3 rounded-xl border border-ember/40 bg-ember-wash p-4 text-sm text-ink"
    >
      <p>
        <strong>Ready to switch to {p.url.replace(/^https:\/\//, '')}.</strong> Now change the
        domain in Clerk. The moment Clerk answers at{' '}
        <code className="font-mono">{p.clerkHost}</code>, {product()} switches by itself and
        restarts. Clerk signs everyone out when you confirm, you included: afterwards, open{' '}
        <a className="underline" href={p.url}>
          {p.url}
        </a>{' '}
        and sign in again. If Clerk hasn’t moved in two hours, this is called off.
      </p>
      {p.error ? (
        <p role="alert" className="text-ember-strong" data-testid="address-pending-error">
          Clerk moved, but {product()} couldn’t switch: {p.error}. Set the new address in the
          server’s environment instead (see the help page), or call this off.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <a
          className={`${primaryButton} h-9`}
          href="https://dashboard.clerk.com/last-active?path=domains"
          target="_blank"
          rel="noreferrer"
        >
          Open Clerk’s domain settings
        </a>
        <button
          type="button"
          className={`${secondaryButton} h-9`}
          data-testid="address-cancel"
          onClick={() =>
            void addressApi
              .cancelPending()
              .then(onState, (err: unknown) => setError(messageOf(err)))
          }
        >
          Call it off
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-ember-strong">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const STATE_ICON = { ok: 'check', todo: 'forward', fail: 'close', manual: 'help' } as const
const STATE_TONE = {
  ok: 'text-moss',
  todo: 'text-ember-strong',
  fail: 'text-ember-strong',
  manual: 'text-ink-faint',
} as const

function ChangeAddress({ address, state }: { address: AddressState; state: OrgState }) {
  const inputId = useId()
  const keyId = useId()
  const [input, setInput] = useState('')
  const [pastedKey, setPastedKey] = useState('')
  const [allowDomain, setAllowDomain] = useState(false)
  const [result, setResult] = useState<AddressCheckResult | null>(null)
  const [busy, setBusy] = useState<'idle' | 'checking' | 'switching' | 'arming'>('idle')
  const [phase, setPhase] = useState<'idle' | 'restarting' | 'slow'>('idle')
  const [error, setError] = useState<string | null>(null)
  const domainsLocked = Boolean(state.lockedByEnv.allowedDomains)

  const check = async () => {
    setError(null)
    setBusy('checking')
    try {
      setResult(await addressApi.check(input, pastedKey.trim() || undefined))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('idle')
    }
  }

  const switchNow = async (when: 'now' | 'when-clerk-moves') => {
    if (!result?.url) return
    setError(null)
    setBusy(when === 'now' ? 'switching' : 'arming')
    try {
      const res = await addressApi.move({
        url: result.url,
        ...(pastedKey.trim() ? { clerkPublishableKey: pastedKey.trim() } : {}),
        allowEmailDomain: allowDomain,
        when,
      })
      if (res.pending) {
        window.location.reload()
        return
      }
      setPhase('restarting')
      const moved = await waitForMove(res.url)
      if (moved) window.location.assign(`${res.url}/settings/organization`)
      else setPhase('slow')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('idle')
    }
  }

  const keyNeeded = result?.needsClerkKey && !pastedKey.trim()
  const canSwitchNow = Boolean(result?.ready && result.signInReady && !keyNeeded)
  const canArm = Boolean(result?.ready && !result.signInReady && !keyNeeded)

  return (
    <SettingsCard flush>
      <SettingsBlock className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-sm font-medium text-ink">
            Move to a new address
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={inputId}
              data-testid="address-input"
              className={inputClass}
              placeholder="hotsauce.example.com"
              autoComplete="off"
              spellCheck={false}
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                setResult(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && input.trim()) void check()
              }}
            />
            <button
              type="button"
              data-testid="address-check"
              className={`${secondaryButton} h-10 shrink-0`}
              disabled={!input.trim() || busy !== 'idle'}
              onClick={() => void check()}
            >
              {busy === 'checking' ? 'Checking…' : result ? 'Check again' : 'Check'}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-ink-faint">
            Nothing changes until you switch. Check as often as you like while you set up each step.
          </p>
        </div>

        {result ? (
          <ol className="flex flex-col gap-3" data-testid="address-checks">
            {result.checks.map((c) => (
              <li
                key={c.id}
                data-testid={`address-check-${c.id}`}
                data-state={c.state}
                className="flex gap-2.5 text-sm"
              >
                <Icon
                  name={STATE_ICON[c.state]}
                  className={`mt-0.5 size-4 shrink-0 ${STATE_TONE[c.state]}`}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{c.title}</p>
                  <p className="text-ink-soft">{c.detail}</p>
                  {c.copy ? <CopyValue value={c.copy} /> : null}
                  {c.link ? (
                    <a
                      className="mt-1 inline-block text-xs underline text-ink-soft hover:text-ink"
                      href={c.link}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open it
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        ) : null}

        {result?.url && (result.needsClerkKey || pastedKey) ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={keyId} className="text-sm font-medium text-ink">
              New Clerk publishable key
            </label>
            <input
              id={keyId}
              data-testid="address-clerk-key"
              className={`${inputClass} font-mono text-sm`}
              placeholder="pk_live_…"
              spellCheck={false}
              value={pastedKey}
              onChange={(e) => setPastedKey(e.target.value)}
            />
            <p className="text-xs text-ink-faint">
              In Clerk: Configure → API keys, after changing the domain. Then press Check again.
            </p>
          </div>
        ) : null}

        {result?.url && result.emailDomain && !result.emailDomainAllowed ? (
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              data-testid="address-allow-domain"
              className="mt-1"
              checked={allowDomain}
              disabled={domainsLocked}
              onChange={(e) => setAllowDomain(e.target.checked)}
            />
            <span>
              Also let @{result.emailDomain} email addresses sign in
              {domainsLocked ? (
                <span className="text-ink-faint">
                  {' '}
                  (who can sign in is set by the server’s environment: change it there)
                </span>
              ) : null}
            </span>
          </label>
        ) : null}

        {result?.url ? (
          <div className="flex flex-wrap items-center gap-3">
            {canArm ? (
              <button
                type="button"
                data-testid="address-arm"
                className={`${primaryButton} h-10`}
                disabled={busy !== 'idle'}
                onClick={() => void switchNow('when-clerk-moves')}
              >
                {busy === 'arming' ? 'Getting ready…' : 'Switch when Clerk moves'}
              </button>
            ) : (
              <button
                type="button"
                data-testid="address-switch"
                className={`${primaryButton} h-10`}
                disabled={!canSwitchNow || busy !== 'idle' || phase !== 'idle'}
                onClick={() => void switchNow('now')}
              >
                {busy === 'switching' || phase === 'restarting'
                  ? 'Switching…'
                  : 'Switch to the new address'}
              </button>
            )}
            <span className="text-xs text-ink-faint">
              {canArm
                ? `Then change the domain in Clerk; ${product()} switches by itself when Clerk answers.`
                : canSwitchNow
                  ? `Restarts the server (about ten seconds) and opens ${result.url.replace(/^https:\/\//, '')}.`
                  : 'Switching unlocks once the new address reaches this server.'}
            </span>
          </div>
        ) : null}

        {phase === 'slow' ? (
          <p role="status" className="text-sm text-ink">
            The server is slow to come back. Open{' '}
            <a className="underline" href={result?.url ?? address.url}>
              {result?.url}
            </a>{' '}
            in a minute.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-ember-strong">
            {error}
          </p>
        ) : null}
      </SettingsBlock>
    </SettingsCard>
  )
}

/**
 * Waits for the restart, then for the server to say it lives at `url`. The old address keeps
 * answering the API, so this asks it rather than the new address (which a browser may not reach
 * across origins).
 */
async function waitForMove(url: string, timeoutMs = 60_000): Promise<boolean> {
  const started = Date.now()
  await new Promise((r) => setTimeout(r, 1500))
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' })
      if (res.ok) {
        const body = (await res.json()) as { publicUrl?: string }
        if (body.publicUrl?.replace(/\/+$/, '') === url) return true
      }
    } catch {
      // Still restarting.
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  return false
}
