import { setDelight, useDelight } from '../lib/delight'
import { writeSwitchFx } from '../lib/switchFx'
import { SettingsCard, settingsRowPad } from './SettingsCard'
import { useSwitchFxPrefs } from './useSwitchFx'

// Settings → Appearance: the ripple (and optional sound) when switching tools
// (docs/PLAN-switch-ripple.md R6).

function Switch({
  title,
  detail,
  checked,
  testId,
  onChange,
}: {
  title: string
  detail: string
  checked: boolean
  testId: string
  onChange: (on: boolean) => void
}) {
  return (
    <label className={`flex cursor-pointer items-center gap-3 ${settingsRowPad}`}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-ink">{title}</span>
        <span className="block text-sm text-ink-soft">{detail}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)}
        className="size-5 accent-ember"
      />
    </label>
  )
}

export function SwitchFxSettings() {
  const prefs = useSwitchFxPrefs()
  const delight = useDelight()
  return (
    <SettingsCard flush testId="switch-fx-settings" className="mt-6">
      <Switch
        title="Ripple when switching tools"
        detail="A liquid ripple runs from your click across the window when you open another tool. Skipped when your device is set to reduce motion."
        checked={prefs.ripple}
        testId="switch-fx-ripple"
        onChange={(ripple) => writeSwitchFx({ ripple })}
      />
      <Switch
        title="Play a soft sound when switching tools"
        detail="A quiet tick. Stays silent while anything is recording."
        checked={prefs.sound}
        testId="switch-fx-sound"
        onChange={(sound) => writeSwitchFx({ sound })}
      />
      {/* The pepper and the logo's wobble (docs/PLAN-rail-account-menu.md, requirement 17). */}
      <Switch
        title="Pepper in the left bar"
        detail="A small pepper keeps you company at the bottom of the left bar and hops when you finish a task or a recording, and the logo wobbles under your pointer. Movement is skipped when your device is set to reduce motion."
        checked={delight}
        testId="delight-switch"
        onChange={setDelight}
      />
    </SettingsCard>
  )
}
