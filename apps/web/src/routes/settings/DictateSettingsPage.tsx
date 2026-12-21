import { useEffect, useState } from 'react'
import { dictationApi } from '../../api/dictation'
import { DictateModels } from '../../apps/dictate/DictateModels'
import { DictateModesSection } from '../../apps/dictate/DictateModesSection'
import { DictateShortcuts } from '../../apps/dictate/DictateShortcuts'
import { product } from '../../brand/product'
import { SettingsCard } from '../../components/SettingsCard'
import {
  HISTORY_DAYS,
  type HistoryDays,
  HOTKEYS,
  type HotkeyId,
  LIVE_TEXT_MODES,
  type LiveTextMode,
  type MacSettingsBridge,
  MOUSE_BUTTONS,
  type MouseButton,
  macSettingsBridge,
  QUIET_AUDIO,
  type QuietAudio,
  type WriteOutHotkey,
} from '../../lib/macSettings'
import { type SpeechModelBridge, speechModelBridge } from '../../lib/macSpeechModel'
import { isMyEmail, shownEmail } from '../../lib/myEmails'
import { useOptionalSession } from '../../state/session'
import { DictationKeyTest } from './DictationKeyTest'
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
 * `/settings/dictate`: every Dictate setting in one place — synced models, send key and sounds,
 * plus this Mac's shortcut, microphone, history and connection when inside the Mac app.
 */
export default function DictateSettingsPage({
  bridge = macSettingsBridge(),
  speechModel = speechModelBridge(),
}: {
  bridge?: MacSettingsBridge | null
  speechModel?: SpeechModelBridge | null
}) {
  useEffect(() => {
    document.title = `Dictate · Settings · ${product()}`
  }, [])

  return (
    <div data-testid="settings-dictate">
      <section id="dictate-models" aria-labelledby="dictate-models-title" className="scroll-mt-6">
        <h2 id="dictate-models-title" className={settingsSectionTitle}>
          Models
        </h2>
        <p className="mt-2 text-ink-soft">
          What hears you and what tidies your words. Your choice applies to your dictations only, on
          every Mac and in the browser.
        </p>
        <DictateModels speechModel={speechModel} />
      </section>

      <section
        id="dictate-shortcuts"
        aria-labelledby="dictate-shortcuts-title"
        className="mt-12 scroll-mt-6"
      >
        <h2 id="dictate-shortcuts-title" className={settingsSectionTitle}>
          Send key and sounds
        </h2>
        <p className="mt-2 text-ink-soft">Yours only, synced across the browser and every Mac.</p>
        <SettingsCard>
          <DictateShortcuts compact />
        </SettingsCard>
      </section>

      <section
        id="dictate-modes"
        aria-labelledby="dictate-modes-title"
        className="mt-12 scroll-mt-6"
      >
        <h2 id="dictate-modes-title" className={settingsSectionTitle}>
          Per-app modes
        </h2>
        <p className="mt-2 text-ink-soft">
          Automatically switch how your dictations are formatted based on which Mac app you’re
          writing in. Stored in your personal space.
        </p>
        <SettingsCard>
          <DictateModesSection />
        </SettingsCard>
      </section>

      <section
        id="dictate-style"
        aria-labelledby="dictate-style-title"
        className="mt-12 scroll-mt-6"
      >
        <h2 id="dictate-style-title" className={settingsSectionTitle}>
          How I write
        </h2>
        <p className="mt-2 text-ink-soft">
          Optional note describing your tone for Write it out mode (for example: direct, short
          paragraphs, casual sign-off). Yours only, kept in your personal space.
        </p>
        <SettingsCard>
          <WritingStyleSection />
        </SettingsCard>
      </section>

      {bridge ? (
        <MacDictationSettings bridge={bridge} />
      ) : (
        <MacAppNoteCard
          title="Dictate on this Mac"
          testId="settings-dictate-mac-note"
          description={`Global dictation shortcut, microphone, dictation history and offline speech are set in the ${product()} Mac app.`}
        />
      )}
    </div>
  )
}

function WritingStyleSection() {
  const [style, setStyle] = useState('')
  const [saved, setSaved] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    dictationApi.writingStyle().then(
      ({ style: current }) => {
        if (!alive) return
        setStyle(current)
        setSaved(current)
        setLoading(false)
      },
      () => {
        if (alive) setLoading(false)
      },
    )
    return () => {
      alive = false
    }
  }, [])

  const save = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const { style: next } = await dictationApi.setWritingStyle(style)
      setStyle(next)
      setSaved(next)
      setNotice('Saved')
      window.setTimeout(() => setNotice(null), 2000)
    } catch {
      setNotice('Couldn’t save right now. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3 p-4">
      <textarea
        data-testid="dictate-writing-style"
        aria-label="How I write"
        rows={3}
        maxLength={1500}
        disabled={loading || saving}
        value={style}
        onChange={(e) => setStyle(e.target.value)}
        placeholder="Example: Warm and concise. Short paragraphs. Skip corporate jargon. Sign off emails with 'Best, Morgan'."
        className="w-full resize-y rounded-lg border border-ash bg-paper p-3 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none disabled:opacity-60"
      />
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid="dictate-writing-style-save"
          disabled={loading || saving || style.trim() === saved.trim()}
          onClick={() => void save()}
          className="inline-flex h-9 items-center rounded-lg bg-ember px-3.5 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save style'}
        </button>
        {notice ? <span className="text-xs text-ink-soft">{notice}</span> : null}
      </div>
    </div>
  )
}

function MacDictationSettings({ bridge }: { bridge: MacSettingsBridge }) {
  const { settings, failed, busy, change, act } = useMacSettingsState(bridge)
  const principal = useOptionalSession()?.me?.principal

  if (!settings) {
    return (
      <div className="mt-12">
        <MacBridgeStatus title="Dictation" failed={failed} testId="settings-dictate-mac" />
      </div>
    )
  }

  // If the Mac still holds an older alias for the signed-in member, display their current email.
  const displayAccount =
    settings.account && isMyEmail(principal, settings.account)
      ? (shownEmail(principal) ?? settings.account)
      : settings.account

  return (
    <div data-testid="settings-dictate-mac" data-state="ready" className="mt-12">
      <p className="-mb-4 text-xs font-semibold tracking-wide text-ink-faint uppercase">
        On this Mac
      </p>
      {failed === 'change' ? (
        <p role="alert" data-testid="settings-mac-error" className="mt-6 text-sm text-ember">
          That didn’t change. Try again.
        </p>
      ) : null}

      <MacSection id="dictation" title="Dictation">
        <MacRow
          label="Dictation shortcut"
          hint="Hold it to dictate into any app; tap it twice for hands-free. The send key above sends what you said."
        >
          <select
            aria-label="Dictation shortcut"
            data-testid="mac-hotkey"
            value={settings.hotkey}
            aria-disabled={busy}
            onChange={(e) => void change('hotkey', e.target.value as HotkeyId)}
            className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
          >
            {HOTKEYS.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </select>
        </MacRow>
        {settings.writeOutHotkey ? (
          <MacRow
            label="Write it out key"
            hint="Optional second key to hold or double-tap for a single Write it out dictation without changing your default mode."
          >
            <select
              aria-label="Write it out key"
              data-testid="mac-write-out-hotkey"
              value={settings.writeOutHotkey}
              aria-disabled={busy}
              onChange={(e) => void change('writeOutHotkey', e.target.value as WriteOutHotkey)}
              className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
            >
              <option value="off">Off</option>
              {HOTKEYS.filter((h) => h.id !== settings.hotkey).map((h) => (
                <option key={h.id} value={h.id}>
                  {h.label}
                </option>
              ))}
            </select>
          </MacRow>
        ) : null}
        <MacRow
          label="Microphone for dictation"
          hint={
            settings.microphoneChoice &&
            !settings.microphones.some((m) => m.id === settings.microphoneChoice)
              ? 'The one you picked isn’t connected. Reconnect it or pick another so dictation doesn’t switch to a Bluetooth headset.'
              : 'With newer AirPods (Pro 2 and later, AirPods 4) Mac’s default uses them and keeps them ready, so dictation starts at once and music stays in stereo. Older AirPods and other Bluetooth headsets take a few seconds to start, so Mac’s default uses the Mac’s own mic instead; pick the headset here to dictate through it anyway. Meeting recording follows the Mac’s default microphone.'
          }
        >
          <select
            aria-label="Microphone for dictation"
            data-testid="mac-microphone"
            value={settings.microphoneChoice ?? ''}
            aria-disabled={busy}
            onChange={(e) => void change('microphone', e.target.value || null)}
            className="h-9 max-w-64 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
          >
            <option value="">Mac’s default</option>
            {settings.microphones.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
            {settings.microphoneChoice &&
            !settings.microphones.some((m) => m.id === settings.microphoneChoice) ? (
              <option value={settings.microphoneChoice}>Not connected</option>
            ) : null}
          </select>
        </MacRow>
        {settings.mouseButton ? (
          <MacRow
            label="Dictate with a mouse button"
            hint="Hold the side button to talk, or click it twice for hands-free, like the dictation key. That button stops going back or forward in other apps."
          >
            <select
              aria-label="Dictate with a mouse button"
              data-testid="mac-mouse-button"
              value={settings.mouseButton}
              aria-disabled={busy}
              onChange={(e) => void change('mouseButton', e.target.value as MouseButton)}
              className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
            >
              {MOUSE_BUTTONS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </MacRow>
        ) : null}
        {settings.keepMicReady === true ? (
          <MacSwitchRow
            id="keepMicReady"
            label="Keep the mic ready for Bluetooth headsets"
            hint="Your older Mac app is keeping Bluetooth mics open for 3 minutes after each dictation. Turn this off (or update the Mac app) to release the mic right away."
            on={settings.keepMicReady}
            busy={busy}
            onChange={(v) => void change('keepMicReady', v)}
          />
        ) : null}
        <MacRow
          label="Mode"
          hint={
            <>
              <span>
                {settings.mode === 'clean'
                  ? 'Clean up tidies your words the way you chose in Models above (Fast, Careful or Off).'
                  : settings.mode === 'voice'
                    ? 'Write it out turns the points you say into a finished message in your own voice, shaped for the app it goes into. Nothing is sent: it lands at your cursor.'
                    : 'Literal types exactly what you said.'}
              </span>{' '}
              <span>
                This sets your default; switching from the menu bar or floating bar applies to the
                next dictation only.
              </span>
            </>
          }
        >
          <select
            aria-label="Mode"
            data-testid="mac-mode"
            value={settings.mode}
            aria-disabled={busy}
            onChange={(e) =>
              void change(
                'mode',
                e.target.value === 'literal' || e.target.value === 'voice'
                  ? e.target.value
                  : 'clean',
              )
            }
            className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
          >
            <option value="clean">Clean up</option>
            <option value="literal">Literal</option>
            {settings.modes?.includes('voice') || settings.mode === 'voice' ? (
              <option value="voice">Write it out</option>
            ) : null}
          </select>
        </MacRow>
        {settings.liveText ? (
          <MacRow
            label="Live text while dictating"
            hint={
              settings.liveText === 'type'
                ? 'Types each settled phrase straight into the app as you speak, without using the clipboard. Write it out stays on Floating preview.'
                : settings.liveText === 'off'
                  ? 'Shows only the sound meter while you speak, then pastes the finished text when you stop.'
                  : 'Shows your words live in the floating bar as you speak, then pastes the cleaned text when you stop.'
            }
          >
            <select
              aria-label="Live text while dictating"
              data-testid="mac-live-text"
              value={settings.liveText}
              aria-disabled={busy}
              onChange={(e) => void change('liveText', e.target.value as LiveTextMode)}
              className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
            >
              {LIVE_TEXT_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </MacRow>
        ) : null}
        <MacSwitchRow
          id="edgeGlow"
          label="Edge glow while dictating"
          hint="A warm glow around the window you’re talking into. Still, with no flames, when Reduce motion is on."
          on={settings.edgeGlow}
          busy={busy}
          onChange={(v) => void change('edgeGlow', v)}
        />
        {settings.quietAudio ? (
          <MacRow
            label="Other apps’ sound while dictating"
            hint="Lowers or mutes music and videos while the mic is on, and puts them back after."
          >
            <select
              aria-label="Other apps’ sound while dictating"
              data-testid="mac-quiet-audio"
              value={settings.quietAudio}
              aria-disabled={busy}
              onChange={(e) => void change('quietAudio', e.target.value as QuietAudio)}
              className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
            >
              {QUIET_AUDIO.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.label}
                </option>
              ))}
            </select>
          </MacRow>
        ) : null}
        <DictationKeyTest
          hotkeyLabel={HOTKEYS.find((h) => h.id === settings.hotkey)?.label ?? 'the dictation key'}
        />
      </MacSection>

      <MacSection id="history" title="Dictation history">
        <MacRow
          label="Keep history for"
          hint="Dictation text stays on this Mac, readable only by you. It’s never uploaded and never includes audio."
        >
          <select
            aria-label="Keep history for"
            data-testid="mac-history-days"
            value={settings.historyDays}
            aria-disabled={busy}
            onChange={(e) => void change('historyDays', Number(e.target.value) as HistoryDays)}
            className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm"
          >
            {HISTORY_DAYS.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </MacRow>
        <MacRow
          label="Clear history"
          hint="Deletes every dictation saved on this Mac. Your word lists stay."
        >
          <MacActionButton action="clearHistory" busy={busy} onAct={act}>
            Clear history…
          </MacActionButton>
        </MacRow>
      </MacSection>

      <MacSection id="account" title="Dictate on this Mac">
        <MacRow
          label={
            settings.connected
              ? displayAccount
                ? `Connected as ${displayAccount}`
                : 'Connected'
              : 'Not connected'
          }
          hint={
            settings.connected
              ? 'Disconnecting stops dictation from cleaning up text and using your word lists until you sign in again.'
              : `Dictation still works with this Mac’s own speech recognition. Sign in to ${product()} to connect it.`
          }
          testId="mac-account"
        >
          {settings.connected ? (
            <MacActionButton action="disconnect" busy={busy} onAct={act}>
              Disconnect this Mac
            </MacActionButton>
          ) : null}
        </MacRow>
      </MacSection>
    </div>
  )
}
