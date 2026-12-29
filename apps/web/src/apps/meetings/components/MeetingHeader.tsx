import { folderOf, parseFrontmatter } from '@hotsauce/format'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { HotsauceApiError } from '../../../api/client'
import { type AudioTrack, meetingsApi } from '../../../api/meetings'
import type { AttachMeetingResult } from '../../../api/types'
import { Icon } from '../../../components/Icon'
import { NEEDS_CONNECTION } from '../../../components/Offline'
import type { DocumentHandle } from '../../../hooks/useDocument'
import { useOnline } from '../../../lib/connection'
import { meetingUrl } from '../../../lib/paths'
import { useSession } from '../../../state/session'
import { emailOf, PersonLinks } from '../../people/PersonLinks'
import { FolderSuggestionChip, MoveToFolderButton } from '../folders/Folders'
import { suggestionFor, useMeetingFolders } from '../folders/store'
import { attendeeName, dayLabel, timeLabel } from '../format'
import { AttachToMeetingButton } from './AttachToMeeting'
import { TemplateSelect, useTemplates } from './common'
import { VoiceNoteActions } from './VoiceNoteActions'

export interface MeetingMeta {
  id: string | null
  title: string | null
  isMeeting: boolean
  date: Date | null
  durationMin: number | null
  attendees: string[]
  template: string | null
  calendarEventId: string | null
  hasTranscript: boolean
  keptTakes?: string[]
  /** The note has been through Enhance at least once. */
  enhanced: boolean
}

export function meetingMeta(text: string): MeetingMeta {
  const { data } = parseFrontmatter(text)
  const date = typeof data.date === 'string' ? new Date(data.date) : null
  const keptTakes = Array.isArray(data.kept_takes)
    ? data.kept_takes.filter(
        (id): id is string => typeof id === 'string' && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id),
      )
    : []
  const ranges = Array.isArray(data.ai_ranges) ? data.ai_ranges : []
  const models = typeof data.models === 'object' && data.models !== null ? data.models : {}
  return {
    ...(keptTakes.length ? { keptTakes: [...new Set(keptTakes)] } : {}),
    id: typeof data.id === 'string' ? data.id : null,
    title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null,
    isMeeting: data.type === 'meeting',
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    durationMin: typeof data.duration_min === 'number' ? data.duration_min : null,
    attendees: Array.isArray(data.attendees) ? data.attendees.map(String) : [],
    template: typeof data.template === 'string' ? data.template : null,
    calendarEventId:
      typeof data.calendar_event_id === 'string' && data.calendar_event_id
        ? data.calendar_event_id
        : null,
    hasTranscript: typeof data.transcript === 'string' && data.transcript.length > 0,
    enhanced: ranges.length > 0 || 'enhance' in models,
  }
}

type Phase =
  | { name: 'idle' }
  | { name: 'enhancing' }
  /** The server refused: the note changed since it was enhanced. */
  | { name: 'confirm' }
  | { name: 'error'; message: string }

/**
 * Date, attendees, template, and Enhance (PRD §6.4): commit what's on screen, ask the server
 * to enhance, then adopt the enhanced note in place. Re-enhancing over edits asks first.
 */
export function MeetingHeader({
  doc,
  space,
  path,
  autoEnhance,
  onAutoEnhance,
  onEnhancing,
  enhanceSignal = 0,
}: {
  doc: DocumentHandle
  space: string
  path: string
  /** Just stopped: enhance once, without a click (PRD §6.4). */
  autoEnhance: boolean
  onAutoEnhance: () => void
  /** An enhance started or ended; the page holds the editor read-only meanwhile. */
  onEnhancing: (running: boolean) => void
  /** Incremented when another panel (e.g. speaker rename nudge) requests Re-enhance. */
  enhanceSignal?: number
}) {
  const { state } = doc
  const online = useOnline()
  const { notify } = useSession()
  const templates = useTemplates()
  // biome-ignore lint/correctness/useExhaustiveDependencies: frontmatter can only change on these.
  const meta = useMemo(
    () => meetingMeta(doc.getText()),
    [doc.getText, state.loadKey, state.revision, state.lastCommittedAt],
  )
  const [picked, setPicked] = useState<string | null>(null)
  const template = picked ?? meta.template ?? 'general'
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const [justSaved] = useState(autoEnhance)
  const [continuing, setContinuing] = useState(false)
  const navigate = useNavigate()
  const { suggestions } = useMeetingFolders()
  const suggestion = suggestionFor(suggestions, space, path)
  const folder = folderOf(path)
  /** Saves what's on screen before the note moves, then follows it to its new address. */
  const saveFirst = async () => {
    const saved = await doc.commit()
    return saved !== 'conflict' && saved !== 'error'
  }
  const follow = (to: string) => navigate(meetingUrl(space, to), { replace: true })

  const continueRecording = async () => {
    if (enhancing || continuing || !online) return
    setContinuing(true)
    try {
      const ok = await saveFirst()
      if (!ok) {
        setPhase({
          name: 'error',
          message: 'Your latest edits aren’t saved yet. Save or resolve them before continuing.',
        })
        return
      }
      const query = new URLSearchParams({
        resumeSpace: space,
        resumePath: path,
        ...(meta.title ? { title: meta.title } : {}),
      })
      navigate(`/meetings/start?${query.toString()}`)
    } finally {
      setContinuing(false)
    }
  }

  const enhance = async (force: boolean, templateOverride?: string) => {
    setPhase({ name: 'enhancing' })
    // Read-only until the enhanced note is on screen: no keystroke can race the rewrite, and
    // the refetch below always finds the note clean, whatever was unsaved before.
    onEnhancing(true)
    try {
      // The server enhances what's in Git, so what's on screen goes there first.
      const saved = await doc.commit()
      if (saved === 'conflict' || saved === 'error') {
        setPhase({
          name: 'error',
          message: 'Your latest edits aren’t saved yet, so Enhance waited.',
        })
        return
      }
      await meetingsApi.enhance({
        space,
        path,
        template: templateOverride ?? template,
        ...(force ? { force: true } : {}),
      })
      await doc.refetch()
      setPhase({ name: 'idle' })
    } catch (err) {
      if (err instanceof HotsauceApiError && err.status === 409) setPhase({ name: 'confirm' })
      else {
        setPhase({
          name: 'error',
          message: err instanceof Error ? err.message : 'Enhance didn’t finish. Try again.',
        })
      }
    } finally {
      onEnhancing(false)
    }
  }

  const handleAttached = async (result: AttachMeetingResult) => {
    await doc.refetch()
    setPicked(null)
    notify(
      `${meta.calendarEventId ? 'Moved' : 'Attached'} to “${result.title}”. It now counts as that meeting’s notes.`,
    )
    if (meta.hasTranscript) {
      await enhance(false, result.template)
    }
  }

  const autoRan = useRef(false)
  const lastSignal = useRef(enhanceSignal)
  const ready = state.status === 'ready'
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the note is ready.
  useEffect(() => {
    if (!autoEnhance || !ready || autoRan.current) return
    autoRan.current = true
    onAutoEnhance()
    void enhance(false)
  }, [autoEnhance, ready])

  // biome-ignore lint/correctness/useExhaustiveDependencies: triggered explicitly by signal increment.
  useEffect(() => {
    if (enhanceSignal === lastSignal.current) return
    lastSignal.current = enhanceSignal
    if (!ready || !online || phase.name === 'enhancing') return
    void enhance(false)
  }, [enhanceSignal])

  if (!ready || !meta.isMeeting) return null
  const enhancing = phase.name === 'enhancing'
  const people = meta.attendees.map((a) => ({ email: emailOf(a), name: attendeeName(a) }))

  return (
    <div className="shrink-0 border-b border-ash/70 bg-paper-raised/35 py-2">
      {/* Same measure and padding as the editor's text, so the two line up. */}
      <div className="mx-auto w-full max-w-[var(--measure)] px-4 md:px-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="w-full min-w-0 text-sm text-ink-soft sm:w-auto sm:flex-1">
            {meta.date ? (
              <span className="font-medium text-ink">
                {dayLabel(meta.date)} · {timeLabel(meta.date)}
              </span>
            ) : null}
            {meta.durationMin !== null ? ` · ${meta.durationMin} min` : null}
            {people.length > 0 ? (
              <span className="block truncate" title={meta.attendees.join(', ')}>
                <PersonLinks people={people} testId="meeting-attendee" />
              </span>
            ) : null}
            {meta.id ? <KeptAudio space={space} id={meta.id} justSaved={justSaved} /> : null}
            {meta.keptTakes?.map((id, index) => (
              <KeptAudio key={id} space={space} id={id} take={index + 1} justSaved={justSaved} />
            ))}
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <TemplateSelect
              templates={templates}
              value={template}
              onChange={setPicked}
              testId="enhance-template"
              disabled={enhancing}
              className="min-w-0 flex-1 sm:flex-none"
            />
            <button
              type="button"
              data-testid="enhance"
              disabled={enhancing || !online}
              {...(online ? {} : { title: NEEDS_CONNECTION })}
              onClick={() => void enhance(false)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-ember px-3 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-60"
            >
              <Icon name="sparkle" />
              {enhancing ? 'Enhancing…' : meta.enhanced ? 'Re-enhance' : 'Enhance'}
            </button>
          </div>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2" data-testid="meeting-folder-row">
          <button
            type="button"
            data-testid="continue-recording"
            disabled={enhancing || continuing || !online}
            {...(online ? {} : { title: NEEDS_CONNECTION })}
            onClick={() => void continueRecording()}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-ash-strong px-2 text-xs text-ink-soft hover:border-ember hover:text-ink disabled:opacity-50"
          >
            <Icon name="mic" className="size-3.5" />
            Continue recording
          </button>
          <MoveToFolderButton
            space={space}
            path={path}
            current={folder}
            register
            beforeMove={saveFirst}
            onMoved={follow}
          />
          {meta.calendarEventId || meta.template !== 'voice-note' ? (
            <AttachToMeetingButton
              space={space}
              path={path}
              noteDate={meta.date}
              currentEventId={meta.calendarEventId}
              disabled={enhancing}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ash-strong px-2 text-xs text-ink-soft hover:border-ember hover:text-ink disabled:opacity-50"
              beforeAttach={saveFirst}
              onAttached={handleAttached}
            />
          ) : null}
          {suggestion && folder === null ? (
            <FolderSuggestionChip suggestion={suggestion} beforeMove={saveFirst} onFiled={follow} />
          ) : null}
        </div>
        {meta.template === 'voice-note' && !enhancing ? (
          <VoiceNoteActions
            doc={doc}
            space={space}
            path={path}
            attach={
              !meta.calendarEventId ? (
                <AttachToMeetingButton
                  space={space}
                  path={path}
                  noteDate={meta.date}
                  disabled={enhancing}
                  beforeAttach={saveFirst}
                  onAttached={handleAttached}
                />
              ) : null
            }
          />
        ) : null}
        {phase.name === 'enhancing' ? (
          <p role="status" className="mt-1.5 text-xs text-ink-faint">
            Writing up your notes with the transcript. Your own lines stay as you typed them.
          </p>
        ) : null}
        {phase.name === 'confirm' ? (
          <div
            role="alert"
            className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-ember/30 bg-ember-wash px-3 py-2 text-sm"
          >
            <span className="flex-1 text-ink">
              You edited this note after it was enhanced. Enhancing again replaces those edits.
            </span>
            <button
              type="button"
              onClick={() => void enhance(true)}
              className="font-medium text-ember-strong underline"
            >
              Re-enhance anyway
            </button>
            <button
              type="button"
              onClick={() => setPhase({ name: 'idle' })}
              className="text-ink-soft underline"
            >
              Keep my edits
            </button>
          </div>
        ) : null}
        {phase.name === 'error' ? (
          <p role="alert" className="mt-1.5 text-sm text-ember-strong">
            {phase.message}
          </p>
        ) : null}
      </div>
    </div>
  )
}

const TRACK_LABEL: Record<AudioTrack, string> = { me: 'your mic', them: 'the call' }

/** Downloads for the meeting's kept audio (PRD §6.9), when it was kept. */
function KeptAudio({
  space,
  id,
  take,
  justSaved,
}: {
  space: string
  id: string
  take?: number
  justSaved: boolean
}) {
  const [tracks, setTracks] = useState<AudioTrack[]>([])
  const [removedAfter, setRemovedAfter] = useState<number | null>(null)
  const [removesOn, setRemovesOn] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let timeout: ReturnType<typeof setTimeout> | undefined
    setTracks([])
    setRemovedAfter(null)
    setRemovesOn(null)
    // Stop can return before background storage publishes the audio pointer.
    const check = async (attempt: number) => {
      const found = await meetingsApi
        .keptAudioState(space, id)
        .catch(() => ({ tracks: [], removed: null, removesOn: null }))
      if (!live) return
      if (found.removed) setRemovedAfter(found.removed.afterDays)
      else if (found.tracks.length) {
        setTracks(found.tracks)
        setRemovesOn(found.removesOn)
      } else if (justSaved && attempt < 5) {
        timeout = setTimeout(() => void check(attempt + 1), 1000 * 2 ** attempt)
      }
    }
    void check(0)
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [space, id, justSaved])

  const download = async (track: AudioTrack) => {
    setError(null)
    try {
      const blob = await meetingsApi.audio(space, id, track)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${id}-${track}.wav`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The audio didn’t download.')
    }
  }

  if (removedAfter !== null) {
    return (
      <span data-testid="kept-audio-removed" className="block text-xs text-ink-faint">
        {take ? `Continued recording ${take}: ` : ''}Audio was removed after {removedAfter} days.
        The transcript and notes are kept.
      </span>
    )
  }
  if (tracks.length === 0) return null
  return (
    <span data-testid="kept-audio" className="block text-xs">
      {take ? `Continued recording ${take}: ` : 'Audio kept: '}
      {tracks.map((track, i) => (
        <span key={track}>
          {i > 0 ? ' · ' : null}
          <button type="button" className="underline" onClick={() => void download(track)}>
            {TRACK_LABEL[track]}
          </button>
        </span>
      ))}
      {removesOn ? (
        <span data-testid="kept-audio-removes-on" className="ml-2 text-ink-faint">
          Audio will be removed on {removalDate(removesOn)}. Download what you want to keep.
        </span>
      ) : null}
      {error ? <span className="ml-2 text-ember-strong">{error}</span> : null}
    </span>
  )
}

/** "Jan 11, 2027", in the member's own locale. */
function removalDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}
