// The commands every page has in Command-K: create anything, go to every place that isn't an
// app (apps are Command-K's own "Go to" rows), and change this device's preferences.

import { useNavigate } from 'react-router'
import { boardsApi } from '../api/boards'
import { notesBus } from '../apps/notes/useNotes'
import { isVoiceEdition, product } from '../brand/product'
import { GUIDE_NAMES } from '../guide/guideNames'
import { boardUrl, DOCS_ROOT, docUrl } from '../lib/paths'
import { useSeasonalChoice, writeSeasonal } from '../lib/seasons'
import { chooseTheme } from '../lib/theme'
import type { FindState } from '../routes/settings/SettingsSearch'
import { SETTINGS_INDEX } from '../routes/settings/searchIndex'
import { useSession } from '../state/session'
import { untitledDocPath } from '../state/treeStore'
import { TOUR_REPLAY } from '../tour/replay'
import { type Command, useCommands } from './commands'
import { setSingleKeys, useSingleKeys } from './prefs'

/** Puts the cursor in `selector` once the page that holds it has rendered (up to 2 s). */
function focusWhenReady(selector: string) {
  const started = Date.now()
  const tick = () => {
    const el = document.querySelector<HTMLElement>(selector)
    if (el) el.focus()
    else if (Date.now() - started < 2000) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/** Settings sections that already have a command of their own. */
const OWN_ROWS = new Set(['ai-tools', 'mac-app'])

export function useBuiltInCommands({ openShortcuts }: { openShortcuts: () => void }): void {
  const navigate = useNavigate()
  const session = useSession()
  const singleKeys = useSingleKeys()
  const seasonal = useSeasonalChoice()
  const { notify } = session
  const isAdmin = session.me?.principal.isAdmin === true

  const commands: Command[] = [
    // Create
    {
      id: 'new-doc',
      title: 'New doc',
      group: 'create',
      icon: 'file',
      keywords: ['page', 'document', 'write', 'create'],
      run: () => {
        const space = session.space
        void untitledDocPath(session.tree, space, DOCS_ROOT).then((path) =>
          navigate(docUrl(space, path), { state: { newDoc: true } }),
        )
      },
    },
    {
      id: 'new-meeting',
      title: 'Start a meeting',
      group: 'create',
      icon: 'mic',
      keywords: ['new', 'record', 'notes', 'call'],
      run: () => navigate('/meetings/start'),
    },
    {
      id: 'new-task',
      title: 'New task',
      group: 'create',
      icon: 'tasks',
      keywords: ['todo', 'add', 'reminder'],
      run: () => navigate('/tasks', { state: { quickAdd: true } }),
    },
    {
      id: 'new-note',
      title: 'New note',
      group: 'create',
      icon: 'notes',
      keywords: ['jot', 'add', 'checklist'],
      run: () => {
        // A Notes page already open hears the bus; one about to open reads the state.
        navigate('/notes', { state: { newNote: true } })
        notesBus.emit({ type: 'new-note' })
      },
    },
    {
      id: 'new-voice-note',
      title: 'New voice note',
      group: 'create',
      icon: 'mic',
      keywords: ['dictate', 'record', 'speak'],
      run: () => navigate('/dictate/voice?start=1'),
    },
    {
      id: 'new-clip',
      title: 'Record a clip',
      group: 'create',
      icon: 'video',
      keywords: ['new', 'screen', 'camera', 'video', 'loom'],
      run: () => navigate('/clips/new'),
    },
    {
      id: 'new-board',
      title: 'New board',
      group: 'create',
      icon: 'board',
      keywords: ['whiteboard', 'draw', 'sketch'],
      run: () => {
        boardsApi.create({}).then(
          (board) => navigate(boardUrl(board.space, board.path), { state: { fresh: true } }),
          (err: unknown) => notify(err instanceof Error ? err.message : 'Couldn’t make the board'),
        )
      },
    },
    {
      id: 'new-form',
      title: 'New form',
      group: 'create',
      icon: 'form',
      keywords: ['survey', 'signup', 'request'],
      run: () => {
        navigate('/forms')
        focusWhenReady('[data-testid="new-form"]')
      },
    },
    {
      id: 'new-table',
      title: 'New table',
      group: 'create',
      icon: 'table',
      keywords: ['spreadsheet', 'sheet', 'grid'],
      run: () => {
        navigate('/tables')
        focusWhenReady('[data-testid="new-table"]')
      },
    },
    {
      id: 'save-link',
      title: 'Save a link',
      group: 'create',
      icon: 'bookmark',
      keywords: ['new', 'bookmark', 'read', 'later', 'url'],
      run: () => navigate('/links/save'),
    },

    // Go to (apps come from Command-K's own app rows)
    {
      id: 'go-settings',
      title: 'Settings',
      group: 'go',
      icon: 'gear',
      keywords: ['preferences', 'account', 'tokens'],
      shortcut: 'go.settings',
      run: () => navigate('/settings'),
    },
    {
      id: 'go-tour',
      title: 'Take the tour',
      group: 'go',
      icon: 'flag',
      keywords: ['walkthrough', 'welcome', 'help', 'onboarding', 'getting started', 'tips'],
      run: () => navigate(TOUR_REPLAY),
    },
    // "What is Clips?" opens that app's card in Hotsauce 101 (docs/PLAN-tour-and-101.md H5).
    ...GUIDE_NAMES.map(
      (entry): Command => ({
        id: `guide-${entry.id}`,
        title: `What is ${entry.name}? · ${product()} 101`,
        group: 'go',
        icon: 'help',
        keywords: [
          'explain',
          'learn',
          'guide',
          'video',
          'what is',
          `${product().toLowerCase()} 101`,
        ],
        typedOnly: true,
        run: () => navigate(`/settings/101#${entry.id}`),
      }),
    ),
    {
      id: 'go-graph',
      title: 'Graph',
      group: 'go',
      icon: 'graph',
      keywords: ['links', 'backlinks', 'map', 'network', 'connections', 'mentions'],
      run: () => navigate('/docs/graph'),
    },
    {
      id: 'go-agent-brief',
      title: 'Agent brief',
      group: 'go',
      icon: 'sparkle',
      keywords: ['priorities', 'claude', 'ai'],
      run: () => navigate('/meetings/brief'),
    },
    {
      id: 'go-year-in-review',
      title: 'Year in review',
      group: 'go',
      icon: 'star',
      keywords: ['recap', 'wrapped', 'my year', 'stats', 'team year'],
      run: () => navigate('/meetings/recap'),
    },
    {
      id: 'go-connect-claude',
      title: 'Connect an AI tool',
      group: 'go',
      icon: 'sparkle',
      keywords: ['mcp', 'token', 'ai', 'claude', 'chatgpt', 'cursor', 'codex', 'code', 'desktop'],
      run: () => navigate('/settings/connections#ai-tools'),
    },
    {
      id: 'go-mac-app',
      title: 'Mac app',
      group: 'go',
      icon: 'laptop',
      keywords: ['download', 'desktop', 'dictation'],
      run: () => navigate('/settings/apps#mac-app'),
    },
    {
      id: 'go-feedback',
      title: 'Send feedback',
      group: 'go',
      icon: 'chat',
      keywords: ['bug', 'idea', 'report'],
      run: () => navigate('/feedback'),
    },

    // Preferences
    {
      id: 'theme-light',
      title: 'Light theme',
      group: 'prefs',
      icon: 'palette',
      keywords: ['appearance', 'mode', 'colors'],
      run: () => chooseTheme('light'),
    },
    {
      id: 'theme-dark',
      title: 'Dark theme',
      group: 'prefs',
      icon: 'palette',
      keywords: ['appearance', 'mode', 'night', 'colors'],
      run: () => chooseTheme('dark'),
    },
    {
      id: 'theme-system',
      title: 'Match the system theme',
      group: 'prefs',
      icon: 'palette',
      keywords: ['appearance', 'mode', 'auto', 'colors'],
      run: () => chooseTheme('system'),
    },
    {
      id: 'theme-sun',
      title: 'Follow the sun (light by day, dark at night)',
      group: 'prefs',
      icon: 'palette',
      keywords: ['appearance', 'mode', 'auto', 'sunrise', 'sunset', 'colors'],
      run: () => chooseTheme('sun'),
    },
    {
      // docs/PLAN-seasonal-touches.md S1
      id: 'seasonal',
      title: seasonal === 'off' ? 'Turn on seasonal touches' : 'Turn off seasonal touches',
      group: 'prefs',
      icon: 'palette',
      keywords: ['snow', 'winter', 'frost', 'lights', 'holiday', 'animation', 'motion', 'seasons'],
      run: () => writeSeasonal(seasonal === 'off' ? 'auto' : 'off'),
    },
    {
      id: 'single-keys',
      title: singleKeys ? 'Turn off single-key shortcuts' : 'Turn on single-key shortcuts',
      group: 'prefs',
      icon: 'sliders',
      keywords: ['keyboard', 'accessibility', 'voice'],
      run: () => setSingleKeys(!singleKeys),
    },
    {
      id: 'shortcuts',
      title: 'Keyboard shortcuts',
      group: 'prefs',
      icon: 'sliders',
      keywords: ['keys', 'help', 'hotkeys', 'cheat'],
      shortcut: 'global.help',
      run: openShortcuts,
    },

    // Every Settings section, once something is typed (docs/PLAN-settings-search.md S8). AI tools
    // and the Mac app already have their own rows above.
    ...SETTINGS_INDEX.filter(
      (entry) => (!entry.admin || isAdmin) && !entry.macOnly && !OWN_ROWS.has(entry.id),
    ).map(
      (entry): Command => ({
        id: `setting-${entry.id}`,
        title: `${entry.title} · Settings`,
        group: 'go',
        icon: 'gear',
        keywords: [entry.page, entry.summary, ...entry.words],
        typedOnly: true,
        run: () => navigate(entry.to, { state: { settingsFind: entry.title } satisfies FindState }),
      }),
    ),
  ]

  const voice = isVoiceEdition()
  const VOICE_COMMAND_IDS = new Set([
    'new-meeting',
    'new-voice-note',
    'go-settings',
    'go-connect-claude',
    'go-mac-app',
    'go-feedback',
    'theme-light',
    'theme-dark',
    'theme-system',
    'theme-sun',
    'single-keys',
    'shortcuts',
  ])
  const visibleCommands = voice
    ? commands.filter(
        (c) =>
          VOICE_COMMAND_IDS.has(c.id) ||
          (c.id.startsWith('setting-') &&
            !c.id.includes('screenshot') &&
            !c.id.includes('break') &&
            !c.id.includes('101') &&
            !c.id.includes('recap')),
      )
    : commands

  useCommands(visibleCommands, `${singleKeys}:${isAdmin}:${voice}`)
}
