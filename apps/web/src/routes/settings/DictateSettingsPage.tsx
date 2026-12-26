import { useEffect, useRef, useState } from 'react'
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
        placeholder="Example: Warm and concise. Short paragraphs. Skip corporate jargon. Sign off emails with just my first name."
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
          label="Microphone priority"
          hint={
            settings.microphonePriority.length > 0 &&
            !settings.microphonePriority.some((uid) =>
              settings.microphones.some((m) => m.id === uid),
            )
              ? 'None of your preferred microphones are connected. Reconnect one or add another so dictation doesn’t switch to a Bluetooth headset.'
              : 'Hotsauce picks the highest connected microphone in your list. When the list is empty, Mac’s default uses newer AirPods (Pro 2+, AirPods 4) in stereo call mode and skips older Bluetooth headsets.'
          }
        >
          <MicrophonePriorityControl
            priority={settings.microphonePriority}
            microphones={settings.microphones}
            busy={busy}
            onChange={(next) => void change('microphonePriority', next)}
          />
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

function MicrophonePriorityControl({
  priority,
  microphones,
  busy,
  onChange,
}: {
  priority: string[]
  microphones: { id: string; name: string }[]
  busy: boolean
  onChange: (next: string[]) => void
}) {
  const byId = new Map(microphones.map((m) => [m.id, m.name]))
  const availableToAdd = microphones.filter((m) => !priority.includes(m.id))

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= priority.length) return
    const next = [...priority]
    const item = next[index]
    const swap = next[target]
    if (!item || !swap) return
    next[index] = swap
    next[target] = item
    onChange(next)
  }

  const remove = (uid: string) => {
    onChange(priority.filter((id) => id !== uid))
  }

  const add = (uid: string) => {
    if (!uid || priority.includes(uid)) return
    onChange([...priority, uid])
  }

  return (
    <div data-testid="mac-microphone-priority" className="flex w-full max-w-80 flex-col gap-2">
      {priority.length > 0 ? (
        <ol className="divide-y divide-ash/60 rounded-lg border border-ash bg-paper-raised">
          {priority.map((uid, index) => {
            const name = byId.get(uid)
            const connected = name !== undefined
            return (
              <li
                key={uid}
                data-testid="mac-microphone-priority-item"
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-sm"
              >
                <span className="w-4 shrink-0 font-mono text-xs text-ink-faint">{index + 1}.</span>
                <span
                  className={`min-w-0 flex-1 truncate ${connected ? 'text-ink' : 'text-ink-faint'}`}
                  title={name ?? 'Not connected'}
                >
                  {name ?? 'Not connected'}
                </span>
                {!connected ? (
                  <span className="shrink-0 text-[11px] text-ink-faint">Unplugged</span>
                ) : null}
                <button
                  type="button"
                  disabled={busy || index === 0}
                  aria-label={`Move ${name ?? 'microphone'} up`}
                  onClick={() => move(index, -1)}
                  className="rounded px-1 py-0.5 text-xs text-ink-soft hover:bg-paper-sunk hover:text-ink disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={busy || index === priority.length - 1}
                  aria-label={`Move ${name ?? 'microphone'} down`}
                  onClick={() => move(index, 1)}
                  className="rounded px-1 py-0.5 text-xs text-ink-soft hover:bg-paper-sunk hover:text-ink disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${name ?? 'microphone'}`}
                  onClick={() => remove(uid)}
                  className="rounded px-1 py-0.5 text-xs text-ink-soft hover:bg-paper-sunk hover:text-ember-strong"
                >
                  ×
                </button>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="text-xs text-ink-soft">Using Mac’s default microphone.</p>
      )}

      {availableToAdd.length > 0 ? (
        <select
          aria-label="Add microphone to priority list"
          data-testid="mac-microphone"
          value=""
          disabled={busy}
          onChange={(e) => {
            if (e.target.value) add(e.target.value)
          }}
          className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-sm text-ink"
        >
          <option value="">
            {priority.length === 0 ? 'Mac’s default (add a preferred mic…)' : '+ Add microphone…'}
          </option>
          {availableToAdd.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      ) : null}

      <MicLevelMeter />
    </div>
  )
}

/** Optional live microphone level bar right inside Settings → Dictate. Only opens the mic while active. */
function MicLevelMeter() {
  const [testing, setTesting] = useState(false)
  const [starting, setStarting] = useState(false)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const mountedRef = useRef(true)
  const runIdRef = useRef(0)

  const stop = () => {
    runIdRef.current += 1
    cleanupRef.current?.()
    cleanupRef.current = null
    setStarting(false)
    setTesting(false)
    setLevel(0)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      runIdRef.current += 1
      cleanupRef.current?.()
      cleanupRef.current = null
    }
  }, [])

  const start = async () => {
    if (starting || testing) return
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Microphone testing isn’t available in this browser.')
      return
    }
    const runId = ++runIdRef.current
    setStarting(true)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mountedRef.current || runIdRef.current !== runId) {
        for (const t of stream.getTracks()) t.stop()
        return
      }
      const context = new AudioContext()
      const source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = 256
      source.connect(analyser)
      const data = new Uint8Array(analyser.frequencyBinCount)
      let rafId = 0
      let alive = true

      const tick = () => {
        if (!alive) return
        analyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) {
          const v = ((data[i] ?? 128) - 128) / 128
          sum += v * v
        }
        const rms = Math.sqrt(sum / data.length)
        setLevel(Math.min(100, Math.round(rms * 320)))
        rafId = window.requestAnimationFrame(tick)
      }
      rafId = window.requestAnimationFrame(tick)

      cleanupRef.current = () => {
        alive = false
        window.cancelAnimationFrame(rafId)
        for (const t of stream.getTracks()) t.stop()
        void context.close().catch(() => {})
      }
      setStarting(false)
      setTesting(true)
    } catch {
      if (!mountedRef.current || runIdRef.current !== runId) return
      setStarting(false)
      setError('Allow microphone access to test your input level.')
    }
  }

  return (
    <div data-testid="mic-level-meter" className="flex flex-col gap-1.5 pt-1">
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="mic-level-toggle"
          disabled={starting}
          onClick={() => (testing ? stop() : void start())}
          className="rounded-md border border-ash-strong bg-paper-raised px-2.5 py-1 text-xs font-medium text-ink hover:border-ember disabled:opacity-60"
        >
          {starting ? 'Starting…' : testing ? 'Stop mic test' : 'Test mic level'}
        </button>
        {testing ? (
          <meter
            aria-label="Live microphone level"
            min={0}
            max={100}
            value={Math.max(4, level)}
            className="h-2.5 flex-1 accent-ember"
          />
        ) : null}
      </div>
      {error ? <p className="text-xs text-ember-strong">{error}</p> : null}
    </div>
  )
}
