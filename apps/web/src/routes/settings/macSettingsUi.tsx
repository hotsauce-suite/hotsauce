import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { secondaryButton } from '../../apps/meetings/components/common'
import { product } from '../../brand/product'
import {
  SettingsBlock,
  SettingsCard,
  SettingsRow,
  settingsRowClass,
} from '../../components/SettingsCard'
import {
  type MacSettingKey,
  type MacSettings,
  type MacSettingsAction,
  type MacSettingsBridge,
  type MacSettingValues,
  macSettingsAction,
  readMacSettings,
  setMacSetting,
} from '../../lib/macSettings'

export const settingsSectionTitle = 'font-display text-[1.6rem] font-semibold tracking-tight'

export interface MacSettingsController {
  settings: MacSettings | null
  failed: 'read' | 'change' | null
  busy: boolean
  change: <K extends MacSettingKey>(
    key: K,
    value: MacSettingValues[K],
  ) => Promise<MacSettings | null>
  act: (action: MacSettingsAction) => Promise<MacSettings | null>
}

/**
 * Shared state hook for Settings pages that read and write Mac app settings over the bridge.
 * Every change waits for the Mac's answer and renders what came back, not what was asked.
 */
export function useMacSettingsState(bridge: MacSettingsBridge | null): MacSettingsController {
  const [settings, setSettings] = useState<MacSettings | null>(null)
  const [failed, setFailed] = useState<'read' | 'change' | null>(null)
  const [busy, setBusy] = useState(false)
  // One change at a time. Controls stay enabled (aria-disabled only), so the one in use keeps
  // keyboard focus while the Mac answers.
  const busyRef = useRef(false)

  const take = useCallback((next: MacSettings | null, kind: 'read' | 'change') => {
    if (next) {
      setSettings(next)
      setFailed(null)
    } else {
      setFailed(kind)
    }
  }, [])

  useEffect(() => {
    if (!bridge) return
    let live = true
    const read = () =>
      readMacSettings(bridge).then((s) => {
        if (live) take(s, 'read')
      })
    void read()
    // Back from System Settings or the Mac's own dialogs: show what changed there.
    window.addEventListener('focus', read)
    return () => {
      live = false
      window.removeEventListener('focus', read)
    }
  }, [bridge, take])

  const run = async (ask: () => Promise<MacSettings | null>): Promise<MacSettings | null> => {
    if (!bridge || busyRef.current) return null
    busyRef.current = true
    setBusy(true)
    try {
      const next = await ask()
      take(next, 'change')
      return next
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const change = <K extends MacSettingKey>(key: K, value: MacSettingValues[K]) =>
    run(() => (bridge ? setMacSetting(key, value, bridge) : Promise.resolve(null)))

  const act = (action: MacSettingsAction) =>
    run(() => (bridge ? macSettingsAction(action, bridge) : Promise.resolve(null)))

  return { settings, failed, busy, change, act }
}

export function MacSection({
  id,
  title,
  standalone = false,
  children,
}: {
  id: string
  title: string
  standalone?: boolean
  children: ReactNode
}) {
  return (
    <section
      id={`mac-${id}`}
      aria-labelledby={`mac-${id}-title`}
      className={standalone ? 'scroll-mt-6' : 'mt-10 scroll-mt-6 first:mt-6'}
    >
      <h2 id={`mac-${id}-title`} className={settingsSectionTitle}>
        {title}
      </h2>
      <SettingsCard>{children}</SettingsCard>
    </section>
  )
}

export const MacRow = SettingsRow

export function MacSwitchRow(props: {
  id: string
  label: string
  hint?: string
  on: boolean
  busy: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <label className={`${settingsRowClass} cursor-pointer sm:flex-row`}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-ink">{props.label}</span>
        {props.hint ? <span className="block text-sm text-ink-soft">{props.hint}</span> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-checked={props.on}
        data-testid={`mac-${props.id}`}
        checked={props.on}
        aria-disabled={props.busy}
        onChange={(e) => props.onChange(e.target.checked)}
        className="size-5 accent-ember"
      />
    </label>
  )
}

export function MacPermissionRow(props: {
  label: string
  detail: string
  granted: boolean
  action: MacSettingsAction
  busy: boolean
  onAct: (action: MacSettingsAction) => void
}) {
  return (
    <div
      className={settingsRowClass}
      data-testid={`mac-permission-${props.label.toLowerCase()}`}
      data-granted={props.granted}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-ink">{props.label}</span>
        <span className="block text-sm text-ink-soft">{props.detail}</span>
      </span>
      {props.granted ? (
        <span className="text-sm text-ink-soft">Allowed</span>
      ) : (
        <MacActionButton
          action={props.action}
          busy={props.busy}
          onAct={props.onAct}
          label={`Allow ${props.label}`}
        >
          Allow…
        </MacActionButton>
      )}
    </div>
  )
}

export function MacActionButton({
  action,
  busy,
  onAct,
  label,
  children,
}: {
  action: MacSettingsAction
  busy: boolean
  /** The button's name for screen readers, when its text alone doesn't say what it's for. */
  label?: string
  onAct: (action: MacSettingsAction) => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      data-testid={`mac-action-${action}`}
      aria-label={label}
      aria-disabled={busy}
      onClick={() => onAct(action)}
      className={`${secondaryButton} h-9 shrink-0`}
    >
      {children}
    </button>
  )
}

export function MacBridgeStatus({
  title,
  failed,
  testId,
}: {
  title: string
  failed: 'read' | 'change' | null
  testId: string
}) {
  return (
    <div data-testid={testId} data-state={failed ? 'failed' : 'loading'}>
      <h2 className={settingsSectionTitle}>{title}</h2>
      <p className="mt-2 text-ink-soft" role="status">
        {failed
          ? `The ${product()} app didn’t answer. Close Settings and open it again.`
          : 'Loading…'}
      </p>
    </div>
  )
}

export function MacAppNoteCard({
  title,
  description,
  testId,
  standalone = false,
}: {
  title: string
  description: string
  testId?: string
  standalone?: boolean
}) {
  return (
    <section
      aria-labelledby={testId ? `${testId}-title` : undefined}
      data-testid={testId}
      className={standalone ? 'scroll-mt-6' : 'mt-12 scroll-mt-6'}
    >
      <h2 id={testId ? `${testId}-title` : undefined} className={settingsSectionTitle}>
        {title}
      </h2>
      <SettingsCard>
        <SettingsBlock className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 text-sm text-ink-soft sm:flex-1">{description}</p>
          <Link to="/settings/apps#mac-app" className={`${secondaryButton} h-9 shrink-0`}>
            Get the Mac app
          </Link>
        </SettingsBlock>
      </SettingsCard>
    </section>
  )
}
