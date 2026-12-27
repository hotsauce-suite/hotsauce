import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type LiveAssistCardKind,
  type LiveAssistSource,
  type LiveAssistStreamBody,
  type LiveAssistTurn,
  meetingsApi,
} from '../../../api/meetings'
import type { Track, TranscriptSegment } from '../../../api/types'
import { speakerLabel } from './transcriptGroups'

export interface LiveAssistCard {
  id: string
  kind: LiveAssistCardKind
  topic: string
  quote?: string
  text: string
  status: 'streaming' | 'done' | 'error'
  toolLabel?: string
  sources: LiveAssistSource[]
  createdAt: number
  addedToNotes?: boolean
}

const DETECT_INTERVAL_MS = 12_000
const MAX_CARDS = 24
const RECENT_TURNS_LIMIT = 24

export function toRecentTurns(
  segments: readonly TranscriptSegment[],
  myName: string | null,
): LiveAssistTurn[] {
  // The same names the transcript shows, so Live assist never mentions one the member can't see.
  return segments
    .filter((s) => s.final && s.text.trim().length > 0)
    .slice(-RECENT_TURNS_LIMIT)
    .map((s) => ({
      track: s.track,
      speaker: speakerLabel(s, myName),
      text: s.text.trim(),
    }))
}

export function useLiveAssist({
  sessionId,
  segments,
  since,
  myName,
  recording,
  singleMic,
  enabled,
  visible,
}: {
  sessionId: string
  segments: readonly TranscriptSegment[]
  since: Record<Track, number> | undefined
  myName: string | null
  recording: boolean
  singleMic: boolean
  enabled: boolean
  visible: boolean
}) {
  const [cards, setCards] = useState<LiveAssistCard[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unreadCount, setUnreadCount] = useState(0)

  // One consent boundary for detection, manual questions and follow-up requests.
  const segmentsRef = useRef<readonly TranscriptSegment[]>([])
  segmentsRef.current = enabled && since ? segments.filter((s) => s.at >= since[s.track]) : []
  const cardsRef = useRef(cards)
  cardsRef.current = cards
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const busyRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const streamingCardIdRef = useRef<string | null>(null)
  const detectAbortRef = useRef<AbortController | null>(null)
  const lastCheckedFinalsRef = useRef(0)
  const seqRef = useRef(0)

  const settleAbortedCard = useCallback((cardId: string | null) => {
    if (!cardId) return
    setCards((prev) =>
      prev.flatMap((c) => {
        if (c.id !== cardId || c.status !== 'streaming') return [c]
        if (!c.text.trim()) return []
        const { toolLabel: _doneTool, ...rest } = c
        return [{ ...rest, status: 'done' }]
      }),
    )
  }, [])

  useEffect(() => {
    if (visible) setUnreadCount(0)
  }, [visible])

  // Abort any in-flight stream or detect request when turned off or unmounted.
  useEffect(() => {
    if (enabled) return
    lastCheckedFinalsRef.current = 0
    detectAbortRef.current?.abort()
    detectAbortRef.current = null
    abortRef.current?.abort()
    abortRef.current = null
    settleAbortedCard(streamingCardIdRef.current)
    streamingCardIdRef.current = null
    busyRef.current = false
    setBusy(false)
  }, [enabled, settleAbortedCard])

  useEffect(() => {
    return () => {
      detectAbortRef.current?.abort()
      abortRef.current?.abort()
    }
  }, [])

  const runStream = useCallback(
    async (
      body: LiveAssistStreamBody,
      initial: { kind: LiveAssistCardKind; topic: string; quote?: string },
    ) => {
      abortRef.current?.abort()
      settleAbortedCard(streamingCardIdRef.current)
      const abort = new AbortController()
      abortRef.current = abort
      busyRef.current = true
      setBusy(true)
      setError(null)

      const id = `assist-${Date.now()}-${++seqRef.current}`
      streamingCardIdRef.current = id
      const created: LiveAssistCard = {
        id,
        kind: initial.kind,
        topic: initial.topic,
        ...(initial.quote ? { quote: initial.quote } : {}),
        text: '',
        status: 'streaming',
        sources: [],
        createdAt: Date.now(),
      }
      // Newest card always sits at the top (docs/PLAN-live-assist.md Q12).
      setCards((prev) => [created, ...prev].slice(0, MAX_CARDS))
      if (!visibleRef.current) setUnreadCount((n) => n + 1)

      const patch = (update: (card: LiveAssistCard) => LiveAssistCard) => {
        setCards((prev) => prev.map((c) => (c.id === id ? update(c) : c)))
      }

      try {
        await meetingsApi.assistStream(
          sessionId,
          body,
          (event) => {
            if (event.type === 'meta') {
              patch((c) => ({
                ...c,
                kind: event.kind,
                topic: event.topic,
                ...(event.quote ? { quote: event.quote } : {}),
              }))
            } else if (event.type === 'tool') {
              patch((c) => ({ ...c, toolLabel: event.label }))
            } else if (event.type === 'text') {
              patch((c) => {
                const { toolLabel: _doneTool, ...rest } = c
                return { ...rest, text: c.text + event.delta }
              })
            } else if (event.type === 'sources') {
              patch((c) => ({ ...c, sources: event.sources }))
            } else if (event.type === 'done') {
              patch((c) => {
                const { toolLabel: _doneTool, ...rest } = c
                return { ...rest, status: 'done' }
              })
            } else if (event.type === 'error') {
              setError(event.message)
              patch((c) => {
                const { toolLabel: _doneTool, ...rest } = c
                return {
                  ...rest,
                  status: 'error',
                  text: c.text || event.message,
                }
              })
            }
          },
          abort.signal,
        )
        if (abort.signal.aborted) {
          settleAbortedCard(id)
          return
        }
        // Ensure card finishes cleanly if the stream closed right after text.
        patch((c) => (c.status === 'streaming' ? { ...c, status: 'done' } : c))
      } catch (err) {
        if (abort.signal.aborted) {
          settleAbortedCard(id)
          return
        }
        const msg = err instanceof Error ? err.message : 'Live assist could not answer right now.'
        setError(msg)
        patch((c) => ({
          ...c,
          status: 'error',
          text: c.text || msg,
        }))
      } finally {
        if (abortRef.current === abort) {
          abortRef.current = null
          streamingCardIdRef.current = null
          busyRef.current = false
          setBusy(false)
        }
      }
    },
    [sessionId, settleAbortedCard],
  )

  // Background selective detector: runs every 12s while Live assist is on and recording,
  // only firing when new final transcript segments arrived.
  useEffect(() => {
    if (!enabled || !recording) return
    let cancelled = false

    const tick = async () => {
      if (cancelled || busyRef.current) return
      const finals = segmentsRef.current.filter((s) => s.final && s.text.trim().length > 0)
      if (finals.length <= lastCheckedFinalsRef.current) return
      const recent = toRecentTurns(finals, myName)
      if (recent.length === 0) return
      lastCheckedFinalsRef.current = finals.length

      detectAbortRef.current?.abort()
      const detectAbort = new AbortController()
      detectAbortRef.current = detectAbort

      try {
        const coveredTopics = cardsRef.current.map((c) => c.topic).slice(0, 20)
        const result = await meetingsApi.assistDetect(
          sessionId,
          {
            recentTranscript: recent,
            coveredTopics,
            singleMic,
          },
          detectAbort.signal,
        )
        if (
          cancelled ||
          detectAbort.signal.aborted ||
          busyRef.current ||
          !result.trigger ||
          !result.kind
        ) {
          return
        }
        await runStream(
          {
            mode: 'auto',
            kind: result.kind,
            ...(result.topic ? { topic: result.topic } : {}),
            ...(result.prompt ? { prompt: result.prompt } : {}),
            ...(result.quote ? { quote: result.quote } : {}),
            singleMic,
            recentTranscript: recent,
          },
          {
            kind: result.kind,
            topic:
              result.topic ?? (result.kind === 'answer' ? 'Drafted answer' : 'Relevant context'),
            ...(result.quote ? { quote: result.quote } : {}),
          },
        )
      } catch (err) {
        if (cancelled || detectAbort.signal.aborted) return
        if (err instanceof Error && err.message) setError(err.message)
      } finally {
        if (detectAbortRef.current === detectAbort) detectAbortRef.current = null
      }
    }

    const timer = window.setInterval(() => {
      void tick()
    }, DETECT_INTERVAL_MS)
    return () => {
      cancelled = true
      detectAbortRef.current?.abort()
      detectAbortRef.current = null
      window.clearInterval(timer)
    }
  }, [enabled, recording, sessionId, myName, singleMic, runStream])

  const answerLastQuestion = useCallback(() => {
    const recent = toRecentTurns(segmentsRef.current, myName)
    void runStream(
      {
        mode: 'answer_last',
        singleMic,
        recentTranscript: recent,
      },
      { kind: 'answer', topic: 'Answering latest question…' },
    )
  }, [myName, singleMic, runStream])

  const askCustom = useCallback(
    (question: string) => {
      const q = question.trim()
      if (!q) return
      const recent = toRecentTurns(segmentsRef.current, myName)
      void runStream(
        {
          mode: 'custom',
          kind: 'answer',
          topic: q.slice(0, 70),
          prompt: q,
          singleMic,
          recentTranscript: recent,
        },
        { kind: 'answer', topic: q.slice(0, 70) },
      )
    },
    [myName, singleMic, runStream],
  )

  const digDeeper = useCallback(
    (card: LiveAssistCard) => {
      const recent = toRecentTurns(segmentsRef.current, myName)
      void runStream(
        {
          mode: 'dig_deeper',
          kind: card.kind,
          topic: card.topic,
          ...(card.quote ? { quote: card.quote } : {}),
          previousAnswer: card.text,
          singleMic,
          recentTranscript: recent,
        },
        {
          kind: card.kind,
          topic: `More on: ${card.topic}`,
          ...(card.quote ? { quote: card.quote } : {}),
        },
      )
    },
    [myName, singleMic, runStream],
  )

  const dismiss = useCallback((id: string) => {
    if (streamingCardIdRef.current === id) {
      abortRef.current?.abort()
      abortRef.current = null
      streamingCardIdRef.current = null
      busyRef.current = false
      setBusy(false)
    }
    setCards((prev) => prev.filter((c) => c.id !== id))
  }, [])

  const markAddedToNotes = useCallback((id: string) => {
    setCards((prev) => prev.map((c) => (c.id === id ? { ...c, addedToNotes: true } : c)))
  }, [])

  return {
    cards,
    busy,
    error,
    unreadCount,
    answerLastQuestion,
    askCustom,
    digDeeper,
    dismiss,
    markAddedToNotes,
  }
}
