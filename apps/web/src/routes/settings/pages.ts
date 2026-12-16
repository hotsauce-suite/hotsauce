// The pages of Settings (docs/PLAN-settings-pages.md): personal pages, tool-specific pages under
// Tools, and Organization pages for admins (Usage: docs/PLAN-app-usage.md).

export interface SettingsPage {
  id: string
  label: string
  to: string
}

export const YOUR_PAGES: SettingsPage[] = [
  { id: 'general', label: 'General', to: '/settings' },
  { id: 'appearance', label: 'Appearance', to: '/settings/appearance' },
  { id: 'connections', label: 'Connections', to: '/settings/connections' },
  { id: 'apps', label: 'Hotsauce Apps', to: '/settings/apps' },
  { id: 'guide', label: 'Hotsauce 101', to: '/settings/101' },
]

/** Only inside the Mac app (docs/PLAN-one-settings.md R1). */
export const MAC_PAGE: SettingsPage = { id: 'mac', label: 'This Mac', to: '/settings/mac' }

/** Tool-specific Settings pages, shown under the Tools section heading. */
export const TOOLS_PAGES: SettingsPage[] = [
  { id: 'dictate', label: 'Dictate', to: '/settings/dictate' },
  { id: 'meetings', label: 'Meetings', to: '/settings/meetings' },
  { id: 'screenshots', label: 'Screenshots', to: '/settings/screenshots' },
  { id: 'breaks', label: 'Breaks', to: '/settings/breaks' },
]

export type OrgPageId = 'workspace' | 'brand' | 'people' | 'ai' | 'data' | 'usage'

export const ORG_PAGES: (SettingsPage & { id: OrgPageId })[] = [
  { id: 'workspace', label: 'Workspace', to: '/settings/organization' },
  { id: 'brand', label: 'Brand', to: '/settings/organization/brand' },
  { id: 'people', label: 'People and access', to: '/settings/organization/people' },
  { id: 'ai', label: 'AI', to: '/settings/organization/ai' },
  { id: 'data', label: 'Data', to: '/settings/organization/data' },
  { id: 'usage', label: 'Usage', to: '/settings/organization/usage' },
]

/** The organization page a `/settings/organization/:page?` address names; null for an unknown one. */
export function orgPageOf(param: string | undefined): OrgPageId | null {
  if (!param) return 'workspace'
  return ORG_PAGES.find((p) => p.id === param)?.id ?? null
}

/**
 * Where a section lives now, for older addresses (`/settings#mac-app`,
 * `/settings/connections#calendars`, `/settings/mac#mac-screenshots`, etc.).
 */
const MOVED: Record<string, Record<string, string>> = {
  '/settings': {
    appearance: '/settings/appearance',
    'mac-app': '/settings/apps',
    calendars: '/settings/meetings',
    'ai-tools': '/settings/connections',
    breaks: '/settings/breaks',
  },
  '/settings/connections': {
    calendars: '/settings/meetings',
  },
  '/settings/mac': {
    'mac-dictation': '/settings/dictate',
    'mac-history': '/settings/dictate',
    'mac-account': '/settings/dictate',
    'mac-meetings': '/settings/meetings',
    'mac-screenshots': '/settings/screenshots',
  },
  '/settings/organization/data': {
    updates: '/settings/updates#updates-server',
  },
}

/** The page an old `/settings...#section` address should open instead, or null to stay. */
export function movedSection(pathname: string, hash: string): string | null {
  const normalized =
    pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname
  const table = MOVED[normalized]
  if (!table) return null
  const to = table[hash.replace(/^#/, '')]
  if (!to) return null
  return to.includes('#') ? to : `${to}${hash}`
}
