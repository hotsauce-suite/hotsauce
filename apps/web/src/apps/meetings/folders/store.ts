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
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

/** Loads (or reloads) both lists; a failure keeps what was there. */
export function reloadFolders(): Promise<void> {
  loading = Promise.all([meetingsApi.folders(), meetingsApi.suggestions()]).then(
    ([folders, suggestions]) => {
      state = { folders, suggestions, loaded: true }
      emit()
    },
    () => {
      state = { ...state, loaded: true }
      emit()
    },
  )
  return loading
}

/** For tests: forget everything. */
export function resetFolders(): void {
  state = EMPTY
  loading = null
  offSocket?.()
  offSocket = null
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
      if (event.paths.some((p) => p.startsWith('meetings/') || p.startsWith('.hearth/meetings/'))) {
        void reloadFolders()
      }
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
