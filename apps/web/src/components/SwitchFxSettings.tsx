import { setDelight, useDelight } from '../lib/delight'
import { SEASONAL_CHOICES, useSeasonalChoice, writeSeasonal } from '../lib/seasons'
import { writeSwitchFx } from '../lib/switchFx'
import { writeWinSounds } from '../lib/winSounds'
import { SettingsCard, settingsRowPad } from './SettingsCard'
import { useSwitchFxPrefs } from './useSwitchFx'
import { useWinSoundsOn } from './useWinSounds'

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
  const wins = useWinSoundsOn()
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
      {/* docs/PLAN-win-sounds.md R5. */}
      <Switch
        title="Play a calm sound for small wins"
        detail="A short, quiet sound when you finish a task, send a comment or clear the last thing in Needs you, in the sound style you chose for Dictate (Soft when Dictate's sounds are off). Only for your own actions, and silent while anything is recording. Kept on this device."
        checked={wins}
        testId="win-sounds"
        onChange={writeWinSounds}
      />
      {/* The pepper and the logo's wobble (docs/PLAN-rail-account-menu.md, requirement 17). */}
      <Switch
        title="Pepper in the left bar"
        detail="A small pepper keeps you company at the bottom of the left bar and hops when you finish a task or a recording (in the wide bar it stands bigger and dances now and then), and the logo wobbles under your pointer. Turning it off turns off the seasonal touches too. Movement is skipped when your device is set to reduce motion."
        checked={delight}
        testId="delight-switch"
        onChange={setDelight}
      />
      <SeasonalRow disabled={!delight} />
    </SettingsCard>
  )
}

/** docs/PLAN-seasonal-touches.md S1: Auto, Still or Off, saved per member. */
function SeasonalRow({ disabled }: { disabled: boolean }) {
  const choice = useSeasonalChoice()
  return (
    <div className={`flex flex-wrap items-center gap-3 ${settingsRowPad}`}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-ink">Seasonal touches</span>
        <span className="block text-sm text-ink-soft">
          In winter, snow falls and settles on panels, empty Ask boxes frost over, Pepper wears a
          hat and string lights hang in December. Still keeps the pictures without movement, and so
          does your device&rsquo;s reduce motion setting. Your choice follows you across devices.
        </span>
      </span>
      <fieldset
        data-testid="seasonal-choice"
        disabled={disabled}
        className="flex shrink-0 rounded-lg border border-ash p-0.5 disabled:opacity-50"
      >
        <legend className="sr-only">Seasonal touches</legend>
        {SEASONAL_CHOICES.map((option) => (
          <label
            key={option.value}
            className={`cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium has-[:focus-visible]:shadow-[var(--focus-ring)] ${
              choice === option.value ? 'bg-ember-wash text-ember-strong' : 'text-ink-soft'
            }`}
          >
            <input
              type="radio"
              name="seasonal-touches"
              value={option.value}
              data-testid={`seasonal-${option.value}`}
              checked={choice === option.value}
              onChange={() => writeSeasonal(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </fieldset>
    </div>
  )
}
