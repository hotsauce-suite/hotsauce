import { useEffect, useRef, useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { HotsauceApiError } from '../api/client'
import type { Health } from '../api/types'
import { type WriteOutPlace, writeOutApi } from '../api/writeOut'
import { Icon } from './Icon'

export interface WriteItOutProps {
  /** What is in the box now: the points to write out. */
  text: string
  /** Puts new text in the box (the reply, or the points again on Undo). */
  onText: (text: string) => void
  place: WriteOutPlace
  /** What the reply answers (the question, the conversation so far), read at the click. */
  context?: () => string
  disabled?: boolean
}

/**
 * Write it out in my voice (docs/PLAN-write-it-out.md R7): turns the points in a box into a full
 * reply written the way the member writes, in the same box, with Undo. It never sends anything.
 */
export function WriteItOut({ text, onText, place, context, disabled }: WriteItOutProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [undo, setUndo] = useState<{ points: string; written: string } | null>(null)
  const health = useRouteLoaderData('root') as Health | undefined
  // What the box holds now, for a reply that arrives after the member typed on.
  const latest = useRef(text)
  latest.current = text
  // A box that closed (the member switched views) keeps no pending reply: it would land unseen.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // Once the member changes the written reply, Undo would throw their edits away: drop it.
  useEffect(() => {
    if (undo && text !== undo.written) setUndo(null)
  }, [text, undo])

  if (undo) {
    return (
      <button
        type="button"
        data-testid="write-out-undo"
        onClick={() => {
          onText(undo.points)
          setUndo(null)
        }}
        className={quiet}
      >
        <Icon name="rotateLeft" className="size-3.5" />
        Undo
      </button>
    )
  }

  // A server with AI switched off can't write anything: no button (R7).
  if (health?.features?.ai === false) return null
  const points = text.trim()
  if (!points && !error) return null

  const write = async () => {
    if (points.length > 2_000) {
      setError('Points are limited to 2,000 characters.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const asked = text
      const { text: written } = await writeOutApi.write(points, place, context?.())
      if (!mounted.current) return
      // Typed on (or sent) while it was writing: never replace what is in the box now.
      if (latest.current !== asked) {
        // An empty box means it was sent meanwhile: nothing to say.
        if (latest.current.trim()) {
          setError('You changed the text while it was writing. Press Write it out again.')
        }
        return
      }
      setUndo({ points: asked, written })
      onText(written)
    } catch (err) {
      if (!mounted.current) return
      setError(
        err instanceof HotsauceApiError && err.code === 'not_configured'
          ? 'Writing it out needs AI, which is off on this server.'
          : err instanceof Error && err.message
            ? err.message
            : 'Couldn’t write it out. Try again.',
      )
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {points ? (
        <button
          type="button"
          data-testid="write-out"
          disabled={disabled || busy}
          title="Turn your points into a full reply in your own voice. Nothing is sent."
          onClick={() => void write()}
          className={quiet}
        >
          <Icon name="sparkle" className="size-3.5" />
          {busy ? 'Writing…' : 'Write it out'}
        </button>
      ) : null}
      {error ? (
        <span role="alert" data-testid="write-out-error" className="text-xs text-ember-strong">
          {error}
        </span>
      ) : null}
    </span>
  )
}

const quiet =
  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm whitespace-nowrap text-ink-soft hover:bg-paper-sunk hover:text-ink disabled:cursor-not-allowed disabled:opacity-50'
