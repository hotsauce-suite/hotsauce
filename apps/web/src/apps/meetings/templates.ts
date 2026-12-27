import { useEffect, useSyncExternalStore } from 'react'
import { meetingsApi } from '../../api/meetings'
import type { MeetingTemplate } from '../../api/types'
import { hotsauceSocket } from '../../api/ws'
import { copyEpoch } from '../../lib/deviceCopy'

// The template list, loaded once and shared by every screen that shows it (a meeting note's
// header, Start a meeting, Upload audio). It loads again when a template file changes (in either
// space), after a reconnect (events may have been missed), and for whoever signs in next.
const TEMPLATES_PREFIX = '.hearth/meetings/templates/'
const NO_TEMPLATES: MeetingTemplate[] = []
let templates: MeetingTemplate[] | null = null
let loading: Promise<void> | null = null
let loadedEpoch = -1
let latestLoad = 0
let watching = false
const templateListeners = new Set<() => void>()

function emitTemplates(): void {
  for (const l of templateListeners) l()
}

function reloadTemplates(): Promise<void> {
  // Only the newest load lands, and none asked for before a sign-out.
  const mine = ++latestLoad
  loadedEpoch = copyEpoch()
  loading = meetingsApi.templates().then(
    (list) => {
      if (mine !== latestLoad) return
      templates = list
      emitTemplates()
    },
    () => {
      // The select keeps showing the current template; enhancing still works. The next screen
      // that shows the list asks again.
      if (mine === latestLoad) loading = null
    },
  )
  return loading
}

/** A change the list may not have seen: reload now if a screen shows it, else on the next one. */
function templatesStale(): void {
  if (templateListeners.size > 0) void reloadTemplates()
  else {
    latestLoad++
    loading = null
  }
}

function watchTemplates(): void {
  if (watching) return
  watching = true
  hotsauceSocket.onChanged((event) => {
    if (event.paths.some((p) => p.startsWith(TEMPLATES_PREFIX))) templatesStale()
  })
  hotsauceSocket.onReconnect(templatesStale)
}

/** Forgets the list (at sign-out, and for tests). */
export function resetTemplates(): void {
  latestLoad++
  templates = null
  loading = null
  emitTemplates()
}

/** Built-in templates plus the team's and the member's own (`GET /api/meetings/templates`). */
export function useTemplates(): MeetingTemplate[] {
  const list = useSyncExternalStore(
    (l) => {
      templateListeners.add(l)
      return () => templateListeners.delete(l)
    },
    // A list loaded before someone else signed in is never shown to them.
    () => (loadedEpoch === copyEpoch() ? templates : null),
  )
  useEffect(() => {
    watchTemplates()
    if (!loading || loadedEpoch !== copyEpoch()) void reloadTemplates()
  }, [])
  return list ?? NO_TEMPLATES
}
