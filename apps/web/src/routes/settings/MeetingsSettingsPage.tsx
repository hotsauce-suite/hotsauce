import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { calendarApi } from '../../api/calendar'
import { HotsauceApiError } from '../../api/client'
import type { CalendarChoice } from '../../api/types'
import { getLiveAssistAutoStart, setLiveAssistAutoStart } from '../../apps/meetings/liveAssistPrefs'
import { product } from '../../brand/product'
import { Icon } from '../../components/Icon'
import { SettingsCard, settingsCardClass, settingsRowPad } from '../../components/SettingsCard'
import { type MacSettingsBridge, macSettingsBridge } from '../../lib/macSettings'
import { useOptionalSession } from '../../state/session'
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
 * `/settings/meetings`: Google calendars, Live assist, Chrome extension, and Mac app meeting
 * reminders / call detection.
 */
export default function MeetingsSettingsPage({
  bridge = macSettingsBridge(),
}: {
  bridge?: MacSettingsBridge | null
}) {
  const userId = useOptionalSession()?.me?.principal.userId
  useEffect(() => {
    document.title = `Meetings · Settings · ${product()}`
  }, [])

  return (
    <div data-testid="settings-meetings">
      <CalendarPicker />
      <LiveAssistSettings key={userId} userId={userId} />
      {bridge ? (
        <MacMeetingsSettings bridge={bridge} />
      ) : (
        <MacAppNoteCard
          title="Calls and reminders on this Mac"
          testId="settings-meetings-mac-note"
          description={`Automatic call detection (“Offer to take notes when a call starts”) and macOS meeting reminders live in the ${product()} Mac app.`}
        />
      )}
      <section
        id="meetings-extension"
        aria-labelledby="meetings-extension-title"
        className="mt-12 scroll-mt-6"
      >
        <h2 id="meetings-extension-title" className={settingsSectionTitle}>
          Google Meet in Chrome
        </h2>
        <p className="mt-2 text-ink-soft">
          Record Google Meet tabs straight from your browser, without the Mac app.
        </p>
        <div className="mt-4">
          <Link
            to="/meetings/extension"
            data-testid="settings-meetings-extension"
            className="flex items-center gap-3 rounded-xl border border-ash bg-paper-raised/60 p-4 hover:border-ember"
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">Chrome extension</span>
              <span className="block text-sm text-ink-soft">
                Take notes on a Google Meet call in one click, and save any page to Links.
              </span>
            </span>
            <Icon name="chevron" className="size-4 text-ink-faint" />
          </Link>
        </div>
      </section>
    </div>
  )
}

function LiveAssistSettings({ userId }: { userId: string | undefined }) {
  const [autoStart, setAutoStart] = useState(() => getLiveAssistAutoStart(userId))

  const toggle = (next: boolean) => {
    setAutoStart(next)
    setLiveAssistAutoStart(userId, next)
  }

  return (
    <section
      id="meetings-live-assist"
      aria-labelledby="meetings-live-assist-title"
      className="mt-12 scroll-mt-6"
    >
      <h2 id="meetings-live-assist-title" className={settingsSectionTitle}>
        Live assist
      </h2>
      <p className="mt-2 text-ink-soft">
        Private real-time help while a meeting records — searches your workspace and the web to
        surface relevant context and drafted answers.
      </p>
      <SettingsCard>
        <label className={`flex cursor-pointer items-start gap-4 ${settingsRowPad}`}>
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ink">Start Live assist automatically</span>
            <span className="mt-0.5 block text-sm text-ink-soft">
              Off by default so you only turn it on for calls where you want it. Counts toward your
              workspace’s monthly AI allowance.
            </span>
          </span>
          <input
            type="checkbox"
            data-testid="settings-live-assist-autostart"
            disabled={!userId}
            checked={autoStart}
            onChange={(e) => toggle(e.target.checked)}
            className="mt-1 size-4 accent-ember"
          />
        </label>
      </SettingsCard>
    </section>
  )
}

function MacMeetingsSettings({ bridge }: { bridge: MacSettingsBridge }) {
  const { settings, failed, busy, change, act } = useMacSettingsState(bridge)

  if (!settings) {
    return (
      <div className="mt-12">
        <MacBridgeStatus
          title="Meetings on this Mac"
          failed={failed}
          testId="settings-meetings-mac"
        />
      </div>
    )
  }

  const p = settings.permissions
  const notificationsWanted =
    settings.meetingReminders || (settings.callNotesSupported && settings.offerCallNotes)

  return (
    <div data-testid="settings-meetings-mac" data-state="ready" className="mt-12">
      {failed === 'change' ? (
        <p role="alert" data-testid="settings-mac-error" className="mb-3 text-sm text-ember">
          That didn’t change. Try again.
        </p>
      ) : null}
      <MacSection id="meetings" title="Meetings on this Mac" standalone>
        <MacSwitchRow
          id="meetingReminders"
          label="Meeting reminders"
          hint="A card at the top of the screen a minute before each meeting, with one click to join and take notes."
          on={settings.meetingReminders}
          busy={busy}
          onChange={(v) => void change('meetingReminders', v)}
        />
        {settings.callNotesSupported ? (
          <MacSwitchRow
            id="offerCallNotes"
            label="Offer to take notes when a call starts"
            hint="When a call starts in any app or browser (Google Meet, Zoom, Teams), a card at the top of the screen offers Take notes."
            on={settings.offerCallNotes}
            busy={busy}
            onChange={(v) => void change('offerCallNotes', v)}
          />
        ) : null}
        {notificationsWanted && p.notifications === 'off' ? (
          <MacRow
            label="Notifications are off"
            hint={`Turn on Allow notifications for ${product()} in System Settings for call-end alerts and other notifications.`}
            testId="mac-notifications-off"
          >
            <MacActionButton action="openNotificationSettings" busy={busy} onAct={act}>
              Open Notifications settings
            </MacActionButton>
          </MacRow>
        ) : null}
      </MacSection>
    </div>
  )
}

/** Primary is always on; ticking another calendar saves the whole choice. */
export function CalendarPicker() {
  const [calendars, setCalendars] = useState<CalendarChoice[] | null>(null)
  const [account, setAccount] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    calendarApi.calendars().then(
      (r) => {
        if (cancelled) return
        setCalendars(r.calendars)
        setAccount(r.account ?? null)
      },
      (err: unknown) => {
        if (!cancelled) setError(messageOf(err))
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  const toggle = async (choice: CalendarChoice, changePersonal = false) => {
    if (!calendars || choice.primary) return
    const selected = calendars.filter((c) =>
      c.id === choice.id && !changePersonal ? !c.selected : !c.primary && c.selected,
    )
    const ids = selected.map((c) => c.id)
    const personal = selected
      .filter((c) => (c.id === choice.id && changePersonal ? !c.personal : c.personal))
      .map((c) => c.id)
    setSaving(true)
    setError(null)
    try {
      setCalendars(
        (await calendarApi.setCalendars(ids, changePersonal ? personal : undefined)).calendars,
      )
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section id="calendars" aria-labelledby="calendars-title" className="scroll-mt-6">
      <h2 id="calendars-title" className={settingsSectionTitle}>
        Calendars
      </h2>
      <p className="mt-2 text-ink-soft">
        {product()} Meetings reads your main Google calendar. Tick any others whose meetings you
        take notes in.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
      {calendars ? (
        <ul data-settings-card="" className={settingsCardClass}>
          {calendars.map((c) => (
            <li key={c.id} data-testid="calendar-choice" data-calendar-id={c.id}>
              <label
                className={`flex items-center gap-3 text-sm ${settingsRowPad} ${c.freeBusyOnly ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
              >
                <input
                  type="checkbox"
                  checked={c.primary || c.selected}
                  disabled={c.primary || saving || (c.freeBusyOnly && !c.selected)}
                  onChange={() => void toggle(c)}
                  className="accent-ember"
                />
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full bg-ash-strong"
                  style={c.color ? { backgroundColor: c.color } : undefined}
                />
                <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
                {c.primary ? <span className="text-xs text-ink-faint">Always on</span> : null}
                {c.missing ? (
                  <span className="text-xs text-ink-faint">No longer shared</span>
                ) : null}
              </label>
              {c.problem ? (
                <p
                  data-testid="calendar-problem"
                  className={`mb-3 ml-9 text-sm ${c.freeBusyOnly && !c.selected ? 'text-ink-soft' : 'text-ember-strong'}`}
                >
                  {c.problem}
                </p>
              ) : null}
              {c.selected && !c.primary && !c.colleague && !c.missing && !c.problem ? (
                <div className={settingsRowPad}>
                  <select
                    aria-label={`Meetings to include from ${c.name}`}
                    value={c.personal ? 'personal' : 'invited'}
                    disabled={saving}
                    onChange={() => void toggle(c, true)}
                    className="-mt-2 ml-5 max-w-[85%] rounded border border-ash bg-transparent p-1 text-sm"
                  >
                    <option value="invited">
                      Only meetings I’m invited to, organize or created
                    </option>
                    <option value="personal">All meetings on this calendar</option>
                  </select>
                </div>
              ) : null}
              {c.selected && !c.personal && !c.colleague && c.hidden ? (
                <p className="mb-3 ml-9 text-sm text-ink-soft">
                  {c.hidden === 1
                    ? '1 upcoming meeting on this calendar isn’t shown because you’re not invited to it.'
                    : `${c.hidden} upcoming meetings on this calendar aren’t shown because you’re not invited to them.`}{' '}
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void toggle(c, true)}
                    className="font-medium text-ember-strong underline-offset-2 hover:underline"
                  >
                    Show all meetings
                  </button>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {calendars && account ? (
        <p data-testid="calendar-account" className="mt-3 text-sm text-ink-soft">
          Don’t see a calendar? Meetings lists the calendars in the Google account you sign in with,{' '}
          {account}. In Google Calendar, share it with that address and choose “See all event
          details”, then come back here.
        </p>
      ) : null}
    </section>
  )
}

function messageOf(err: unknown): string {
  return err instanceof HotsauceApiError || err instanceof Error ? err.message : String(err)
}
