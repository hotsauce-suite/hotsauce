// The app-wide shortcuts AppShell owns: `g` then a letter, and the defaults for `c` and `/`
// that a page replaces with its own (Tasks' quick add, Docs' New doc).

import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import { type AppId, visibleApps } from '../apps/registry'
import { appHref } from '../components/AppRail'
import { GO_KEYS, type GoTarget } from './catalog'
import { allCommands } from './commands'
import { bindShortcut, useShortcut } from './shortcuts'

/** The create button `c` presses on list pages whose creation lives in the page header. */
const CREATE_BUTTONS: Partial<Record<AppId, string>> = {
  forms: '[data-testid="new-form"]',
  tables: '[data-testid="new-table"]',
}

/** Where `c` goes in an app whose page doesn't bind it: the app's own "new" page. */
const CREATE_ROUTES: Partial<Record<AppId, string>> = {
  meetings: '/meetings/start',
  clips: '/clips/new',
  dictate: '/dictate/voice',
}

/**
 * The Command-K command `c` runs in an app whose page binding isn't mounted: Docs binds `c` in
 * its file tree, which is gone while the sidebar is hidden or the phone drawer is shut.
 */
const CREATE_COMMANDS: Partial<Record<AppId, string>> = {
  docs: 'new-doc',
}

export function useAppShortcuts({ app, openSearch }: { app: AppId; openSearch: () => void }): void {
  const navigate = useNavigate()

  useEffect(() => {
    const offs = (Object.keys(GO_KEYS) as GoTarget[]).map((target) =>
      bindShortcut(
        `go.${target}`,
        () => {
          if (target === 'settings') {
            navigate('/settings')
            return true
          }
          const manifest = visibleApps().find((a) => a.id === target)
          if (!manifest) return false
          navigate(appHref(manifest))
          return true
        },
        { fallback: true },
      ),
    )
    return () => {
      for (const off of offs) off()
    }
  }, [navigate])

  useShortcut(
    'global.create',
    () => {
      const selector = CREATE_BUTTONS[app]
      const button = selector ? document.querySelector<HTMLButtonElement>(selector) : null
      if (button && !button.disabled) {
        button.click()
        return true
      }
      const command = allCommands().find((c) => c.id === CREATE_COMMANDS[app])
      if (command) {
        command.run('')
        return true
      }
      const to = CREATE_ROUTES[app]
      if (!to) return false
      navigate(to)
      return true
    },
    true,
    { fallback: true },
  )

  useShortcut(
    'global.search',
    () => {
      openSearch()
      return true
    },
    true,
    { fallback: true },
  )
}
