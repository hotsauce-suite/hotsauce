import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router'
import { calendarApi } from '../api/calendar'
import { HotsauceApiError } from '../api/client'
import { type AccessToken, tokensApi } from '../api/tokens'
import type { CalendarChoice } from '../api/types'
import { primaryButton, secondaryButton } from '../apps/meetings/components/common'
import { SkySceneSettings } from '../apps/today/sky/SkyScenePicker'
import { WeatherSettingsSection } from '../apps/today/WeatherSettings'
import { product } from '../brand/product'
import { BreaksSettings } from '../breaks/BreaksSettings'
import { NewToken } from '../components/AiToolSetup'
import { AndroidAppCard } from '../components/AndroidApp'
import { AppearanceSettings } from '../components/AppearanceSettings'
import { useSignOut } from '../components/AppRail'
import type { ShellContext } from '../components/AppShell'
import { useConfirm } from '../components/ConfirmDialog'
import { ConnectedApps } from '../components/ConnectedApps'
import { Icon } from '../components/Icon'
import { InstallButton, InstallSheet } from '../components/InstallBar'
import { IphoneDictationCard } from '../components/IphoneDictation'
import { MacAppCard } from '../components/MacApp'
import { NotificationsSection } from '../components/NotificationsSection'
import { PhoneShortcutsCard } from '../components/PhoneShortcuts'
import {
  SettingsBlock,
  SettingsCard,
  settingsCardClass,
  settingsRowPad,
} from '../components/SettingsCard'
import { Keys } from '../keyboard/KeyCaps'
import { setSingleKeys, useSingleKeys } from '../keyboard/prefs'
import { useInstallPrompt } from '../lib/install'
import { shownEmail } from '../lib/myEmails'
import { MemberFace } from '../profile/MemberFace'
import { usePhotoPicker } from '../profile/usePhotoPicker'
import { useSession } from '../state/session'

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : 'Never'

// The four pages of Settings everyone has (docs/PLAN-settings-pages.md, G1–G3). The menu, Help and
// the version are SettingsLayout's; the organization's pages are OrgSettingsRoute's.

function usePageTitle(page: string) {
  useEffect(() => {
    document.title = `${page} · Settings · ${product()}`
  }, [page])
}

/** `/settings`: the account, then what this device remembers. */
export function GeneralSettings() {
  usePageTitle('General')
  return (
    <div data-testid="settings-general">
      <AccountSection />
      <BreaksSettings />
      <p
        data-testid="settings-device-label"
        className="mt-12 -mb-6 text-xs font-semibold tracking-wide text-ink-faint uppercase"
      >
        On this device
      </p>
      <NotificationsSection />
      <KeyboardSettings />
      <WeatherSettingsSection />
    </div>
  )
}

/** `/settings/appearance`: light, dark, or a theme of the member's own (docs/PLAN-ai-themes.md). */
export function AppearancePage() {
  usePageTitle('Appearance')
  return (
    <div data-testid="settings-appearance">
      <AppearanceSettings />
      <SkySceneSettings />
    </div>
  )
}

/** `/settings/connections`: what your account lets in and reads from (ARCHITECTURE §7.8, §8.1). */
export function ConnectionsSettings() {
  usePageTitle('Connections')
  return (
    <div data-testid="settings-connections">
      <CalendarPicker />
      <AiToolsSection />
      <ConnectedApps origin={window.location.origin} />
    </div>
  )
}

/** `/settings/apps`: the Mac app, the web app in the browser, and the Chrome extension. */
export function AppsSettings() {
  usePageTitle('Apps')
  return (
    <div data-testid="settings-apps">
      <InstallSection />
    </div>
  )
}

/** Access tokens for connecting AI tools and scripts: make one, see them, revoke one. */
function AiToolsSection() {
  const [tokens, setTokens] = useState<AccessToken[] | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<(AccessToken & { token: string }) | null>(null)
  const { confirm, dialog: confirmDialog } = useConfirm()

  const load = useCallback(() => {
    tokensApi.list().then(setTokens, (err: unknown) => setError(messageOf(err)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const create = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setCreated(await tokensApi.create(name))
      load()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (token: AccessToken) => {
    const ok = await confirm({
      title: `Revoke “${token.name}”?`,
      message: 'Anything using this token stops working at once.',
      confirmLabel: 'Revoke',
      danger: true,
    })
    if (!ok) return
    setError(null)
    try {
      await tokensApi.revoke(token.id)
      if (created?.id === token.id) setCreated(null)
      load()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  const origin = window.location.origin

  return (
    <section
      id="ai-tools"
      aria-labelledby="ai-tools-title"
      data-testid="settings-ai-tools"
      className="mt-12 scroll-mt-6"
    >
      <h2 id="ai-tools-title" className={sectionTitle}>
        Connect an AI tool to {product()}
      </h2>
      <p className="mt-2 text-ink-soft">
        A token lets Claude Code, Codex, Cursor or a script work in {product()} as you. Make one per
        tool and treat it like a password. Claude, ChatGPT and Grok{' '}
        <a href="#connected-apps" className="text-ember-strong underline">
          sign in instead
        </a>
        .
      </p>
      <details data-testid="ai-tools-about" className="mt-2 text-sm text-ink-soft">
        <summary className="cursor-pointer text-ink-soft underline decoration-ash-strong underline-offset-2 hover:text-ink">
          What can a connected tool do?
        </summary>
        <p className="mt-2">
          Search, read, write, move and restore Docs; read Meetings and ask about them; manage Tasks
          and Notes; read Clips and your calendar. It sees exactly what you see, and everything it
          writes is saved under your name, marked with the tool that made it.
        </p>
        <p className="mt-2">
          Once connected, your AI tool reads your{' '}
          <Link to="/meetings/brief" className="text-ember-strong underline">
            agent brief
          </Link>{' '}
          first, so it already knows your priorities, projects and people.
        </p>
      </details>

      <SettingsCard testId="ai-tools-card">
        <form
          onSubmit={(e) => void create(e)}
          className={`flex flex-wrap items-end gap-2 ${settingsRowPad}`}
        >
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm text-ink-soft">
            Token name
            <input
              data-testid="token-name"
              value={name}
              placeholder="My AI tool"
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              className="h-10 rounded-lg border border-ash-strong bg-paper-raised px-3 text-ink focus:border-ember focus:outline-none"
            />
          </label>
          <button
            type="submit"
            data-testid="token-create"
            disabled={busy || name.trim() === ''}
            className={primaryButton}
          >
            <Icon name="plus" />
            Create token
          </button>
        </form>

        {error ? (
          <p role="alert" className={`${settingsRowPad} text-sm text-ember-strong`}>
            {error}
          </p>
        ) : null}

        {created ? (
          <SettingsBlock className="bg-ember-wash/40">
            <NewToken token={created} origin={origin} onDone={() => setCreated(null)} />
          </SettingsBlock>
        ) : null}

        <SettingsBlock>
          <h3 className="text-sm font-semibold text-ink-soft">Your tokens</h3>
          {tokens === null ? null : tokens.length === 0 ? (
            <p className="mt-2 text-sm text-ink-faint">No tokens yet.</p>
          ) : (
            <ul
              data-testid="token-list"
              className="-mx-4 -mb-4 mt-3 divide-y divide-ash/70 border-ash border-t"
            >
              {tokens.map((t) => (
                <li
                  key={t.id}
                  data-testid="token-item"
                  data-id={t.id}
                  className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm ${settingsRowPad}`}
                >
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{t.name}</span>
                  <span className="font-mono text-xs text-ink-faint">hth_…{t.hint}</span>
                  <span className="text-xs text-ink-faint">Created {when(t.createdAt)}</span>
                  <span className="text-xs text-ink-faint">Last used {when(t.lastUsedAt)}</span>
                  <button
                    type="button"
                    data-testid="token-revoke"
                    onClick={() => void revoke(t)}
                    className="text-xs text-ink-soft hover:text-ember-strong"
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SettingsBlock>
      </SettingsCard>
      {confirmDialog}
    </section>
  )
}

const sectionTitle = 'font-display text-[1.6rem] font-semibold tracking-tight'
const card = 'mt-4 flex items-center gap-3 rounded-xl border border-ash bg-paper-raised/60 p-4'

/** Who is signed in, and Sign out (which forgets this browser's reminders first). */
function AccountSection() {
  const session = useSession()
  const signOut = useSignOut()
  const principal = session.me?.principal
  const photos = usePhotoPicker()
  const has = Boolean(session.me?.photo)
  const photoLink =
    'text-sm text-ink-soft underline decoration-ash-strong underline-offset-2 hover:text-ink disabled:opacity-60'
  return (
    <section aria-labelledby="account-title" data-testid="settings-account">
      <h2 id="account-title" className={sectionTitle}>
        Account
      </h2>
      <div data-settings-card="" className={card}>
        <MemberFace
          name={principal?.name}
          email={principal?.email}
          photo={session.me?.photo}
          className="size-11 text-sm"
        />
        <span className="min-w-0 flex-1">
          {principal?.name ? (
            <span className="block truncate font-medium text-ink">{principal.name}</span>
          ) : null}
          <span data-testid="settings-email" className="block truncate text-sm text-ink-soft">
            {shownEmail(principal) ?? ''}
          </span>
          {/* Their profile photo (docs/PLAN-rail-account-menu.md, requirements 12 and 13). */}
          <span className="mt-1 flex items-center gap-3">
            {photos.input}
            <button
              type="button"
              data-testid="settings-photo-change"
              disabled={photos.busy}
              onClick={photos.choose}
              className={photoLink}
            >
              {photos.busy ? 'Saving…' : has ? 'Change photo' : 'Add a photo'}
            </button>
            {has && !photos.busy ? (
              <button
                type="button"
                data-testid="settings-photo-remove"
                onClick={() => void photos.remove()}
                className={photoLink}
              >
                Remove photo
              </button>
            ) : null}
          </span>
          {photos.error ? (
            <span role="alert" className="mt-1 block text-sm text-ember-strong">
              {photos.error}
            </span>
          ) : null}
        </span>
        <button
          type="button"
          data-testid="settings-sign-out"
          onClick={signOut}
          className={`${secondaryButton} h-9 shrink-0`}
        >
          Sign out
        </button>
      </div>
    </section>
  )
}

/** Settings → Apps: the Mac app, the web app, phone shortcuts, the Android app and the Chrome extension. */
function InstallSection() {
  return (
    <section aria-labelledby="install-title" data-testid="settings-install">
      <h2 id="install-title" className={sectionTitle}>
        Apps
      </h2>
      <p className="mt-2 text-ink-soft">Other ways to use {product()}.</p>
      <div className="mt-4 space-y-4">
        <MacAppCard />
        <WebAppCard />
        <PhoneShortcutsCard />
        <IphoneDictationCard />
        <AndroidAppCard />
        <ExtensionCard />
      </div>
    </section>
  )
}

/** The installable web app: the browser's dialog, or how to add it to the Home Screen. */
function WebAppCard() {
  const install = useInstallPrompt()
  const [howTo, setHowTo] = useState(false)
  // The live demo ships no service worker, and nobody should install a demo (vite.config.ts).
  if (import.meta.env.MODE === 'demo') return null
  return (
    <div data-testid="web-app">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ash bg-paper-raised/60 p-4">
        <Icon name={install.isMobile ? 'phone' : 'apps'} className="size-5 shrink-0 text-ember" />
        <span className="min-w-0 flex-1 basis-56">
          <span className="block font-medium text-ink">Web app</span>
          <span className="block text-sm text-ink-soft">
            {install.isInstalled
              ? `You’re using the installed ${product()} app.`
              : `Put ${product()} on your ${install.isMobile ? 'Home Screen' : 'dock or taskbar'} from ${install.isIOS ? 'Safari' : 'Chrome'}, so it opens in its own window like any other app.`}
          </span>
        </span>
        {install.isInstalled ? (
          <span
            data-testid="settings-installed"
            className="flex shrink-0 items-center gap-1 text-sm font-medium text-moss"
          >
            <Icon name="check" className="size-4" />
            Installed
          </span>
        ) : (
          <InstallButton
            install={install}
            onHowTo={() => setHowTo(true)}
            testId="settings-install-button"
            className={`${primaryButton} h-9 shrink-0`}
          />
        )}
      </div>
      {howTo ? (
        <InstallSheet
          isIOS={install.isIOS}
          isMobile={install.isMobile}
          onClose={() => setHowTo(false)}
        />
      ) : null}
    </div>
  )
}

/** The Chrome extension: its own page says how to install it. */
function ExtensionCard() {
  return (
    <Link
      to="/meetings/extension"
      data-testid="settings-extension"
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
  )
}

/** Primary is always on; ticking another calendar saves the whole choice. */
function CalendarPicker() {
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
      <h2 id="calendars-title" className="font-display text-[1.6rem] font-semibold tracking-tight">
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
                <select
                  aria-label={`Meetings to include from ${c.name}`}
                  value={c.personal ? 'personal' : 'invited'}
                  disabled={saving}
                  onChange={() => void toggle(c, true)}
                  className="mb-3 ml-9 max-w-[85%] rounded border border-ash bg-transparent p-1 text-sm"
                >
                  <option value="invited">Only meetings I’m invited to, organize or created</option>
                  <option value="personal">All meetings on this calendar</option>
                </select>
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

/** Single-key shortcuts on or off (WCAG 2.1.4), and the way to the full list. */
function KeyboardSettings() {
  const on = useSingleKeys()
  const shell = useOutletContext<ShellContext | undefined>()
  return (
    <section id="keyboard" aria-labelledby="keyboard-title" className="mt-12 scroll-mt-6">
      <h2 id="keyboard-title" className="font-display text-[1.6rem] font-semibold tracking-tight">
        Keyboard
      </h2>
      <p className="mt-2 text-ink-soft">
        Press <Keys spec="?" /> anywhere to see every shortcut, and <Keys spec="mod+k" /> to open
        the command menu.
      </p>
      <SettingsCard>
        <label className={`flex cursor-pointer items-start gap-3 ${settingsRowPad}`}>
          <input
            type="checkbox"
            checked={on}
            data-testid="single-keys"
            onChange={(e) => setSingleKeys(e.target.checked)}
            className="mt-1 size-4 accent-ember"
          />
          <span>
            <span className="block font-medium text-ink">Single-key shortcuts</span>
            <span className="block text-sm text-ink-soft">
              Keys like <Keys spec="j" /> <Keys spec="x" /> and <Keys spec="?" /> work when you
              aren't typing. Turn them off if you use voice control or they get in your way.
              Shortcuts with ⌘ or Ctrl always work. On this device.
            </span>
          </span>
        </label>
        {shell ? (
          <SettingsBlock>
            <button
              type="button"
              data-testid="show-shortcuts"
              onClick={shell.openShortcuts}
              className={secondaryButton}
            >
              Show all shortcuts
            </button>
          </SettingsBlock>
        ) : null}
      </SettingsCard>
    </section>
  )
}
