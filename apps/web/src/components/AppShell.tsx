import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  Navigate,
  Outlet,
  useLocation,
  useMatches,
  useOutletContext,
  useParams,
} from 'react-router'
import { BoardsSidebar } from '../apps/boards/BoardsSidebar'
import { BriefcastSidebar } from '../apps/briefcast/BriefcastSidebar'
import { ClipsSidebar } from '../apps/clips/ClipsSidebar'
import { DictateSidebar } from '../apps/dictate/DictateSidebar'
import { FilesSidebar } from '../apps/files/FilesSidebar'
import { RecordingIndicator } from '../apps/meetings/components/RecordingIndicator'
import { useLive } from '../apps/meetings/live/liveState'
import { useRecordingTitle } from '../apps/meetings/live/useRecordingTitle'
import { MeetingsSidebar } from '../apps/meetings/MeetingsSidebar'
import { NotesSidebar } from '../apps/notes/NotesSidebar'
import { appForPath, isAppEnabled, ownerOfPath } from '../apps/registry'
import { TasksSidebar } from '../apps/tasks/TasksSidebar'
import { useAuthState } from '../auth/AuthContext'
import { isVoiceEdition, product } from '../brand/product'
import { BreakOverlay } from '../breaks/BreakOverlay'
import { breaks } from '../breaks/breaks'
import { loadBreakSettings } from '../breaks/settings'
import { useEggs } from '../eggs/useEggs'
import { useMacOpenFiles } from '../hooks/useMacOpenFiles'
import { useMacScreenshots } from '../hooks/useMacScreenshots'
import { MOBILE_QUERY, useMediaQuery } from '../hooks/useMediaQuery'
import { formatSpec } from '../keyboard/keys'
import { SHOW_SHORTCUTS_EVENT, ShortcutsSheet } from '../keyboard/ShortcutsSheet'
import { useKeyListener, useShortcut } from '../keyboard/shortcuts'
import { useAppShortcuts } from '../keyboard/useAppShortcuts'
import { useBuiltInCommands } from '../keyboard/useBuiltInCommands'
import { BUILD_VERSION, takeUpdatedVersion } from '../lib/appUpdate'
import { isOnline, onBackOnline, useOnline } from '../lib/connection'
import { clearServed, useScreenCopies } from '../lib/deviceCopy'
import { displayName } from '../lib/paths'
import { connectMacMusic } from '../music/macBridge'
import { music } from '../music/player'
import { NOT_FOUND_ROUTE_ID } from '../routes/notFound'
import { SessionProvider, useSession } from '../state/session'
import { forgetDeletedTheme } from './AppearanceSettings'
import { AppIconSync } from './AppIconSync'
import { AppRail, rememberAppLocation } from './AppRail'
import { AssistantHost } from './assistant/AssistantHost'
import { useFocusTrap } from './focusTrap'
import { Icon } from './Icon'
import { InstallBar } from './InstallBar'
import { OfflineBar, OfflineEmpty } from './Offline'
import { Sidebar, SidebarFrame } from './Sidebar'
import { SeasonalTouches } from './seasonal/SeasonalTouches'
import { useSwitchFx } from './useSwitchFx'
import { useWinSounds } from './useWinSounds'

const CommandK = lazy(() => import('./CommandK'))

export interface ShellContext {
  compact: boolean
  openDrawer: () => void
  openSearch: () => void
  /** Opens the keyboard shortcuts sheet (`?`). */
  openShortcuts: () => void
}

export function useShell(): ShellContext {
  return useOutletContext<ShellContext>()
}

/**
 * The signed-in frame around every app: the active app's sidebar (a drawer on phones), the
 * routed page, Cmd-K, notices, and the recording indicator while a meeting is live. One
 * layout route wraps all apps, so switching apps keeps the session and the socket.
 */
const VOICE_HIDDEN_PREFIXES = [
  '/meetings/ask',
  '/meetings/brief',
  '/meetings/recap',
  '/meetings/booking',
  '/pages',
  '/settings/101',
  '/settings/screenshots',
  '/settings/breaks',
]

function isVoiceBlockedPath(pathname: string): boolean {
  if (!isVoiceEdition()) return false
  if (VOICE_HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return true
  const owner = ownerOfPath(pathname)
  return owner !== undefined && !isAppEnabled(owner.id)
}

export default function AppShell() {
  const auth = useAuthState()
  const location = useLocation()
  if (auth.status === 'loading') return null
  if (auth.status === 'signed-out') {
    // The query comes along: a shared link's save page (/links/save?url=…) needs it after sign-in.
    return (
      <Navigate to="/sign-in" replace state={{ from: `${location.pathname}${location.search}` }} />
    )
  }
  if (isVoiceBlockedPath(location.pathname)) {
    return <Navigate to="/meetings" replace />
  }
  return (
    <SessionProvider>
      <ShellLayout />
    </SessionProvider>
  )
}

/**
 * Screens that open offline with what's on the device (docs/PLAN-offline.md): a doc (from its
 * waiting save), what's kept on the device, Settings (to sign out) and voice notes (kept and
 * sent later). Any other screen opened offline says
 * "Not available offline yet"; one already open when the connection drops keeps what it shows.
 */
function opensOffline(pathname: string): boolean {
  return (
    /^\/docs\/[^/]+\/.+/.test(pathname) ||
    pathname === '/docs/kept' ||
    // Your account (Sign out works offline: it's finished when the connection is back).
    pathname === '/settings' ||
    pathname === '/dictate/voice'
  )
}

/**
 * Screens that open offline from the device's copy of what was read (step B7). One that finds
 * nothing kept says "Not available offline yet".
 */
export function opensFromCopy(pathname: string): boolean {
  return (
    /^\/(today|tasks|notes|links)(\/|$)/.test(pathname) ||
    pathname === '/docs' ||
    (/^\/meetings(\/|$)/.test(pathname) && !pathname.startsWith('/meetings/live'))
  )
}

/** Whether this screen was opened while offline (and the app is still offline). */
function useOpenedOffline(): boolean {
  const location = useLocation()
  const online = useOnline()
  const [opened, setOpened] = useState(() => ({ key: location.key, offline: !isOnline() }))
  if (opened.key !== location.key) setOpened({ key: location.key, offline: !isOnline() })
  else if (online && opened.offline) setOpened({ key: location.key, offline: false })
  return !online && opened.key === location.key && opened.offline
}

function decodePath(splat: string | undefined): string | null {
  if (!splat) return null
  try {
    return decodeURIComponent(splat)
  } catch {
    return splat
  }
}

function ShellLayout() {
  const params = useParams()
  const location = useLocation()
  const session = useSession()
  useMacScreenshots()
  useMacOpenFiles()
  const compact = useMediaQuery(MOBILE_QUERY)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchLoaded, setSearchLoaded] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [sidebarHidden, setSidebarHidden] = useState(false)
  const activeSpace = params.space ?? null
  const activePath = decodePath(params['*'])
  const { setSpace } = session
  const owner = ownerOfPath(location.pathname)
  const app = owner ?? appForPath(location.pathname)
  const hasSidebar = owner !== undefined && owner.sidebar !== false
  const live = useLive()
  // What a screen showed from the device belongs to that screen (B3): a new one starts afresh,
  // before its own reads begin (layout effects run before the screen's data effects).
  useLayoutEffect(() => {
    if (location.key) clearServed()
  }, [location.key])
  useEffect(() => onBackOnline(clearServed), [])
  const offlineHere = useOpenedOffline()
  const copies = useScreenCopies()
  const nothingHere =
    offlineHere &&
    !opensOffline(location.pathname) &&
    (!opensFromCopy(location.pathname) ||
      (copies.inFlight === 0 && copies.since === null && copies.missed > 0))
  // Once a screen says "Not available offline yet" it stays so until you move on or the
  // connection is back, so it isn't swapped in and out as its other reads finish.
  const [emptyKey, setEmptyKey] = useState<string | null>(null)
  if (nothingHere && emptyKey !== location.key) setEmptyKey(location.key)
  const openedOffline = nothingHere || (offlineHere && emptyKey === location.key)
  // The voice notes page shows its own recording, and what any other meeting is doing.
  const onLivePage =
    live !== null &&
    (location.pathname === `/meetings/live/${live.id}` || location.pathname === '/dictate/voice')
  useRecordingTitle(live)

  // This window just reloaded itself into a new release: say so once (PLAN-reload-after-updates R7).
  const { notify } = session
  useEffect(() => {
    let store: Storage | null = null
    try {
      store = window.sessionStorage
    } catch {}
    const updated = takeUpdatedVersion(BUILD_VERSION, store)
    if (updated) notify(`${product()} updated to ${updated}`)
  }, [notify])

  // A theme of your own deleted on another device stops showing here too (PLAN-ai-themes R9).
  useEffect(() => {
    void forgetDeletedTheme()
  }, [])

  // Background music (docs/PLAN-background-music.md): watches recordings, and resumes at the first
  // click if it was left on.
  useEffect(() => {
    music().start()
    // Inside the Mac app, its menus play and pause it (M9).
    return connectMacMusic(music())
  }, [])

  // Screen breaks (docs/PLAN-breaks.md): one tab keeps the timer; the Mac app keeps its own.
  useEffect(() => {
    void loadBreakSettings()
    return breaks().start()
  }, [])

  // The sidebar follows the open doc's space.
  useEffect(() => {
    if (activeSpace) setSpace(activeSpace)
  }, [activeSpace, setSpace])

  // Navigating closes the drawer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every location change.
  useEffect(() => {
    setDrawerOpen(false)
  }, [location.key])

  // An address no page owns isn't a place to come back to from the rail.
  const lost = useMatches().some((m) => m.id === NOT_FOUND_ROUTE_ID)
  useEffect(() => {
    if (!lost) rememberAppLocation(location.pathname, location.search)
  }, [lost, location.pathname, location.search])

  // A ripple from the click when the open tool changes (docs/PLAN-switch-ripple.md).
  useSwitchFx(ownerOfPath(location.pathname)?.id ?? null)
  useWinSounds()

  const openSearch = useCallback(() => {
    setSearchLoaded(true)
    setSearchOpen(true)
    setDrawerOpen(false)
  }, [])

  // The one key listener for the whole app (keyboard/shortcuts.ts); pages bind to it.
  useKeyListener()

  // Cmd/Ctrl-K anywhere. The editor claims it first when text is selected (make a link),
  // and marks the event handled, so the listener leaves it alone.
  useShortcut('global.commandK', () => {
    setSearchLoaded(true)
    setSearchOpen((open) => !open)
    setShortcutsOpen(false)
    return true
  })
  useShortcut('global.help', () => {
    setShortcutsOpen(true)
    return true
  })
  useShortcut('global.sidebar', () => {
    if (compact) setDrawerOpen((open) => !open)
    else {
      // Focus inside the sidebar would drop to the page's body; it goes to the page instead.
      if (!sidebarHidden && document.activeElement?.closest('[data-sidebar-frame]'))
        document.querySelector<HTMLElement>('main')?.focus()
      setSidebarHidden((hidden) => !hidden)
    }
    return true
  })
  useAppShortcuts({ app: app.id, openSearch })
  useBuiltInCommands({ openShortcuts: () => setShortcutsOpen(true) })
  // The Mac app's Help → Keyboard Shortcuts (docs/PLAN-mac-app-menu.md).
  useEffect(() => {
    const open = () => setShortcutsOpen(true)
    window.addEventListener(SHOW_SHORTCUTS_EVENT, open)
    return () => window.removeEventListener(SHOW_SHORTCUTS_EVENT, open)
  }, [])
  useEggs()

  // Warm the palette's chunk while idle so the first Cmd-K opens instantly.
  useEffect(() => {
    const warm = setTimeout(() => void import('./CommandK'), 2500)
    return () => clearTimeout(warm)
  }, [])

  const context: ShellContext = {
    compact,
    openDrawer: () => setDrawerOpen(true),
    openSearch,
    openShortcuts: () => setShortcutsOpen(true),
  }

  // One frame for every app, so switching apps swaps the body without replaying the warm-up.
  const sidebar = (
    <SidebarFrame app={app}>
      {app.id === 'meetings' ? (
        <MeetingsSidebar activeSpace={activeSpace} activePath={activePath} />
      ) : app.id === 'dictate' ? (
        <DictateSidebar />
      ) : app.id === 'clips' ? (
        <ClipsSidebar />
      ) : app.id === 'tasks' ? (
        <TasksSidebar />
      ) : app.id === 'notes' ? (
        <NotesSidebar />
      ) : app.id === 'boards' ? (
        <BoardsSidebar />
      ) : app.id === 'files' ? (
        <FilesSidebar />
      ) : app.id === 'briefcast' ? (
        <BriefcastSidebar />
      ) : (
        <Sidebar activeSpace={activeSpace} activePath={activePath} onOpenSearch={openSearch} />
      )}
    </SidebarFrame>
  )

  return (
    <div className="app-shell flex h-full min-h-0 flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
      {/* The first Tab stop: past the rail and sidebar to the page. */}
      <button
        type="button"
        data-testid="skip-link"
        onClick={() => document.getElementById('main')?.focus()}
        className="sr-only z-50 rounded-lg bg-paper-raised px-3 py-2 text-sm font-medium text-ink shadow-float focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </button>
      <InstallBar />
      <OfflineBar />
      {isVoiceEdition() ? null : <BreakOverlay />}
      {isVoiceEdition() ? null : <SeasonalTouches />}
      <AppIconSync />
      <div className="flex min-h-0 flex-1">
        {compact ? (
          drawerOpen ? (
            <MobileDrawer onClose={() => setDrawerOpen(false)}>{sidebar}</MobileDrawer>
          ) : null
        ) : (
          <>
            <AppRail orientation="vertical" onShortcuts={() => setShortcutsOpen(true)} />
            {!hasSidebar ? null : sidebarHidden ? (
              // ⌘\ hid it: a slim strip brings it back for anyone without the key.
              <button
                type="button"
                data-testid="show-sidebar"
                aria-label="Show the sidebar"
                title={`Show the sidebar (${formatSpec('mod+\\').join('')})`}
                onClick={() => setSidebarHidden(false)}
                className="flex h-full w-3 shrink-0 items-center justify-center border-r border-ash/70 text-ink-faint hover:w-6 hover:bg-paper-raised focus-visible:w-6 [@media(pointer:coarse)]:w-7"
              >
                <Icon name="chevron" className="size-3" />
              </button>
            ) : (
              <div className="relative h-full w-[var(--sidebar-width)] shrink-0" data-sidebar-frame>
                {sidebar}
                {/* ⌘\ on a keyboard; this for a finger (an upright iPad wants the room). */}
                <button
                  type="button"
                  data-testid="hide-sidebar"
                  aria-label="Hide the sidebar"
                  title={`Hide the sidebar (${formatSpec('mod+\\').join('')})`}
                  onClick={() => setSidebarHidden(true)}
                  className="tap-target absolute top-3 right-2 z-10 flex size-7 items-center justify-center rounded-md text-ink-faint hover:bg-paper-raised hover:text-ink"
                >
                  <Icon name="sidebar" className="size-4" />
                </button>
              </div>
            )}
          </>
        )}

        <main
          id="main"
          tabIndex={-1}
          data-strip={live && !onLivePage ? '' : undefined}
          className="shell-main flex h-full min-w-0 flex-1 flex-col outline-none"
        >
          {live && !onLivePage ? <RecordingIndicator live={live} variant="strip" /> : null}
          {openedOffline ? <OfflineEmpty /> : <Outlet context={context} />}
        </main>
      </div>

      {compact ? <AppRail orientation="horizontal" /> : null}

      {isVoiceEdition() ? null : (
        <AssistantHost
          compact={compact}
          page={
            activeSpace && activePath
              ? { space: activeSpace, path: activePath, title: displayName(activePath) }
              : null
          }
        />
      )}

      {searchLoaded ? (
        <Suspense fallback={null}>
          <CommandK open={searchOpen} onOpenChange={setSearchOpen} />
        </Suspense>
      ) : null}

      {shortcutsOpen ? (
        <ShortcutsSheet
          app={ownerOfPath(location.pathname)?.id ?? null}
          onClose={() => setShortcutsOpen(false)}
        />
      ) : null}

      <div
        aria-live="polite"
        className={`pointer-events-none fixed right-4 left-4 z-50 flex max-w-sm flex-col gap-2 sm:left-auto ${compact ? 'bottom-[calc(8.25rem+env(safe-area-inset-bottom))]' : 'bottom-18'}`}
      >
        {session.notices.map((notice) => (
          <div
            key={notice.id}
            className="pointer-events-auto flex items-start gap-3 rounded-lg border border-ash bg-paper-raised px-3.5 py-2.5 text-sm text-ink shadow-float"
          >
            <span className="flex-1">{notice.message}</span>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => session.dismiss(notice.id)}
              className="text-ink-faint hover:text-ink"
            >
              <Icon name="close" className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

function MobileDrawer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null)
  useFocusTrap(panel, { onEscape: onClose })
  return (
    <div className="fixed inset-0 z-40 flex">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label="Sidebar"
        className="h-full w-[min(85vw,var(--sidebar-width))] bg-paper-sunk pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] shadow-float outline-none"
      >
        {children}
      </div>
      <button
        type="button"
        aria-label="Close sidebar"
        tabIndex={-1}
        onClick={onClose}
        className="flex-1 bg-paper-sunk/60 backdrop-blur-[1px]"
      />
    </div>
  )
}
