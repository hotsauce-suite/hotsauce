import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { secondaryButton } from '../../apps/meetings/components/common'
import { product } from '../../brand/product'
import { SettingsBlock, SettingsCard } from '../../components/SettingsCard'
import { chordFromKey, chordRefusal } from '../../lib/macScreenshotShortcut'
import {
  type MacScreenshotSettings,
  type MacSettingKey,
  type MacSettings,
  type MacSettingsAction,
  type MacSettingsBridge,
  type MacSettingValues,
  macSettingsBridge,
} from '../../lib/macSettings'
import {
  MacActionButton,
  MacAppNoteCard,
  MacBridgeStatus,
  MacRow,
  MacSection,
  MacSwitchRow,
  settingsSectionTitle,
  useMacSettingsState,
} from './macSettingsUi'

/**
 * `/settings/screenshots`: Mac screenshot shortcut, save folder, clipboard/save/preview toggles.
 * Outside the Mac app, explains that Screenshots live in the Mac app with a link to get it.
 */
export default function ScreenshotsSettingsPage({
  bridge = macSettingsBridge(),
}: {
  bridge?: MacSettingsBridge | null
}) {
  useEffect(() => {
    document.title = `Screenshots · Settings · ${product()}`
  }, [])

  if (!bridge) {
    return (
      <div data-testid="settings-screenshots">
        <MacAppNoteCard
          title="Screenshots"
          testId="settings-screenshots-absent"
          standalone
          description={`Capture, annotate, redact and share screenshots from any app with ⌥⇧4 using the ${product()} Mac app.`}
        />
      </div>
    )
  }

  return <MacScreenshotsForm bridge={bridge} />
}

function MacScreenshotsForm({ bridge }: { bridge: MacSettingsBridge }) {
  const { settings, failed, busy, change, act } = useMacSettingsState(bridge)

  if (!settings) {
    return <MacBridgeStatus title="Screenshots" failed={failed} testId="settings-screenshots" />
  }

  if (!settings.screenshots) {
    return (
      <div data-testid="settings-screenshots" data-state="ready">
        <section aria-labelledby="screenshots-upgrade-title" className="scroll-mt-6">
          <h2 id="screenshots-upgrade-title" className={settingsSectionTitle}>
            Screenshots
          </h2>
          <SettingsCard>
            <SettingsBlock className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-1 text-sm text-ink-soft">
                Update the {product()} Mac app to set up Screenshots here.
              </p>
              <Link to="/settings/updates" className={`${secondaryButton} h-9 shrink-0`}>
                Check for updates
              </Link>
            </SettingsBlock>
          </SettingsCard>
        </section>
      </div>
    )
  }

  return (
    <div data-testid="settings-screenshots" data-state="ready">
      {failed === 'change' ? (
        <p role="alert" data-testid="settings-mac-error" className="mb-3 text-sm text-ember">
          That didn’t change. Try again.
        </p>
      ) : null}
      <ScreenshotsSection shots={settings.screenshots} busy={busy} change={change} act={act} />
    </div>
  )
}

function ScreenshotsSection({
  shots,
  busy,
  change,
  act,
}: {
  shots: MacScreenshotSettings
  busy: boolean
  change: <K extends MacSettingKey>(
    key: K,
    value: MacSettingValues[K],
  ) => Promise<MacSettings | null>
  act: (action: MacSettingsAction) => Promise<MacSettings | null>
}) {
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const record = (e: React.KeyboardEvent) => {
    if (!recording) return
    // Tab on its own still moves on, so the keyboard is never trapped here.
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      setRecording(false)
      return
    }
    e.preventDefault()
    if (e.key === 'Escape') {
      setRecording(false)
      setProblem(null)
      return
    }
    const chord = chordFromKey(e)
    if (!chord) return // modifiers only so far
    const refusal = chordRefusal(chord)
    if (refusal) {
      setProblem(refusal)
      return
    }
    setRecording(false)
    setProblem(null)
    if (chord === shots.shortcut) return
    void change('screenshotShortcut', chord).then((next) => {
      // The Mac has the last word: say so if it kept the old shortcut.
      const kept = next?.screenshots?.shortcut
      if (kept && kept !== chord) setProblem(`That shortcut can’t be used, so it’s still ${kept}.`)
    })
  }

  return (
    <MacSection id="screenshots" title="Screenshots" standalone>
      <MacRow
        label="Screenshot shortcut"
        hint="Press it in any app, then drag, click a window, or click the desktop. Press it again to stop."
      >
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="mac-screenshot-shortcut"
            aria-label={
              recording
                ? 'Press the new screenshot shortcut'
                : `Screenshot shortcut ${shots.shortcut}. Change`
            }
            aria-pressed={recording}
            aria-disabled={busy}
            onClick={() => {
              if (busy) return
              setProblem(null)
              setRecording((r) => !r)
            }}
            onKeyDown={record}
            onBlur={() => setRecording(false)}
            className={`${secondaryButton} h-9 min-w-24 font-mono ${recording ? 'ring-2 ring-ember' : ''}`}
          >
            {recording ? 'Press keys…' : shots.shortcut}
          </button>
          {shots.shortcut !== shots.defaultShortcut ? (
            <MacActionButton action="resetScreenshotShortcut" busy={busy} onAct={act}>
              Reset to {shots.defaultShortcut}
            </MacActionButton>
          ) : null}
        </div>
      </MacRow>
      {problem ? (
        <p
          role="alert"
          data-testid="mac-screenshot-shortcut-problem"
          className="px-4 py-2 text-sm text-ember"
        >
          {problem}
        </p>
      ) : null}
      <MacRow label="Save screenshots to" hint={shots.folder} testId="mac-screenshot-folder">
        <div className="flex shrink-0 items-center gap-2">
          <MacActionButton
            action="chooseScreenshotFolder"
            busy={busy}
            onAct={act}
            label="Choose the screenshots folder"
          >
            Choose…
          </MacActionButton>
          <MacActionButton action="showScreenshotFolder" busy={busy} onAct={act}>
            Show in Finder
          </MacActionButton>
        </div>
      </MacRow>
      <MacSwitchRow
        id="screenshotCopy"
        label="Copy to the clipboard"
        hint="Ready to paste the moment you take it."
        on={shots.copy}
        busy={busy}
        onChange={(v) => void change('screenshotCopy', v)}
      />
      <MacSwitchRow
        id="screenshotSave"
        label="Save to the folder"
        on={shots.save}
        busy={busy}
        onChange={(v) => void change('screenshotSave', v)}
      />
      <MacSwitchRow
        id="screenshotPreview"
        label="Show the preview"
        hint="A small preview in the corner for a few seconds, with Edit, Copy, Share and Pin."
        on={shots.preview}
        busy={busy}
        onChange={(v) => void change('screenshotPreview', v)}
      />
    </MacSection>
  )
}
