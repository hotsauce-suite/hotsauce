import type { RouteObject } from 'react-router'

/** `/settings` and its pages (docs/PLAN-settings-pages.md); the app's router and the tests share it. */
export const settingsRoute: RouteObject = {
  path: '/settings',
  lazy: async () => ({ Component: (await import('./SettingsLayout')).default }),
  children: [
    {
      index: true,
      lazy: async () => ({ Component: (await import('../SettingsRoute')).GeneralSettings }),
    },
    {
      path: 'appearance',
      lazy: async () => ({ Component: (await import('../SettingsRoute')).AppearancePage }),
    },
    {
      // The Mac app's own settings, only inside it (docs/PLAN-one-settings.md).
      path: 'mac',
      lazy: async () => ({ Component: (await import('./ThisMacPage')).default }),
    },
    {
      path: 'connections',
      lazy: async () => ({ Component: (await import('../SettingsRoute')).ConnectionsSettings }),
    },
    {
      path: 'apps',
      lazy: async () => ({ Component: (await import('../SettingsRoute')).AppsSettings }),
    },
    {
      // What each app is for, with its loop (docs/PLAN-tour-and-101.md H1-H5).
      path: '101',
      lazy: async () => ({ Component: (await import('./GuidePage')).default }),
    },
    {
      // Tool-specific settings under Tools.
      path: 'dictate',
      lazy: async () => ({ Component: (await import('./DictateSettingsPage')).default }),
    },
    {
      path: 'meetings',
      lazy: async () => ({ Component: (await import('./MeetingsSettingsPage')).default }),
    },
    {
      path: 'screenshots',
      lazy: async () => ({ Component: (await import('./ScreenshotsSettingsPage')).default }),
    },
    {
      path: 'breaks',
      lazy: async () => ({ Component: (await import('./BreaksSettingsPage')).default }),
    },
    {
      // Mac app + server updates, opened from the lower-left version/update block.
      path: 'updates',
      lazy: async () => ({ Component: (await import('./UpdatesPage')).default }),
    },
    {
      // Release notes, from What's new under the menu (docs/PLAN-mac-version-and-whats-new.md N5).
      path: 'whats-new',
      lazy: async () => ({ Component: (await import('./WhatsNewPage')).default }),
    },
    {
      path: 'organization/:page?',
      lazy: async () => ({ Component: (await import('../OrgSettingsRoute')).default }),
    },
  ],
}
