import { useCallback, useEffect, useState } from 'react'
import { HotsauceApiError } from '../../api/client'
import { meetingsApi } from '../../api/meetings'
import type { MeetingFilters, MeetingSummary } from '../../api/types'
import { hotsauceSocket } from '../../api/ws'

export interface MeetingList {
  status: 'loading' | 'ready' | 'error'
  meetings: MeetingSummary[]
  error: string | null
  /** Asks again, for "Try again". */
  reload: () => void
}

/** `GET /api/meetings`, refetched when a commit touches `meetings/` (a stop, an enhance, a push). */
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
    meetingsApi.list(JSON.parse(key) as MeetingFilters).then(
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
      if (event.paths.some((p) => p.startsWith('meetings/'))) setVersion((v) => v + 1)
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
