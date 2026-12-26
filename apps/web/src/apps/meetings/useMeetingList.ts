import { useCallback, useEffect, useState } from 'react'
import { HotsauceApiError } from '../../api/client'
import { meetingsApi } from '../../api/meetings'
import type { MeetingFilters, MeetingSummary } from '../../api/types'
import { type ChangedEvent, hotsauceSocket } from '../../api/ws'
import { shareInFlight } from '../../lib/shareInFlight'

export interface MeetingList {
  status: 'loading' | 'ready' | 'error'
  meetings: MeetingSummary[]
  error: string | null
  /** Asks again, for "Try again". */
  reload: () => void
}

let changesHeard = 0
let lastChange: ChangedEvent | null = null

/** Counts each `meetings/` change once, however many readers hear it, so a refetch after a change
 * never joins a request sent before it (whose answer may not have the change). */
function heardChange(event: ChangedEvent): void {
  if (event === lastChange) return
  lastChange = event
  changesHeard += 1
}

/**
 * `GET /api/meetings`, refetched when a commit touches `meetings/` (a stop, an enhance, a push).
 * Readers with the same filters at the same moment (Meetings home, its filters and the sidebar)
 * share one request while it is in flight; each keeps its own state.
 */
export function useMeetingList(filters: MeetingFilters): MeetingList {
  const [list, setList] = useState<Omit<MeetingList, 'reload'> & { loadedKey: string | null }>({
    status: 'loading',
    meetings: [],
    error: null,
    loadedKey: null,
  })
  const [version, setVersion] = useState(0)
  const key = JSON.stringify(filters)

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the refetch trigger.
  useEffect(() => {
    let cancelled = false
    shareInFlight(`meetings ${changesHeard} ${key}`, () =>
      meetingsApi.list(JSON.parse(key) as MeetingFilters),
    ).then(
      (meetings) => {
        if (!cancelled) setList({ status: 'ready', meetings, error: null, loadedKey: key })
      },
      (err: unknown) => {
        if (cancelled) return
        const error = err instanceof HotsauceApiError ? err.message : 'Meetings didn’t load.'
        setList((current) => ({
          meetings: current.loadedKey === key ? current.meetings : [],
          status: 'error',
          error,
          loadedKey: key,
        }))
      },
    )
    return () => {
      cancelled = true
    }
  }, [key, version])

  useEffect(() => {
    const off = hotsauceSocket.onChanged((event) => {
      if (!event.paths.some((p) => p.startsWith('meetings/'))) return
      heardChange(event)
      setVersion((v) => v + 1)
    })
    return () => {
      off()
    }
  }, [])

  const reload = useCallback(() => setVersion((v) => v + 1), [])
  // While a new filter key is in flight, report loading synchronously so consumers never anchor
  // or render against the previous filter's stale list; background refetches keep cached items.
  if (list.loadedKey !== key) {
    return { status: 'loading', meetings: [], error: null, reload }
  }
  return { status: list.status, meetings: list.meetings, error: list.error, reload }
}
