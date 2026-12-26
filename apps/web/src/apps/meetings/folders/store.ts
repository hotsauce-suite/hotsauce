import { useEffect, useSyncExternalStore } from 'react'
import { meetingsApi } from '../../../api/meetings'
import type { FolderSuggestion, MeetingFolder } from '../../../api/types'
import { hotsauceSocket } from '../../../api/ws'

// Meeting folders and "Add to" suggestions (docs/PLAN-meeting-folders.md), loaded once and
// shared by the sidebar, the meeting list, the note's header and the Mac app's menu; loaded again
// when a commit touches meetings/ or the space's kept ✕ answers.

export interface FolderState {
  folders: MeetingFolder[]
  suggestions: FolderSuggestion[]
  loaded: boolean
}

const EMPTY: FolderState = { folders: [], suggestions: [], loaded: false }
let state: FolderState = EMPTY
let loading: Promise<void> | null = null
let offSocket: (() => void) | null = null
let latest = 0
let pending: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

/** Loads (or reloads) both lists; a failure keeps what was there. */
export function reloadFolders(): Promise<void> {
  // Only the newest load lands: an older answer arriving late doesn't undo a newer one.
  const mine = ++latest
  loading = Promise.all([meetingsApi.folders(), meetingsApi.suggestions()]).then(
    ([folders, suggestions]) => {
      if (mine !== latest) return
      state = { folders, suggestions, loaded: true }
      emit()
    },
    () => {
      if (mine !== latest) return
      state = { ...state, loaded: true }
      emit()
    },
  )
  return loading
}

/** Forgets everything (at sign-out, and for tests). */
export function resetFolders(): void {
  // A load still on its way belongs to whoever asked: drop it.
  latest++
  state = EMPTY
  loading = null
  offSocket?.()
  offSocket = null
  if (pending) clearTimeout(pending)
  pending = null
  emit()
}

/** A change that can move a meeting or a folder, or a kept ✕; not a transcript or raw notes. */
function matters(path: string): boolean {
  if (path.startsWith('.hearth/meetings/')) return true
  return path.startsWith('meetings/') && !/\.(transcript|raw)\.md$/.test(path)
}

export function useMeetingFolders(): FolderState {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
  useEffect(() => {
    if (!loading) void reloadFolders()
    offSocket ??= hotsauceSocket.onChanged((event) => {
      // Autosaves come in bursts: one reload once they settle.
      if (!event.paths.some(matters)) return
      if (pending) clearTimeout(pending)
      pending = setTimeout(() => {
        pending = null
        void reloadFolders()
      }, 400)
    })
  }, [])
  return current
}

/** The suggestion for this meeting, if there is one. */
export function suggestionFor(
  list: FolderSuggestion[],
  space: string,
  path: string,
): FolderSuggestion | null {
  return list.find((s) => s.space === space && s.path === path) ?? null
}

/** The folder page's address. */
export function folderUrl(space: string, name: string): string {
  return `/meetings/folder/${encodeURIComponent(space)}/${encodeURIComponent(name)}`
}

/** Hides a suggestion at once, then keeps the ✕ on the server. */
export async function dismiss(s: FolderSuggestion): Promise<void> {
  state = {
    ...state,
    suggestions: state.suggestions.filter((x) => !(x.space === s.space && x.path === s.path)),
  }
  emit()
  try {
    await meetingsApi.dismissSuggestion(s)
  } finally {
    void reloadFolders()
  }
}
