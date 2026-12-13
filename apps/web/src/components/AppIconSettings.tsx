import { useState } from 'react'
import { sunPlace } from '../apps/today/sky/followSun'
import {
  APP_ICON_CHOICES,
  type AppIconChoice,
  iconFiles,
  inMacApp,
  lookFor,
  useAppIconChoice,
  writeAppIcon,
} from '../lib/appIcon'
import { SettingsBlock, SettingsCard } from './SettingsCard'

// Settings → Appearance: the app icon for this device (docs/PLAN-app-icon.md I1, I7).

/** The picture a choice shows today. In the Mac app, Standard is its dark tile. */
function previewOf(choice: AppIconChoice, now: Date, mac: boolean): string {
  if (choice === 'standard' && mac) return iconFiles('dark').preview
  return iconFiles(lookFor(choice, now, sunPlace()?.lat ?? null)).preview
}

export function AppIconSettings() {
  const choice = useAppIconChoice()
  const [now] = useState(() => new Date())
  const mac = inMacApp()
  return (
    <fieldset data-testid="app-icon-picker" className="mt-8">
      <legend className="font-display text-[1.25rem] font-semibold tracking-tight">App icon</legend>
      <p className="mt-1 text-sm text-ink-soft">
        {mac
          ? 'The icon in your Dock on this Mac. It changes right away.'
          : 'The icon in your browser tab on this device, and when you install the app here.'}{' '}
        An icon already on a phone's home screen updates when the phone next checks, or when you add
        it again.
      </p>
      <SettingsCard>
        <SettingsBlock>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {APP_ICON_CHOICES.map((option) => {
              const on = choice === option.value
              return (
                <label
                  key={option.value}
                  title={option.hint}
                  className={`flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border p-2 text-sm transition-colors has-[:focus-visible]:shadow-[var(--focus-ring)] ${
                    on
                      ? 'border-ember bg-paper-raised font-medium text-ink shadow-sm'
                      : 'border-transparent text-ink-soft hover:text-ink'
                  }`}
                >
                  <input
                    type="radio"
                    name="app-icon"
                    value={option.value}
                    checked={on}
                    data-testid={`app-icon-${option.value}`}
                    onChange={() => writeAppIcon(option.value)}
                    className="sr-only"
                  />
                  <img
                    src={previewOf(option.value, now, mac)}
                    alt=""
                    width={48}
                    height={48}
                    className="size-12 rounded-[22%]"
                  />
                  {option.label}
                </label>
              )
            })}
          </div>
        </SettingsBlock>
      </SettingsCard>
    </fieldset>
  )
}
