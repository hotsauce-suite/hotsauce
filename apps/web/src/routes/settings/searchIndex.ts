// What Settings search finds (docs/PLAN-settings-search.md, S2): every section of every Settings
// page, with the everyday words people type for it. `title` is the section's heading exactly as
// the page shows it (or how it starts, where the heading has the product's name in it): search
// finds the section on its page by it, and a test checks every one is there (S7).

export interface SettingEntry {
  id: string
  title: string
  /** The Settings page it's on, as the menu names it. */
  page: string
  to: string
  summary: string
  /** Other words people use for it. */
  words: readonly string[]
  /** On an Organization page: admins only (S6). */
  admin?: true
  /** Only inside the Mac app; a browser never shows it. */
  macOnly?: true
}

const MAC = { page: 'This Mac', to: '/settings/mac', macOnly: true as const }
const GENERAL = { page: 'General', to: '/settings' }
const APPEARANCE = { page: 'Appearance', to: '/settings/appearance' }
const CONNECTIONS = { page: 'Connections', to: '/settings/connections' }
const APPS = { page: 'Hotsauce Apps', to: '/settings/apps' }
const GUIDE = { page: 'Hotsauce 101', to: '/settings/101' }
const DICTATE = { page: 'Dictate', to: '/settings/dictate' }
const DICTATE_MAC = { ...DICTATE, macOnly: true as const }
const MEETINGS = { page: 'Meetings', to: '/settings/meetings' }
const MEETINGS_MAC = { ...MEETINGS, macOnly: true as const }
const SCREENSHOTS = { page: 'Screenshots', to: '/settings/screenshots' }
const SCREENSHOTS_MAC = { ...SCREENSHOTS, macOnly: true as const }
const BREAKS = { page: 'Breaks', to: '/settings/breaks' }
const UPDATES = { page: 'Updates', to: '/settings/updates' }
const org = (page: string, path = '') => ({
  page,
  to: `/settings/organization${path}`,
  admin: true as const,
})

export const SETTINGS_INDEX: readonly SettingEntry[] = [
  // This Mac, only inside the Mac app (docs/PLAN-one-settings.md R13)
  {
    id: 'mac-login',
    title: 'App',
    ...MAC,
    summary: 'Open at login, the menu bar icon, and the Needs you count.',
    words: ['open at login', 'launch at login', 'startup', 'menu bar', 'icon', 'notch'],
  },
  {
    id: 'mac-open-at-login',
    title: 'Open at login',
    ...MAC,
    summary: 'Start the Mac app when you log in.',
    words: ['launch at login', 'startup', 'start automatically', 'boot'],
  },
  {
    id: 'mac-menu-bar',
    title: 'Show in menu bar',
    ...MAC,
    summary: 'The icon in the menu bar, and what to do when the notch hides it.',
    words: ['menu bar', 'icon', 'notch', 'status bar', 'tray'],
  },
  {
    id: 'mac-needs-you-count',
    title: 'Show the Needs you count',
    ...MAC,
    summary: 'How many things need you, on the Dock icon and beside the menu bar icon.',
    words: ['needs you', 'badge', 'dock', 'count', 'unread', 'number'],
  },
  {
    id: 'mac-permissions',
    title: 'Permissions',
    ...MAC,
    summary: 'Microphone, Accessibility, Location and Notifications, and Run setup again.',
    words: [
      'microphone',
      'mic',
      'accessibility',
      'location',
      'notifications',
      'privacy',
      'allow',
      'setup',
      'set up',
    ],
  },
  {
    id: 'mac-run-setup',
    title: 'First-run steps',
    ...MAC,
    summary: 'Run setup again: walks through the first-run steps, changing nothing.',
    words: ['run setup again', 'setup', 'onboarding', 'permissions', 'walkthrough'],
  },

  // General
  {
    id: 'account',
    title: 'Account',
    ...GENERAL,
    summary: 'Who you’re signed in as, and Sign out.',
    words: ['sign out', 'log out', 'email', 'profile', 'name', 'me'],
  },
  {
    id: 'notifications',
    title: 'Notifications',
    ...GENERAL,
    summary: 'Reminders before meetings and due tasks, check-ins and the daily briefing.',
    words: ['alerts', 'reminders', 'push', 'notify', 'sound', 'briefing', 'test notification'],
  },
  {
    id: 'keyboard',
    title: 'Keyboard',
    ...GENERAL,
    summary: 'Single-key shortcuts and the list of every shortcut.',
    words: ['shortcuts', 'keys', 'hotkeys', 'single-key', 'voice control', 'accessibility'],
  },
  {
    id: 'weather',
    title: 'Weather',
    ...GENERAL,
    summary: 'Where Today’s weather is for, on this device.',
    words: ['location', 'city', 'place', 'forecast', 'today', 'temperature'],
  },

  // Appearance
  {
    id: 'appearance',
    title: 'Appearance',
    ...APPEARANCE,
    summary: 'Light, dark, or a theme of your own made from a description.',
    words: [
      'dark mode',
      'light mode',
      'system',
      'system theme',
      'theme',
      'themes',
      'colors',
      'colours',
      'night',
      'look',
      'fonts',
      'custom theme',
      'ai theme',
      'ripple',
      'animation',
      'motion',
      'click sound',
      'sound',
      'sounds',
      'small wins',
      'celebrate',
      'task done sound',
      'pepper',
      'mascot',
      'character',
      'seasonal',
      'seasons',
      'snow',
      'winter',
      'frost',
      'holiday',
      'lights',
    ],
  },
  {
    id: 'app-icon',
    title: 'App icon',
    ...APPEARANCE,
    summary: 'The icon in your browser tab, Dock and home screen on this device.',
    words: ['icon', 'app icon', 'dock icon', 'favicon', 'tab icon', 'home screen', 'bottle'],
  },
  {
    id: 'today-sky',
    title: 'Today’s sky',
    ...APPEARANCE,
    summary:
      'The picture behind your greeting on Today: the sky with the sun or moon, a sun path, or none.',
    words: ['sun', 'moon', 'sunrise', 'sunset', 'sky', 'scene', 'today', 'animation', 'daylight'],
  },

  // Connections
  {
    id: 'ai-tools',
    title: 'Connect an AI tool',
    ...CONNECTIONS,
    summary: 'Tokens for Claude Code, Cursor and other AI tools and scripts.',
    words: [
      'claude',
      'chatgpt',
      'cursor',
      'codex',
      'mcp',
      'token',
      'access token',
      'api key',
      'scripts',
    ],
  },
  {
    id: 'connected-apps',
    title: 'Connect by signing in',
    ...CONNECTIONS,
    summary: 'Add Claude, ChatGPT or Grok as a connector with no token.',
    words: ['claude', 'chatgpt', 'grok', 'connector', 'mcp', 'oauth', 'connected apps'],
  },

  // Hotsauce Apps
  {
    id: 'mac-app',
    title: 'Mac app',
    ...APPS,
    summary: 'Download the Mac app: dictation, call recording and reminders.',
    words: ['download', 'desktop', 'dictate', 'dictation', 'install', 'macos', 'update'],
  },
  {
    id: 'web-app',
    title: 'Web app',
    ...APPS,
    summary: 'Install the app from Chrome or on your phone’s Home Screen.',
    words: ['install', 'pwa', 'home screen', 'phone', 'iphone', 'dock', 'taskbar'],
  },
  {
    id: 'phone-shortcuts',
    title: 'Phone shortcuts',
    ...APPS,
    summary: 'One tap from your phone to a voice note, a new task, Save link, Ask or Ramble.',
    words: ['shortcut', 'shortcuts', 'android', 'iphone', 'action button', 'widget', 'home screen'],
  },
  {
    id: 'extension',
    title: 'Chrome extension',
    ...APPS,
    summary: 'Notes on Google Meet calls, and saving pages to Links.',
    words: ['browser', 'google meet', 'save page', 'links', 'install', 'plugin', 'add-on'],
  },

  // Hotsauce 101 (docs/PLAN-tour-and-101.md H5)
  {
    id: 'guide',
    title: 'Hotsauce 101',
    ...GUIDE,
    summary: 'What each app is for, with a short video of each.',
    words: [
      'guide',
      'help',
      'learn',
      'tutorial',
      'what is',
      'apps',
      'video',
      'walkthrough',
      'getting started',
      'onboarding',
    ],
  },

  // Tools: Dictate
  {
    id: 'dictate-models',
    title: 'Models',
    ...DICTATE,
    summary: 'Online or on-Mac speech recognition, and Fast, Careful or Off cleanup.',
    words: ['dictate', 'dictation', 'speech', 'cleanup', 'model', 'models', 'offline', 'voice'],
  },
  {
    id: 'mac-send-key',
    title: 'Send key',
    ...DICTATE,
    summary: 'The key that stops a dictation, pastes it and presses Return.',
    words: ['send', 'space', 'return', 'enter', 'tab', 'submit', 'chat', 'slack', 'dictate'],
  },
  {
    id: 'mac-sounds',
    title: 'Sounds',
    ...DICTATE,
    summary: 'The sounds dictation makes as it starts, stops and sends.',
    words: ['sound', 'chime', 'click', 'beep', 'pop', 'theme', 'mute', 'silent', 'dictate'],
  },
  {
    id: 'dictate-modes',
    title: 'Per-app modes',
    ...DICTATE,
    summary: 'Auto-switch dictation formatting rules by Mac app (Coding, Email, Chat, custom).',
    words: [
      'mode',
      'modes',
      'per-app',
      'app',
      'coding',
      'email',
      'chat',
      'cursor',
      'slack',
      'instructions',
      'dictate',
    ],
  },
  {
    id: 'dictate-style',
    title: 'How I write',
    ...DICTATE,
    summary: 'Optional writing style note used by Write it out mode.',
    words: ['style', 'tone', 'voice', 'write', 'writing', 'dictate', 'email', 'message'],
  },
  {
    id: 'mac-account',
    title: 'Dictate on this Mac',
    ...DICTATE_MAC,
    summary: 'The account Dictate is connected as, and Disconnect this Mac.',
    words: ['disconnect', 'connected', 'account', 'sign out', 'log out', 'dictate'],
  },
  {
    id: 'mac-dictation',
    title: 'Dictation',
    ...DICTATE_MAC,
    summary: 'The key you hold to dictate, Clean up or Literal, and the edge glow.',
    words: [
      'dictate',
      'hotkey',
      'shortcut',
      'key',
      'option',
      'fn',
      'globe',
      'mode',
      'literal',
      'clean up',
      'write it out',
      'glow',
      'voice',
      'typing',
    ],
  },
  {
    id: 'mac-hotkey',
    title: 'Dictation shortcut',
    ...DICTATE_MAC,
    summary: 'The key you hold to dictate.',
    words: ['hotkey', 'key', 'option', 'command', 'fn', 'globe', 'control', 'shift'],
  },
  {
    id: 'mac-microphone',
    title: 'Microphone for dictation',
    ...DICTATE_MAC,
    summary: 'Which microphone dictation records from.',
    words: ['mic', 'input', 'headset', 'airpods', 'usb', 'audio device'],
  },
  {
    id: 'mac-mouse-button',
    title: 'Dictate with a mouse button',
    ...DICTATE_MAC,
    summary: 'Use a mouse side button as the dictation key.',
    words: ['mouse', 'side button', 'back button', 'forward button', 'hotkey', 'shortcut'],
  },
  {
    id: 'mac-write-out-hotkey',
    title: 'Write it out key',
    ...DICTATE_MAC,
    summary:
      'Optional second key for a single Write it out dictation without changing your default mode.',
    words: ['write it out', 'shortcut', 'hotkey', 'second key', 'one-off', 'dictate'],
  },
  {
    id: 'mac-mode',
    title: 'Mode',
    ...DICTATE_MAC,
    summary: 'Clean up removes ums; Literal types exactly what you said.',
    words: ['clean up', 'literal', 'filler', 'ums', 'verbatim', 'write it out'],
  },
  {
    id: 'mac-live-text',
    title: 'Live text while dictating',
    ...DICTATE_MAC,
    summary: 'Choose Floating preview, Live typing straight into the app, or Off.',
    words: [
      'live',
      'real time',
      'realtime',
      'floating preview',
      'live typing',
      'captions',
      'dictate',
    ],
  },
  {
    id: 'mac-offline-speech',
    title: 'Offline speech on this Mac',
    ...DICTATE_MAC,
    summary:
      'Download the offline speech model so this Mac writes dictations up with no connection.',
    words: [
      'offline',
      'model',
      'download',
      'speech',
      'transcription',
      'transcribe',
      'cohere',
      'local',
      'on device',
      'dictate',
      'dictation',
    ],
  },
  {
    id: 'mac-edge-glow',
    title: 'Edge glow while dictating',
    ...DICTATE_MAC,
    summary: 'The glow around the window you’re talking into.',
    words: ['glow', 'flames', 'animation', 'reduce motion'],
  },
  {
    id: 'mac-quiet-audio',
    title: 'Other apps’ sound while dictating',
    ...DICTATE_MAC,
    summary: 'Lower or mute music and videos while the mic is on.',
    words: ['music', 'volume', 'mute', 'duck', 'quiet', 'spotify', 'youtube', 'audio'],
  },
  {
    id: 'mac-dictation-test',
    title: 'Test dictation key',
    ...DICTATE_MAC,
    summary: 'Hold the key and speak to see each step: key seen, mic on, words in.',
    words: ['test', 'not working', 'shortcut', 'hotkey', 'mic', 'slow', 'check'],
  },
  {
    id: 'mac-history',
    title: 'Dictation history',
    ...DICTATE_MAC,
    summary: 'How long dictations stay on this Mac, and Clear history.',
    words: ['history', 'clear', 'delete', 'keep', 'retention', 'days', 'privacy'],
  },
  {
    id: 'mac-keep-history',
    title: 'Keep history for',
    ...DICTATE_MAC,
    summary: 'Keep dictations on this Mac for 7, 30 or 90 days.',
    words: ['history', 'retention', 'days', 'keep'],
  },
  {
    id: 'mac-clear-history',
    title: 'Clear history',
    ...DICTATE_MAC,
    summary: 'Delete every dictation saved on this Mac.',
    words: ['delete', 'erase', 'remove', 'history'],
  },

  // Tools: Meetings
  {
    id: 'calendars',
    title: 'Calendars',
    ...MEETINGS,
    summary: 'Which Google calendars Meetings reads.',
    words: ['google calendar', 'events', 'meetings', 'schedule'],
  },
  {
    id: 'meetings-live-assist',
    title: 'Live assist',
    ...MEETINGS,
    summary: 'Start private real-time workspace and web search automatically during live meetings.',
    words: ['live assist', 'copilot', 'real-time', 'realtime', 'answers', 'meetings', 'auto-start'],
  },
  {
    id: 'mac-meetings',
    title: 'Meetings on this Mac',
    ...MEETINGS_MAC,
    summary: 'Meeting reminders, and the offer to take notes when a call starts.',
    words: ['reminders', 'notifications', 'calls', 'take notes', 'zoom', 'teams'],
  },
  {
    id: 'mac-reminders',
    title: 'Meeting reminders',
    ...MEETINGS_MAC,
    summary:
      'A card at the top of the screen a minute before each meeting, with one click to join and take notes.',
    words: ['reminder', 'notification', 'calendar', 'before meeting'],
  },
  {
    id: 'mac-call-notes',
    title: 'Offer to take notes when a call starts',
    ...MEETINGS_MAC,
    summary: 'Offers Take notes when a call starts in any app or browser.',
    words: ['take notes', 'call', 'zoom', 'teams', 'meet', 'detect'],
  },

  // Tools: Screenshots
  {
    id: 'mac-screenshots',
    title: 'Screenshots',
    ...SCREENSHOTS,
    summary: 'The screenshot shortcut, where shots are saved, and what happens after one.',
    words: ['screenshot', 'screen shot', 'capture', 'snap', 'shortcut', 'clipboard', 'preview'],
  },
  {
    id: 'mac-screenshot-shortcut',
    title: 'Screenshot shortcut',
    ...SCREENSHOTS_MAC,
    summary: 'The keys that take a screenshot, ⌥⇧4 unless you change it.',
    words: ['screenshot', 'capture', 'shortcut', 'keys', 'option shift 4'],
  },
  {
    id: 'mac-screenshot-folder',
    title: 'Save screenshots to',
    ...SCREENSHOTS_MAC,
    summary: 'The folder screenshots are saved in on this Mac.',
    words: ['screenshot', 'folder', 'pictures', 'finder', 'location'],
  },

  // Tools: Breaks
  {
    id: 'breaks',
    title: 'Breaks',
    ...BREAKS,
    summary: 'Reminders to look away from the screen: how often, how long, and how it looks.',
    words: ['break', 'rest', 'eyes', '20-20-20', 'pomodoro', 'reminder', 'screen time', 'stretch'],
  },

  // Updates & Help
  {
    id: 'updates',
    title: 'Updates',
    ...UPDATES,
    summary: 'Check for Mac app and server updates, see versions, and install.',
    words: ['version', 'upgrade', 'auto updates', 'check for updates', 'release', 'mac app'],
  },
  {
    id: 'whats-new',
    title: 'What’s new',
    page: 'Help',
    to: '/settings/whats-new',
    summary: 'Release notes, and which version this is.',
    words: ['release notes', 'changelog', 'version', 'changes', 'whats new', 'updates'],
  },

  // Organization: Workspace
  {
    id: 'org-names',
    title: 'Names',
    ...org('Workspace'),
    summary: 'What your organization and this workspace are called.',
    words: ['organization name', 'workspace name', 'rename', 'company', 'product name'],
  },
  {
    id: 'org-address',
    title: 'Address',
    ...org('Workspace'),
    summary: 'Where everyone opens this workspace, and moving it to a new address.',
    words: ['address', 'domain', 'url', 'web address', 'move', 'change domain', 'hostname', 'dns'],
  },
  {
    id: 'org-weather',
    title: 'Default weather city',
    ...org('Workspace'),
    summary: 'The city Today shows weather for when someone hasn’t picked one.',
    words: ['weather', 'location', 'city', 'today', 'forecast'],
  },
  {
    id: 'org-start-here',
    title: 'Start-here doc',
    ...org('Workspace'),
    summary: 'The doc new people see first on Today.',
    words: ['onboarding', 'welcome', 'new people', 'getting started', 'handbook'],
  },
  {
    id: 'org-chat',
    title: 'Team chat',
    ...org('Workspace'),
    summary: 'A Chat button in the sidebar that opens your team chat.',
    words: ['slack', 'chat link', 'chat button', 'messages'],
  },
  {
    id: 'org-chat-rooms',
    title: 'Chat rooms',
    ...org('Workspace'),
    summary: 'Where forms and check-ins post, and which rooms search and Ask can read.',
    words: [
      'forms',
      'slack',
      'webhook',
      'chat',
      'answers',
      'responses',
      'read for context',
      'chat search',
      'bot',
    ],
  },
  {
    id: 'org-claude-in-chat',
    title: 'Claude in chat',
    ...org('Workspace'),
    summary: 'Mention @Claude in the team chat and a Claude Code session answers in the thread.',
    words: ['claude', 'mention', 'bot', 'routine', 'agent', 'ai', 'chat', 'answer', 'webhook'],
  },

  // Organization: Brand
  {
    id: 'org-brand',
    title: 'Your brand',
    ...org('Brand', '/brand'),
    summary: 'Logo, colours, fonts and voice.',
    words: ['logo', 'colors', 'colours', 'fonts', 'voice', 'style', 'brand'],
  },

  // Organization: People and access
  {
    id: 'org-people',
    title: 'Who can sign in',
    ...org('People and access', '/people'),
    summary: 'Email domains, invited people and admins.',
    words: ['invite', 'invited people', 'email domains', 'admins', 'members', 'access', 'team'],
  },
  {
    id: 'org-sign-in',
    title: 'Sign-in',
    ...org('People and access', '/people'),
    summary: 'The sign-in service and its keys.',
    words: ['clerk', 'login', 'google sign-in', 'keys', 'authentication'],
  },
  {
    id: 'org-links',
    title: 'Read-only links',
    ...org('People and access', '/people'),
    summary: 'Whether people can share read-only links outside the organization.',
    words: ['share', 'sharing', 'public links', 'anyone with the link'],
  },

  // Organization: AI
  {
    id: 'org-ai',
    title: 'AI and transcription',
    ...org('AI', '/ai'),
    summary: 'The Anthropic and Deepgram keys.',
    words: ['anthropic', 'deepgram', 'claude', 'api key', 'transcripts', 'transcribe'],
  },
  {
    id: 'org-assistant',
    title: 'Assistant',
    ...org('AI', '/ai'),
    summary: 'Which model the assistant uses, and its monthly limit.',
    words: ['model', 'limit', 'spending', 'cost', 'ai chat', 'claude'],
  },

  // Organization: Data
  {
    id: 'org-storage',
    title: 'Where your files live',
    ...org('Data', '/data'),
    summary: 'GitHub or Forgejo for documents, and storage for audio.',
    words: ['github', 'forgejo', 'repositories', 'storage', 'r2', 's3', 'audio', 'files'],
  },
  {
    id: 'org-backups',
    title: 'Backups',
    ...org('Data', '/data'),
    summary: 'Nightly backups, and backing up now.',
    words: ['backup', 'restore', 'nightly', 'export'],
  },

  // Organization: Usage
  {
    id: 'org-usage',
    title: 'Usage',
    ...org('Usage', '/usage'),
    summary: 'Which apps people use.',
    words: ['analytics', 'stats', 'activity', 'adoption', 'apps'],
  },
]

/** Lowercase, without accents, curly quotes made plain, split on anything but letters and digits. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .map((w) => w.replace(/'/g, ''))
    .filter(Boolean)
}

/** Seasonal Year in review entry for Settings search (December 1 through January 31). */
export function recapSettingEntry(year: number): SettingEntry {
  return {
    id: 'year-in-review',
    title: `${year} in review`,
    page: 'Help',
    to: `/meetings/recap?year=${year}`,
    summary: `Your ${year} in meetings, and the team’s.`,
    words: ['year in review', 'recap', 'wrapped', 'summary', 'meetings', String(year)],
  }
}

/**
 * The sections whose words every typed word starts (S3), members' own only unless `admin` (S6),
 * and Mac-only ones only when `mac`.
 * Titles that start with the first typed word come first, then other title matches, then the rest,
 * each in the menu's order.
 */
export function searchSettings(
  query: string,
  {
    admin,
    mac = false,
    recapYear = null,
    index = SETTINGS_INDEX,
  }: {
    admin: boolean
    mac?: boolean
    recapYear?: number | null
    index?: readonly SettingEntry[]
  },
): SettingEntry[] {
  const typed = wordsOf(query)
  if (typed.length === 0) return []
  const entries = recapYear !== null ? [...index, recapSettingEntry(recapYear)] : index
  const scored: { entry: SettingEntry; rank: number; at: number }[] = []
  entries.forEach((entry, at) => {
    if ((entry.admin && !admin) || (entry.macOnly && !mac)) return
    const title = wordsOf(entry.title)
    const all = [
      ...title,
      ...wordsOf(entry.page),
      ...wordsOf(entry.summary),
      ...entry.words.flatMap(wordsOf),
    ]
    if (!typed.every((t) => all.some((w) => w.startsWith(t)))) return
    const first = typed[0] as string
    const rank = title[0]?.startsWith(first)
      ? 0
      : typed.every((t) => title.some((w) => w.startsWith(t)))
        ? 1
        : 2
    scored.push({ entry, rank, at })
  })
  return scored.sort((a, b) => a.rank - b.rank || a.at - b.at).map((s) => s.entry)
}
