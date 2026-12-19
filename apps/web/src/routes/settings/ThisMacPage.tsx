import { useEffect } from 'react'
import { Link } from 'react-router'
import { isVoiceEdition, product } from '../../brand/product'
import { type MacSettingsBridge, macSettingsBridge } from '../../lib/macSettings'
import {
  MacActionButton,
  MacPermissionRow,
  MacRow,
  MacSection,
  MacSwitchRow,
  settingsSectionTitle,
  useMacSettingsState,
} from './macSettingsUi'

/**
 * `/settings/mac`: Mac-level app behavior and macOS permissions (docs/PLAN-one-settings.md).
 * Tool-specific Mac settings live under Tools (Dictate, Meetings, Screenshots).
 */
export default function ThisMacPage({
  bridge = macSettingsBridge(),
}: {
  bridge?: MacSettingsBridge | null
}) {
  useEffect(() => {
    document.title = `This Mac · Settings · ${product()}`
  }, [])
  if (!bridge) return <NotInMacApp />
  return <MacSettingsForm bridge={bridge} />
}

function NotInMacApp() {
  return (
    <div data-testid="settings-mac-absent">
      <h2 className={settingsSectionTitle}>This Mac</h2>
      <p className="mt-2 text-ink-soft">
        These settings are in the {product()} Mac app: opening at login, menu bar icon, Dock badge
        and macOS permissions. Open Settings there, or{' '}
        <Link to="/settings/apps" className="text-ember underline underline-offset-2">
          get the Mac app
        </Link>
        .
      </p>
    </div>
  )
}

function MacSettingsForm({ bridge }: { bridge: MacSettingsBridge }) {
  const { settings, failed, busy, change, act } = useMacSettingsState(bridge)

  if (!settings) {
    return (
      <div data-testid="settings-mac" data-state={failed ? 'failed' : 'loading'}>
        <h2 className={settingsSectionTitle}>This Mac</h2>
        <p className="mt-2 text-ink-soft" role="status">
          {failed
            ? `The ${product()} app didn’t answer. Close Settings and open it again.`
            : 'Loading…'}
        </p>
      </div>
    )
  }

  const p = settings.permissions
  const voice = isVoiceEdition()

  return (
    <div data-testid="settings-mac" data-state="ready">
      <p className="text-ink-soft">
        Settings for the {product()} app on this Mac. They stay on this Mac; your other devices keep
        their own. Settings for{' '}
        <Link to="/settings/dictate" className="text-ember-strong underline">
          Dictate
        </Link>
        {voice ? ' and ' : ', '}
        <Link to="/settings/meetings" className="text-ember-strong underline">
          Meetings
        </Link>
        {voice ? null : (
          <>
            {' '}
            and{' '}
            <Link to="/settings/screenshots" className="text-ember-strong underline">
              Screenshots
            </Link>
          </>
        )}{' '}
        are under Tools.
      </p>
      {failed === 'change' ? (
        <p role="alert" data-testid="settings-mac-error" className="mt-3 text-sm text-ember">
          That didn’t change. Try again.
        </p>
      ) : null}

      <MacSection id="app" title="App">
        <MacSwitchRow
          id="openAtLogin"
          label="Open at login"
          on={settings.openAtLogin}
          busy={busy}
          onChange={(v) => void change('openAtLogin', v)}
        />
        <MacSwitchRow
          id="showInMenuBar"
          label="Show in menu bar"
          hint={
            settings.showInMenuBar && settings.menuBarIconHidden
              ? `macOS is hiding the icon. On a MacBook the camera notch can cover it: ⌘-drag it to the right, or turn on ${product()} under System Settings → Menu Bar.`
              : `Without it, open ${product()} from Applications or the Dock.`
          }
          on={settings.showInMenuBar}
          busy={busy}
          onChange={(v) => void change('showInMenuBar', v)}
        />
        {!voice && settings.needsYouCount !== null ? (
          <MacSwitchRow
            id="needsYouCount"
            label="Show the Needs you count"
            hint="How many things need you, from the top of Today, on the Dock icon and beside the menu bar icon. The menu bar menu lists them either way."
            on={settings.needsYouCount}
            busy={busy}
            onChange={(v) => void change('needsYouCount', v)}
          />
        ) : null}
      </MacSection>

      <MacSection id="permissions" title="Permissions">
        <MacPermissionRow
          label="Microphone"
          detail="To hear you while you hold the key."
          granted={p.microphone}
          action="allowMicrophone"
          busy={busy}
          onAct={act}
        />
        <MacPermissionRow
          label="Accessibility"
          detail="To see the key in every app and paste for you."
          granted={p.accessibility}
          action="allowAccessibility"
          busy={busy}
          onAct={act}
        />
        {!voice ? (
          <MacPermissionRow
            label="Location"
            detail="For the weather where you are on Today. Rounded to about a kilometre."
            granted={p.location}
            action="allowLocation"
            busy={busy}
            onAct={act}
          />
        ) : null}
        <MacPermissionRow
          label="Notifications"
          detail="For meeting reminders and the offer to take notes on a call."
          granted={p.notifications === 'on'}
          action="allowNotifications"
          busy={busy}
          onAct={act}
        />
        <MacRow label="First-run steps" hint="Walks through them again. Nothing is reset.">
          <MacActionButton action="runSetup" busy={busy} onAct={act}>
            Run setup again
          </MacActionButton>
        </MacRow>
      </MacSection>
    </div>
  )
}
