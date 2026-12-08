import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import type { PageContext } from '../../api/assistant'
import { useCommands } from '../../keyboard/commands'
import { ariaKeys, formatSpec } from '../../keyboard/keys'
import { useShortcut } from '../../keyboard/shortcuts'
import { useOnline } from '../../lib/connection'
import { Icon } from '../Icon'
import { needsConnection } from '../Offline'
import { MacRecipes } from '../recipes/MacRecipes'
import { findRecipe, runRecipe } from '../recipes/store'
import { closeAssistant, openAssistant, toggleAssistant, useAssistantState } from './state'

const AssistantPanel = lazy(() => import('./AssistantPanel'))

/**
 * The assistant on every page (docs/PLAN-assistant.md): ⌘J / Ctrl+J opens and closes the panel,
 * and a round button in the corner opens it. The panel's code loads on first open.
 */
export function AssistantHost({ page, compact }: { page: PageContext | null; compact: boolean }) {
  const { open } = useAssistantState()
  const online = useOnline()
  const [loaded, setLoaded] = useState(false)
  // On a whiteboard the board's help button sits in the bottom-right corner: sit above it.
  const { pathname } = useLocation()
  const onBoard = /^\/boards\/[^/]+\/[^/]+/.test(pathname)
  // Meetings home has its own ask bar at its foot, which asks Ask: no corner button there. On a
  // phone, a meeting note's ask bar and recipe chips fill the foot: sit above them.
  const onMeetingsHome = pathname === '/meetings' || pathname === '/meetings/'
  const onMeetingNote =
    pathname.startsWith('/meetings/') && (page?.path.startsWith('meetings/') ?? false)
  if (open && !loaded) setLoaded(true)

  // The phone's Ask shortcut (lib/phoneShortcuts.ts) opens any page with ?ask=1: open the panel
  // and tidy the address, so Back or a reload doesn't open it again.
  const [search, setSearch] = useSearchParams()
  useEffect(() => {
    if (search.get('ask') !== '1') return
    openAssistant()
    const rest = new URLSearchParams(search)
    rest.delete('ask')
    setSearch(rest, { replace: true })
  }, [search, setSearch])

  // ?recipe=<id> (the Mac app's Recipes menus, docs/PLAN-recipes.md R12): run it in Ask, then
  // tidy the address. An unknown id just opens Ask.
  useEffect(() => {
    const id = search.get('recipe')
    if (!id) return
    const rest = new URLSearchParams(search)
    rest.delete('recipe')
    setSearch(rest, { replace: true })
    void findRecipe(id).then((recipe) => (recipe ? runRecipe(recipe) : openAssistant()))
  }, [search, setSearch])

  // ⌘J / Ctrl+J, through the app's one key listener (keyboard/catalog.ts).
  useShortcut('global.assistant', () => {
    toggleAssistant()
    return true
  })
  // In Command-K, under Ask: what was typed becomes the question.
  useCommands([
    {
      id: 'ask-assistant',
      title: 'Ask the assistant',
      group: 'ask',
      icon: 'sparkle',
      keywords: ['ai', 'chat', 'question', 'claude', 'help'],
      shortcut: 'global.assistant',
      anyQuery: true,
      run: (query) => openAssistant(query),
    },
  ])

  return (
    <>
      <MacRecipes />
      {open || onMeetingsHome ? null : (
        <button
          type="button"
          data-testid="assistant-open"
          aria-label="Ask the assistant"
          aria-keyshortcuts={ariaKeys('mod+j')}
          {...needsConnection(online, `Ask the assistant (${formatSpec('mod+j').join('')})`)}
          onClick={() => openAssistant()}
          className={`fixed right-4 z-30 flex size-11 disabled:opacity-50 items-center justify-center rounded-full border border-ash bg-paper-raised text-ink shadow-float hover:bg-paper-sunk ${compact ? (onBoard ? 'bottom-[calc(9rem+env(safe-area-inset-bottom))]' : onMeetingNote ? 'bottom-[calc(14rem+env(safe-area-inset-bottom))]' : 'bottom-[calc(4.75rem+env(safe-area-inset-bottom))]') : onBoard ? 'bottom-20' : 'bottom-4'}`}
        >
          <Icon name="sparkle" className="size-5" />
        </button>
      )}
      {loaded ? (
        <Suspense fallback={null}>
          <AssistantPanel open={open} page={page} onClose={closeAssistant} />
        </Suspense>
      ) : null}
    </>
  )
}
