import type { Text } from '@codemirror/state'
import { placeholder } from '@codemirror/view'
import { extractWikiLinks } from '@hotsauce/format'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { calendarApi } from '../../api/calendar'
import { HotsauceApiError } from '../../api/client'
import { meetingsApi } from '../../api/meetings'
import type { CalendarEvent, MeetingSession, TranscriptSegment } from '../../api/types'
import { product } from '../../brand/product'
import { useShell } from '../../components/AppShell'
import { useConfirm } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { type EditorBridge, MarkdownEditor } from '../../components/MarkdownEditor'
import { IconButton } from '../../components/TopBar'
import { useWikiLinks } from '../../hooks/useWikiLinks'
import { shortcut } from '../../keyboard/catalog'
import { formatSpec } from '../../keyboard/keys'
import { useShortcut } from '../../keyboard/shortcuts'
import { amongEmails, myEmails } from '../../lib/myEmails'
import { isExternalHref, meetingUrl, openExternal } from '../../lib/paths'
import { useSession } from '../../state/session'
import { CaptureError, type CaptureMode, captureAudio, supportsTabCapture } from './audio/capture'
import { supportsMacCapture } from './audio/mac'
import type { MeetingSocket } from './audio/socket'
import { primaryButton, secondaryButton } from './components/common'
import { LiveAssistPane } from './components/LiveAssistPane'
import { LiveTranscript } from './components/LiveTranscript'
import { MeetingTitle } from './components/MeetingTitle'
import { RecordingIndicator } from './components/RecordingIndicator'
import { TranscriptRecovery } from './components/TranscriptRecovery'
import {
  TranscriptTools,
  TranscriptView,
  type LiveView as View,
  ViewSwitch,
} from './components/TranscriptView'
import { groupSegments } from './components/transcriptGroups'
import { type LiveAssistCard, useLiveAssist } from './components/useLiveAssist'
import { attendeeName, timeLabel } from './format'
import { beginLive, currentLive, type LiveMeeting as Meeting, stopSession } from './live/controller'
import {
  type LiveSnapshot,
  missingTranscript,
  patchLive,
  type SaveOptions,
  useLive,
} from './live/liveState'
import { getLiveAssistAutoStart } from './liveAssistPrefs'
import { meetCallCode } from './meetEvent'

/** /meetings/live/:id — the notepad while Hotsauce listens. */
export default function LiveMeeting() {
  const { id = '' } = useParams()
  return <LivePage key={id} id={id} />
}

function useTranscript(socket: MeetingSocket): readonly TranscriptSegment[] {
  return useSyncExternalStore(
    (onChange) => {
      const off = socket.on('transcript', onChange)
      return () => {
        off()
      }
    },
    () => socket.transcript,
  )
}

function LivePage({ id }: { id: string }) {
  const [meeting, setMeeting] = useState<Meeting | null>(() => {
    const current = currentLive()
    return current?.session.id === id ? current : null
  })
  const [problem, setProblem] = useState<string | null>(null)
  /** Stopped on the server but never saved: the save failed, or the tab died mid-save. */
  const [unsaved, setUnsaved] = useState<MeetingSession | null>(null)
  const live = useLive()
  // Stop clears the live state a moment before the page navigates to the note; keep the last
  // view on screen meanwhile rather than flashing a skeleton.
  const lastLive = useRef<LiveSnapshot | null>(null)
  if (live?.id === id) lastLive.current = live
  const shown = live?.id === id ? live : lastLive.current

  // Opened by a reload or a link: reattach to the session the server still holds.
  useEffect(() => {
    if (meeting) return
    let cancelled = false
    meetingsApi.session(id).then(
      (session) => {
        if (cancelled) return
        if (session.state === 'recording' || session.state === 'paused')
          setMeeting(beginLive(session))
        else if (session.state === 'stopped') setUnsaved(session)
        else setProblem('This meeting has ended. Its notes are with your other meetings.')
      },
      (err: unknown) => {
        if (cancelled) return
        const status = err instanceof HotsauceApiError ? err.status : 0
        setProblem(
          status === 404
            ? 'There’s no meeting here. It may have ended on another device.'
            : status === 403
              ? 'This meeting belongs to another member. Only the person who started it can open it.'
              : 'This meeting didn’t load. Check your connection and reload.',
        )
      },
    )
    return () => {
      cancelled = true
    }
  }, [id, meeting])

  // Ended by the server while open here: the capture is released; the typed notes stay
  // on screen to copy, in case the other device's copy lacks the last of them.
  const ended = meeting?.endedElsewhere ?? problem
  if (ended) {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-16">
        <h1 className="font-display text-2xl font-semibold">{ended}</h1>
        {meeting?.endedElsewhere && meeting.notesText.trim() ? (
          <>
            <p className="mt-4 text-sm text-ink-soft">What you typed on this page:</p>
            <textarea
              readOnly
              value={meeting.notesText}
              aria-label="Notes typed on this page"
              className="mt-2 h-40 w-full rounded-lg border border-ash bg-paper-raised p-3 font-mono text-sm text-ink"
            />
          </>
        ) : null}
        <Link to="/meetings" className={`${primaryButton} mt-5`}>
          All meetings
        </Link>
      </div>
    )
  }
  if (unsaved) return <SaveUnsaved session={unsaved} />
  if (!meeting || !shown) return <LiveSkeleton />
  return <LiveView meeting={meeting} live={shown} />
}

function SaveUnsaved({ session }: { session: MeetingSession }) {
  const navigate = useNavigate()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { notify } = useSession()
  const save = async (opts: SaveOptions = {}) => {
    setSaving(true)
    setError(null)
    try {
      const saved = await stopSession(session.id, opts)
      if (saved.transcriptMissing) notify('No transcript was received for this recording.')
      navigate(meetingUrl(saved.space, saved.path), { replace: true, state: { enhance: true } })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The meeting didn’t save. Try again.')
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-16">
      <h1 className="font-display text-2xl font-semibold">
        This meeting stopped before its notes were saved.
      </h1>
      <p className="mt-2 text-sm text-ink-soft">
        Save the available notes and transcript to open the note.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap gap-3">
        {error && missingTranscript(error) ? (
          <TranscriptRecovery message={error} busy={saving} save={save} />
        ) : (
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className={primaryButton}
          >
            {saving ? 'Saving…' : 'Save it now'}
          </button>
        )}
        <Link to="/meetings" className={secondaryButton}>
          All meetings
        </Link>
      </div>
    </div>
  )
}

function LiveSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-1 flex-col">
      <div className="h-[var(--topbar-height)] shrink-0 border-b border-ash/70" />
      <div className="mx-auto w-full max-w-[var(--measure)] px-6 pt-8">
        <div className="h-3.5 w-1/2 rounded-full bg-ash/40" />
      </div>
    </div>
  )
}

function LiveView({ meeting, live }: { meeting: Meeting; live: LiveSnapshot }) {
  const navigate = useNavigate()
  const shell = useShell()
  const session = useSession()
  const { confirm, dialog } = useConfirm()
  const segments = useTranscript(meeting.socket)
  const myName = session.me?.principal.name ?? null
  const groups = useMemo(() => groupSegments(segments, myName), [segments, myName])
  // Notes | Transcript (docs/PLAN-live-transcript.md R3); the notepad stays mounted under it.
  const [view, setView] = useState<View>('notes')
  const [find, setFind] = useState<string | null>(null)
  const notepadRef = useRef<HTMLDivElement>(null)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const editorBridgeRef = useRef<EditorBridge | null>(null)
  // Focus follows the view, so typing after a switch never lands on the page's one-key shortcuts
  // or in the hidden notepad. CodeMirror keeps its cursor across the hide.
  const firstView = useRef(true)
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false
      return
    }
    if (view === 'notes') notepadRef.current?.querySelector<HTMLElement>('.cm-content')?.focus()
    else if (view === 'transcript') transcriptRef.current?.focus()
  }, [view])
  const flipView = useCallback(
    () => void setView((v) => (v === 'notes' ? 'transcript' : 'notes')),
    [],
  )
  useShortcut('recording.transcript', flipView)
  // The Mac app's View → Show Transcript asks the page through this (R9).
  useEffect(() => {
    const offer = {
      toggle: () => {
        flipView()
        return true
      },
    }
    window.hotsauceLiveTranscript = offer
    return () => {
      if (window.hotsauceLiveTranscript === offer) delete window.hotsauceLiveTranscript
    }
  }, [flipView])
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  // null until the server says whether audio can be kept; then the member's choice.
  const isResuming = Boolean(meeting.session.resuming)
  const [keepAudio, setKeepAudio] = useState<boolean | null>(null)
  const [audioDays, setAudioDays] = useState(0)
  const [assistAvailable, setAssistAvailable] = useState(true)
  const userId = session.me?.principal.userId
  const assistEnabled = live.assist?.enabled ?? false
  const enableOnOpen = assistAvailable && !live.assist?.turnedOff
  const [assistOpen, setAssistOpen] = useState(assistEnabled)
  useEffect(() => {
    let active = true
    meetingsApi.settings().then(
      ({ keepAudio: ka, liveAssist }) => {
        if (!active) return
        if (ka.available) setKeepAudio(meeting.keepAudio ?? ka.byDefault)
        setAudioDays(ka.retentionDays ?? 0)
        const avail = liveAssist?.available ?? true
        setAssistAvailable(avail)
        if (userId && !meeting.snapshot?.assist) {
          const enabled = avail && getLiveAssistAutoStart(userId)
          meeting.setAssistEnabled(enabled, true)
          if (enabled) setAssistOpen(true)
        }
      },
      () => {},
    )
    return () => {
      active = false
    }
  }, [meeting, userId])
  // If viewport grows from compact (Assist tab) to desktop, keep Assist visible as the right pane.
  useEffect(() => {
    if (!shell.compact && view === 'assist') {
      setView('notes')
      setAssistOpen(true)
    }
  }, [shell.compact, view])
  const chooseKeepAudio = (keep: boolean) => {
    setKeepAudio(keep)
    meeting.setKeepAudio(keep)
  }
  const teamSpace = session.spaces.find((s) => s.kind === 'team')
  const spaceKind =
    live.savingTo ?? (meeting.session.space === (teamSpace?.name ?? 'team') ? 'team' : 'personal')
  useEffect(() => {
    meeting.rememberSpace(spaceKind)
  }, [meeting, spaceKind])
  // A live note can still be saved to either space, so its links always name theirs.
  const personalSpace = session.spaces.find((s) => s.kind === 'personal')?.name
  const links = useWikiLinks({
    space: (spaceKind === 'team' ? teamSpace?.name : personalSpace) ?? 'team',
    anySpace: true,
  })
  const toggleSpace = async () => {
    if (!teamSpace || isResuming || live.syncingSpace || stopping || ended) return
    const next = spaceKind === 'team' ? 'personal' : 'team'
    if (next === 'team' && personalSpace) {
      const personal = extractWikiLinks(meeting.notesText).filter((l) =>
        l.target.toLowerCase().startsWith(`${personalSpace.toLowerCase()}/`),
      )
      if (personal.length > 0) {
        const yes = await confirm({
          title: 'Save these notes to Team?',
          message:
            'They link to something in your Personal space. The team will see the link, but only you can open it.',
          confirmLabel: 'Save to Team',
          testId: 'link-personal',
        })
        if (!yes) return
      }
    }
    try {
      await meeting.setSpace(next)
    } catch {
      session.notify('Couldn’t confirm the change. Stop on this device to save to Personal.')
    }
  }
  const [initialNotes] = useState(() => meeting.notesText)
  const event = useSessionEvent(meeting.session.calendarEventId, meeting.session.startedAt)

  const onChange = useCallback((text: Text) => meeting.setNotes(text.toString()), [meeting])
  const { notify } = session
  const notepadExtensions = useMemo(
    () => [placeholder(`Type notes. ${product()} is listening…`)],
    [],
  )

  const assistVisible = shell.compact ? view === 'assist' : assistOpen
  const assist = useLiveAssist({
    sessionId: meeting.session.id,
    segments,
    since: live.assist?.since,
    myName,
    recording: live.state === 'recording',
    singleMic: live.captureMode === 'mic-only',
    enabled: assistEnabled && assistAvailable,
    visible: assistVisible,
  })

  const openAssist = useCallback(() => {
    if (shell.compact) setView('assist')
    else setAssistOpen(true)
    if (assistAvailable) meeting.setAssistEnabled(true)
  }, [shell.compact, assistAvailable, meeting])

  const toggleAssist = useCallback(() => {
    if (shell.compact) {
      if (view === 'assist') {
        setView('notes')
      } else {
        setView('assist')
        if (enableOnOpen) meeting.setAssistEnabled(true)
      }
      return
    }
    if (assistOpen) {
      setAssistOpen(false)
    } else {
      setAssistOpen(true)
      if (enableOnOpen) meeting.setAssistEnabled(true)
    }
  }, [shell.compact, view, assistOpen, enableOnOpen, meeting])

  useShortcut('recording.assist', () => void toggleAssist())

  const ended = live.state === 'saved' || live.state === 'stopped'
  const saveError = stopError ?? (missingTranscript(live.error) ? live.error : null)

  const addCardToNotes = useCallback(
    (card: LiveAssistCard) => {
      if (card.addedToNotes || stopping || ended) return
      const heading = card.topic.trim()
      const block = heading ? `**${heading}**\n${card.text.trim()}` : card.text.trim()
      const bridge = editorBridgeRef.current
      if (bridge?.insertBlock) {
        bridge.insertBlock(block)
      } else {
        const current = meeting.notesText.trimEnd()
        meeting.setNotes(current ? `${current}\n\n${block}` : block)
      }
      assist.markAddedToNotes(card.id)
      notify('Added to notes.')
    },
    [assist, meeting, notify, stopping, ended],
  )

  const stop = async (opts: SaveOptions = {}) => {
    setStopping(true)
    setStopError(null)
    try {
      const saved = await meeting.stop({
        ...(keepAudio === null ? {} : { keepAudio }),
        ...opts,
      })
      if (saved.transcriptMissing) notify('No transcript was received for this recording.')
      navigate(meetingUrl(saved.space, saved.path), {
        replace: true,
        state: saved.unchanged ? null : { enhance: true },
      })
    } catch (err) {
      setStopError(err instanceof Error ? err.message : 'The meeting didn’t stop. Try again.')
      setStopping(false)
    }
  }

  // While this page is open, call-end and lock-screen stops run through it so it opens the note.
  useEffect(() => {
    meeting.onCallEndStop = stop
    meeting.onLockScreenStop = stop
    return () => {
      if (meeting.onCallEndStop === stop) meeting.onCallEndStop = null
      if (meeting.onLockScreenStop === stop) meeting.onLockScreenStop = null
    }
  })

  // Holds here at once; the server catches up when it can.
  const togglePause = () => void (live.state === 'paused' ? meeting.resume() : meeting.pause())
  useShortcut('recording.pause', togglePause, live.state === 'recording' || live.state === 'paused')

  const canMuteMic =
    live.capturing && (live.captureMode === 'mac' || live.captureMode === 'meet-tab') && !ended
  const toggleMicMuted = () => {
    meeting.toggleMicMuted()
    return undefined
  }
  useShortcut(
    'recording.muteMic',
    toggleMicMuted,
    canMuteMic && !stopping && (live.state === 'recording' || live.state === 'paused'),
  )
  const muteShortcutLabel = formatSpec(shortcut('recording.muteMic').keys[0] ?? '').join('')

  const resumeCapture = async (mode: CaptureMode) => {
    try {
      const call = meeting.session.meetCode ?? meetCallCode(event?.meetLink)
      await meeting.attachCapture(await captureAudio(mode, call))
    } catch (err) {
      patchLive({
        error:
          err instanceof CaptureError
            ? err.message
            : `${product()} couldn’t start recording audio.`,
      })
    }
  }

  return (
    <>
      <header className="flex h-[var(--topbar-height)] shrink-0 items-center gap-2 border-b border-ash/70 bg-paper/80 px-2 backdrop-blur-sm md:px-4">
        {shell.compact ? (
          <IconButton icon="menu" label="Open sidebar" onClick={shell.openDrawer} />
        ) : null}
        <RecordingIndicator live={live} variant="inline" />
        <MeetingTitle
          title={live.title}
          editable={!stopping && !ended && !isResuming}
          onRename={(title) => void meeting.rename(title)}
        />
        {live.link === 'reconnecting' ? (
          <span role="status" className="hidden text-xs text-ink-faint sm:inline">
            Reconnecting… audio is kept on this device
          </span>
        ) : null}
        {canMuteMic ? (
          <button
            type="button"
            data-testid="mute-mic"
            aria-pressed={Boolean(live.micMuted)}
            aria-label="Mute mic"
            title={`${live.micMuted ? 'Unmute mic' : 'Mute mic'} (${muteShortcutLabel})`}
            onClick={toggleMicMuted}
            disabled={stopping || ended}
            className={`${secondaryButton} h-9 shrink-0 whitespace-nowrap px-3 aria-pressed:border-ember/50 aria-pressed:bg-ember-wash aria-pressed:text-ember-strong`}
          >
            <Icon name={live.micMuted ? 'micOff' : 'mic'} />
            <span className="hidden sm:inline">{live.micMuted ? 'Unmute mic' : 'Mute mic'}</span>
          </button>
        ) : null}
        {!shell.compact ? (
          <button
            type="button"
            data-testid="live-assist-toggle"
            aria-label="Live assist"
            aria-pressed={assistVisible}
            title={`Live assist (${formatSpec(shortcut('recording.assist').keys[0] ?? '').join('')})`}
            onClick={toggleAssist}
            disabled={stopping || ended}
            className={`relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm transition-colors disabled:opacity-50 ${
              assistEnabled && assistAvailable
                ? 'border-ember/60 bg-ember-wash text-ember-strong'
                : 'border-ash bg-paper-raised text-ink hover:border-ember'
            }`}
          >
            <Icon
              name="sparkle"
              className={`size-4 ${assistEnabled && assistAvailable ? 'text-ember' : ''}`}
            />
            <span className="hidden md:inline">Live assist</span>
            {!assistVisible && assist.unreadCount > 0 ? (
              <>
                <span
                  data-testid="live-assist-unread"
                  className="size-2 rounded-full bg-ember"
                  aria-hidden="true"
                />
                <span className="sr-only">{assist.unreadCount} new</span>
              </>
            ) : null}
          </button>
        ) : null}
        {live.state === 'paused' ? (
          <button
            type="button"
            data-testid="resume"
            onClick={togglePause}
            disabled={stopping || ended}
            className={`${secondaryButton} h-9 px-3`}
          >
            <Icon name="play" />
            <span className="hidden sm:inline">Resume</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="pause"
            onClick={togglePause}
            disabled={stopping || ended}
            className={`${secondaryButton} h-9 px-3`}
          >
            <Icon name="pause" />
            <span className="hidden sm:inline">Pause</span>
          </button>
        )}
        {!isResuming && teamSpace && !shell.compact ? (
          <button
            type="button"
            data-testid="live-space-toggle"
            onClick={() => void toggleSpace()}
            disabled={stopping || ended || live.syncingSpace}
            title={
              spaceKind === 'team'
                ? 'Saves to Team (shared). Click to make Personal.'
                : 'Saves to Personal (private). Click to share with Team.'
            }
            className={`${secondaryButton} h-9 px-2.5 text-xs`}
          >
            {spaceKind === 'team' ? 'Team' : 'Personal'}
          </button>
        ) : null}
        {keepAudio !== null ? (
          <label
            className="flex items-center gap-1.5 text-sm text-ink-soft"
            title={`Keeps a recording of this meeting in this workspace’s storage, never in Git${audioDays > 0 ? `, for ${audioDays} days` : ''}. Otherwise the audio is deleted once the transcript is saved.`}
          >
            <input
              type="checkbox"
              data-testid="keep-audio"
              checked={keepAudio}
              disabled={stopping || ended}
              onChange={(e) => chooseKeepAudio(e.target.checked)}
            />
            Keep audio
          </label>
        ) : null}
        <button
          type="button"
          data-testid="stop"
          onClick={() => void stop()}
          disabled={stopping || ended}
          className={`${primaryButton} h-9 px-3`}
        >
          <Icon name="stop" />
          {stopping ? 'Saving…' : 'Stop'}
        </button>
      </header>
      {isResuming ? (
        <div
          data-testid="live-space-fixed"
          className="border-b border-ash/70 bg-paper px-4 py-1.5 text-xs text-ink-soft"
        >
          Saving to {spaceKind === 'team' ? 'Team' : 'Personal'}. The original note determines who
          can access this recording.
        </div>
      ) : teamSpace && shell.compact ? (
        <div className="flex items-center justify-between border-b border-ash/70 bg-paper px-4 py-1.5 text-xs text-ink-soft">
          <span>
            Saving to{' '}
            <strong className="font-medium text-ink">
              {spaceKind === 'team' ? 'Team' : 'Personal'}
            </strong>
          </span>
          <button
            type="button"
            data-testid="live-space-toggle"
            onClick={() => void toggleSpace()}
            disabled={stopping || ended || live.syncingSpace}
            className="font-medium text-ember-strong underline underline-offset-2 disabled:opacity-50"
          >
            Switch to {spaceKind === 'team' ? 'Personal' : 'Team'}
          </button>
        </div>
      ) : null}

      {event ? <EventContext event={event} me={myEmails(session.me?.principal)} /> : null}

      {canMuteMic && live.micMuted && live.state === 'recording' ? (
        <Banner>
          <span data-testid="mic-muted-banner" className="flex-1">
            {live.lostTrack === 'them'
              ? 'Mic muted — the other side also stopped, so nothing is being recorded.'
              : 'Mic muted — still recording others.'}
          </span>
          <button
            type="button"
            onClick={() => meeting.setMicMuted(false)}
            disabled={stopping || ended}
            className="underline"
          >
            Unmute mic
          </button>
        </Banner>
      ) : null}

      {!live.capturing && !ended ? (
        <Banner>
          <span className="flex-1">
            {live.state === 'paused'
              ? 'Paused, and this page isn’t capturing audio.'
              : 'This page isn’t capturing audio. Your notes and the transcript so far are safe.'}
          </span>
          {supportsMacCapture() ? (
            <button type="button" onClick={() => void resumeCapture('mac')} className="underline">
              Any app on this Mac
            </button>
          ) : null}
          {supportsTabCapture() ? (
            <button
              type="button"
              onClick={() => void resumeCapture('meet-tab')}
              className="underline"
            >
              Meet tab + mic
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void resumeCapture('mic-only')}
            className="underline"
          >
            Mic only
          </button>
        </Banner>
      ) : null}
      {live.callEndsAt && !ended && !stopping ? (
        <CallEndedBanner
          endsAt={live.callEndsAt}
          onStop={() => void stop()}
          onKeep={() => meeting.keepRecordingAfterCall()}
        />
      ) : null}
      {live.lostTrack === 'me' && live.capturing && live.captureMode === 'mac' ? (
        <Banner>
          <span className="flex-1">
            {product()} stopped hearing your microphone. It is still hearing the call.
          </span>
          <button type="button" onClick={() => void resumeCapture('mac')} className="underline">
            Listen again
          </button>
        </Banner>
      ) : null}
      {(live.lostTrack === 'me' || (live.micStalled && live.state === 'recording')) &&
      live.capturing &&
      live.captureMode === 'mic-only' ? (
        <Banner>
          <span className="flex-1">
            {product()} stopped hearing your microphone. Everything recorded up to now is safe.
          </span>
          <button
            type="button"
            onClick={() => void resumeCapture('mic-only')}
            className="underline"
          >
            Resume microphone
          </button>
        </Banner>
      ) : null}
      {live.lostTrack === 'them' && live.capturing ? (
        <Banner>
          <span className="flex-1">
            {live.captureMode === 'mac'
              ? live.micMuted
                ? `${product()} stopped hearing this Mac’s other apps. Your microphone is muted.`
                : `${product()} stopped hearing this Mac’s other apps. It is still hearing your microphone.`
              : live.micMuted
                ? 'The Meet tab stopped sharing. Your microphone is muted.'
                : `The Meet tab stopped sharing. ${product()} is still hearing your microphone.`}
          </span>
          <button
            type="button"
            onClick={() => void resumeCapture(live.captureMode === 'mac' ? 'mac' : 'meet-tab')}
            className="underline"
          >
            {live.captureMode === 'mac' ? 'Listen again' : 'Share the tab again'}
          </button>
        </Banner>
      ) : null}
      {saveError ? (
        <Banner>
          <span className="flex-1">{saveError}</span>
          {missingTranscript(saveError) ? (
            <TranscriptRecovery message={saveError} busy={stopping} save={stop} />
          ) : (
            <button
              type="button"
              onClick={() => void stop()}
              disabled={stopping}
              className="underline"
            >
              Try again
            </button>
          )}
        </Banner>
      ) : live.error ? (
        <Banner>
          <span className="flex-1">{live.error}</span>
        </Banner>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ViewSwitch
            view={view}
            onView={(next) => {
              setView(next)
              if (next === 'assist' && enableOnOpen) meeting.setAssistEnabled(true)
            }}
            shortcut={formatSpec(shortcut('recording.transcript').keys[0] ?? '').join('')}
            assistTab={
              shell.compact
                ? { on: assistEnabled && assistAvailable, unread: assist.unreadCount }
                : undefined
            }
            trailing={
              view === 'transcript' ? (
                <TranscriptTools groups={groups} query={find} onQuery={setFind} notify={notify} />
              ) : null
            }
          />
          <div className="flex min-h-0 flex-1 flex-col">
            <div
              ref={notepadRef}
              data-testid="live-notepad"
              hidden={view !== 'notes'}
              className="relative min-h-0 flex-1"
            >
              <MarkdownEditor
                compact
                autoFocus
                initialText={initialNotes}
                readOnly={stopping || ended}
                extensions={notepadExtensions}
                onChange={onChange}
                onReady={(bridge) => {
                  editorBridgeRef.current = bridge
                }}
                upload={() =>
                  Promise.reject(new Error('Add images to the note after the meeting.'))
                }
                wikiLinks={links.wikiLinks}
                suggestLinks={links.suggestLinks}
                suggestHeadings={links.suggestHeadings}
                allowLink={links.allowLink}
                openWikiLink={links.openWikiLink}
                previewLink={links.previewLink}
                mountEmbed={links.mountEmbed}
                onError={notify}
                openLink={(href) => {
                  if (isExternalHref(href) && !openExternal(href)) {
                    notify(`This link can’t be opened from ${product()}: ${href}`)
                  }
                }}
              />
            </div>
            {view === 'transcript' ? (
              <TranscriptView ref={transcriptRef} groups={groups} query={find ?? ''} />
            ) : view === 'assist' && shell.compact ? (
              <LiveAssistPane
                enabled={assistEnabled}
                available={assistAvailable}
                recording={live.state === 'recording'}
                cards={assist.cards}
                busy={assist.busy}
                error={assist.error}
                compact
                onEnable={openAssist}
                onDisable={() => meeting.setAssistEnabled(false)}
                onAnswerLast={assist.answerLastQuestion}
                onAsk={assist.askCustom}
                onDigDeeper={assist.digDeeper}
                onAddToNotes={addCardToNotes}
                onDismiss={assist.dismiss}
              />
            ) : (
              <LiveTranscript
                segments={segments}
                expanded={false}
                switchesView
                myName={myName}
                onToggle={() => setView('transcript')}
              />
            )}
          </div>
        </div>
        {!shell.compact && assistOpen ? (
          <LiveAssistPane
            enabled={assistEnabled}
            available={assistAvailable}
            recording={live.state === 'recording'}
            cards={assist.cards}
            busy={assist.busy}
            error={assist.error}
            compact={false}
            onEnable={openAssist}
            onDisable={() => meeting.setAssistEnabled(false)}
            onClose={() => setAssistOpen(false)}
            onAnswerLast={assist.answerLastQuestion}
            onAsk={assist.askCustom}
            onDigDeeper={assist.digDeeper}
            onAddToNotes={addCardToNotes}
            onDismiss={assist.dismiss}
          />
        ) : null}
      </div>
      {links.dialogs}
      {dialog}
    </>
  )
}

/** The call ended: the controller stops at `endsAt` unless the member keeps recording. */
function CallEndedBanner({
  endsAt,
  onStop,
  onKeep,
}: {
  endsAt: number
  onStop: () => void
  onKeep: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.ceil((endsAt - now) / 1000))
  return (
    <Banner>
      <span className="flex-1" data-testid="call-ended">
        The call ended. {product()} stops taking notes in {left} s.
      </span>
      <button type="button" onClick={onKeep} className="underline">
        Keep recording
      </button>
      <button type="button" onClick={onStop} className="underline">
        Stop now
      </button>
    </Banner>
  )
}

function Banner({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-ember/25 bg-ember-wash px-4 py-2 text-sm text-ink"
    >
      {children}
    </div>
  )
}

function useSessionEvent(eventId: string | undefined, startedAt: string): CalendarEvent | null {
  const [event, setEvent] = useState<CalendarEvent | null>(null)
  useEffect(() => {
    if (!eventId) return
    let cancelled = false
    const around = Date.parse(startedAt)
    calendarApi
      .upcoming({
        from: new Date(around - 12 * 3_600_000).toISOString(),
        to: new Date(around + 12 * 3_600_000).toISOString(),
      })
      .then(
        (events) => {
          if (!cancelled) setEvent(events.find((e) => e.id === eventId) ?? null)
        },
        () => {},
      )
    return () => {
      cancelled = true
    }
  }, [eventId, startedAt])
  return event
}

/** The calendar event, collapsed to one line until opened (PRD §6.3). */
function EventContext({ event, me }: { event: CalendarEvent; me: readonly string[] }) {
  const others = event.attendees.filter((a) => !amongEmails(me, a.email))
  return (
    <details className="group shrink-0 border-b border-ash/70 bg-paper-raised/40 px-4 text-sm">
      <summary className="flex h-9 cursor-pointer list-none items-center gap-2 text-ink-soft">
        <Icon name="calendar" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          {timeLabel(new Date(event.start))}–{timeLabel(new Date(event.end))}
          {others.length > 0
            ? ` · ${others.map((a) => a.name ?? attendeeName(a.email)).join(', ')}`
            : ''}
        </span>
        <Icon name="chevron" className="size-3 shrink-0 group-open:rotate-90" />
      </summary>
      <div className="space-y-1.5 pb-3 pl-5.5 text-ink-soft">
        <p>
          {event.attendees.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ')}
        </p>
        {event.description ? (
          <p className="whitespace-pre-wrap text-ink">{event.description}</p>
        ) : null}
        {event.meetLink ? (
          <a
            href={event.meetLink}
            target="_blank"
            rel="noreferrer"
            className="text-ember-strong underline"
          >
            Open the Meet call
          </a>
        ) : null}
      </div>
    </details>
  )
}

declare global {
  interface Window {
    /** Offered while a meeting records, for the Mac app's View → Show Transcript. */
    hotsauceLiveTranscript?: { toggle: () => boolean }
  }
}
