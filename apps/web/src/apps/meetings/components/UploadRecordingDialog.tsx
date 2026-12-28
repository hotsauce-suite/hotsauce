import { useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { formatBytes } from '../../../api/files'
import { googleDriveApi } from '../../../api/googleDrive'
import {
  defaultTitleFromFilename,
  isTranscribableMediaFilename,
  type MeetingSettings,
  meetingsApi,
  TRANSCRIBABLE_MEDIA_EXTENSIONS,
  UPLOAD_MAX_BYTES,
  uncertainUpload,
} from '../../../api/meetings'
import type { StopResult } from '../../../api/types'
import { Dialog } from '../../../components/Dialog'
import { GoogleDriveBrowser } from '../../../components/GoogleDriveBrowser'
import { Icon } from '../../../components/Icon'
import { meetingUrl } from '../../../lib/paths'
import { useSession } from '../../../state/session'
import { primaryButton, secondaryButton } from './common'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong while uploading that recording.'
}

type Phase = 'idle' | 'uploading' | 'transcribing'

/** Modal for uploading a pre-recorded audio or video file and transcribing it into a meeting note. */
export function UploadRecordingDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const session = useSession()
  const personalSpace = session.spaces.find((s) => s.kind === 'personal')?.name
  const [selection, setSelection] = useState<string | null>(null)
  const selected = selection ?? personalSpace
  const space = session.spaces.find((s) => s.name === selected)?.name ?? ''
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [titleEdited, setTitleEdited] = useState(false)
  const [settings, setSettings] = useState<MeetingSettings | null>(null)
  const [keepAudio, setKeepAudio] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [pending, setPending] = useState<string | null>(null)
  const [retry, setRetry] = useState<{ id: string; saved: StopResult } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [fromDrive, setFromDrive] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const uploadIdRef = useRef<string | null>(null)
  const phaseRef = useRef<Phase>('idle')
  phaseRef.current = phase

  const titleId = useId()
  const spaceId = useId()

  useEffect(() => {
    let cancelled = false
    meetingsApi
      .settings()
      .then((s) => {
        if (cancelled) return
        setSettings(s)
        setKeepAudio(s.keepAudio.available && s.keepAudio.byDefault)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    return () => {
      const controller = abortRef.current
      const activeId = uploadIdRef.current
      if (controller) controller.abort()
      if (activeId && phaseRef.current !== 'transcribing') {
        void meetingsApi.abortUpload(activeId).catch(() => {})
      }
    }
  }, [])

  const pickFile = (picked: File | null | undefined) => {
    if (!picked) return
    setError(null)
    if (!isTranscribableMediaFilename(picked.name)) {
      setError(
        `Unsupported format. Choose an audio or video file (${TRANSCRIBABLE_MEDIA_EXTENSIONS.join(', ')}).`,
      )
      return
    }
    if (picked.size <= 0) {
      setError('That file is empty.')
      return
    }
    if (picked.size > UPLOAD_MAX_BYTES) {
      setError(`Recordings can be up to ${formatBytes(UPLOAD_MAX_BYTES)}.`)
      return
    }
    setFile(picked)
    if (!titleEdited) setTitle(defaultTitleFromFilename(picked.name))
  }

  const handleCancel = () => {
    if (phase === 'transcribing') return
    const controller = abortRef.current
    const activeId = uploadIdRef.current
    abortRef.current = null
    uploadIdRef.current = null
    if (controller) controller.abort()
    if (activeId) void meetingsApi.abortUpload(activeId).catch(() => {})
    onClose()
  }

  const openNote = (saved: StopResult) => {
    onClose()
    navigate(meetingUrl(saved.space, saved.path), { state: { enhance: true } })
  }

  // A retry finishes the original upload. Starting over would create a second meeting note.
  const finish = async (id: string, signal: AbortSignal) => {
    setPhase('transcribing')
    let saved: StopResult
    try {
      saved = await meetingsApi.completeUpload(id, signal)
    } catch (err) {
      if (!signal.aborted && !retry && uncertainUpload(err)) setPending(id)
      throw err
    }
    if (signal.aborted) return
    abortRef.current = null
    uploadIdRef.current = null
    setPending(null)
    if (saved.audioFailed) {
      setRetry({ id, saved })
      setPhase('idle')
    } else {
      openNote(saved)
    }
  }

  const retryAudio = async (id: string) => {
    const controller = new AbortController()
    abortRef.current = controller
    setError(null)
    try {
      await finish(id, controller.signal)
    } catch (err) {
      if (controller.signal.aborted) return
      abortRef.current = null
      setError(errorMessage(err))
      setPhase('idle')
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file || !space || phase !== 'idle') return
    if (settings?.upload?.available === false) {
      setError('Speech transcription isn’t set up on this server.')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    uploadIdRef.current = null
    setError(null)
    setPhase('uploading')
    setProgress(0)

    let completing = false
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const started = await meetingsApi.startUpload(
        {
          filename: file.name,
          size: file.size,
          space,
          ...(title.trim() ? { title: title.trim() } : {}),
          keepAudio: Boolean(settings?.keepAudio.available && keepAudio),
          tz,
        },
        controller.signal,
      )
      uploadIdRef.current = started.id
      const chunkSize = Math.max(1, started.chunkSize)
      let index = 0
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, file.size)
        await meetingsApi.uploadChunk(started.id, index, file.slice(offset, end), controller.signal)
        index += 1
        setProgress(Math.min(100, Math.round((end / file.size) * 100)))
      }
      completing = true
      await finish(started.id, controller.signal)
    } catch (err) {
      const activeId = uploadIdRef.current
      const wasTranscribing = completing || phaseRef.current === 'transcribing'
      abortRef.current = null
      uploadIdRef.current = null
      if (activeId && !wasTranscribing) void meetingsApi.abortUpload(activeId).catch(() => {})
      if (controller.signal.aborted) return
      setPhase('idle')
      setError(errorMessage(err))
    }
  }

  const busy = phase !== 'idle'
  const unavailable = settings?.upload?.available === false

  if (pending) {
    return (
      <Dialog title="Check upload" onClose={onClose} closable={!busy}>
        <p role="alert">
          We couldn’t confirm the save. Check this upload again or look for the note in Meetings
          before uploading another copy.
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <button
          type="button"
          className={primaryButton}
          disabled={busy}
          onClick={() => void retryAudio(pending)}
        >
          Check upload
        </button>
      </Dialog>
    )
  }

  if (retry) {
    return (
      <Dialog title="Recording transcribed" onClose={onClose} closable={!busy}>
        <p role="alert" className="text-sm text-ink">
          Your note was saved, but the audio couldn’t be kept. Retry here or open the note without
          audio.
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            className={secondaryButton}
            disabled={busy}
            onClick={() => openNote(retry.saved)}
          >
            Open note
          </button>
          <button
            type="button"
            className={primaryButton}
            disabled={busy}
            onClick={() => void retryAudio(retry.id)}
          >
            {busy ? 'Retrying…' : 'Retry keeping audio'}
          </button>
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog
      title="Upload recording"
      onClose={handleCancel}
      closable={phase !== 'transcribing'}
      testId="upload-recording-dialog"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
        <p className="text-sm text-ink-soft">
          Upload an audio or video recording to turn it into a meeting note with a speaker-separated
          transcript.
        </p>

        <input
          ref={fileInputRef}
          type="file"
          accept={TRANSCRIBABLE_MEDIA_EXTENSIONS.join(',')}
          data-testid="upload-recording-input"
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            pickFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />

        <button
          type="button"
          disabled={busy}
          data-testid="upload-recording-dropzone"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            if (!busy) setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            if (!busy) pickFile(e.dataTransfer.files?.[0])
          }}
          className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
            dragging
              ? 'border-ember bg-ember-wash/40'
              : 'border-ash-strong bg-paper hover:border-ember'
          }`}
        >
          <Icon name="upload" className="size-5 text-ink-soft" />
          {file ? (
            <div className="min-w-0 max-w-full">
              <p
                className="truncate text-sm font-medium text-ink"
                data-testid="upload-recording-file"
              >
                {file.name}
              </p>
              <p className="mt-0.5 text-xs text-ink-faint">
                {formatBytes(file.size)} · Click or drop to replace
              </p>
            </div>
          ) : (
            <div>
              <p className="text-sm font-medium text-ink">Choose a recording or drop it here</p>
              <p className="mt-0.5 text-xs text-ink-faint">
                M4A, MP3, WAV, OGG, WebM, MP4, or MOV · up to 500 MB
              </p>
            </div>
          )}
        </button>

        {fromDrive ? (
          <div className="rounded-xl border border-ash bg-paper-sunk/40 p-3">
            <GoogleDriveBrowser
              filter="audio-video"
              defaultExportAs="office"
              actionLabel="Use recording"
              busy={busy}
              onCancel={() => setFromDrive(false)}
              onSelect={async (items) => {
                const first = items[0]
                if (!first) return
                const downloaded = await googleDriveApi.downloadAsFile(
                  first.id,
                  'office',
                  first.name,
                )
                pickFile(downloaded)
                setFromDrive(false)
              }}
            />
          </div>
        ) : (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={busy}
              data-testid="upload-recording-google-drive"
              onClick={() => setFromDrive(true)}
              className={`${secondaryButton} h-8 text-xs`}
            >
              <Icon name="drive" />
              Import from Google Drive
            </button>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={titleId} className="text-xs font-medium text-ink-soft">
            Meeting title
          </label>
          <input
            id={titleId}
            type="text"
            value={title}
            disabled={busy}
            onChange={(e) => {
              setTitle(e.target.value)
              setTitleEdited(true)
            }}
            placeholder="Defaults to the file name"
            data-testid="upload-recording-title"
            className="h-10 rounded-lg border border-ash bg-paper px-3 text-sm text-ink placeholder:text-ink-faint disabled:opacity-60"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={spaceId} className="text-xs font-medium text-ink-soft">
            Save to
          </label>
          <select
            id={spaceId}
            value={space}
            disabled={busy}
            required
            onChange={(e) => setSelection(e.target.value)}
            data-testid="upload-recording-space"
            className="h-10 rounded-lg border border-ash bg-paper px-3 text-sm text-ink disabled:opacity-60"
          >
            {!space ? (
              <option value="" disabled>
                Choose a destination
              </option>
            ) : null}
            {session.spaces.map((s) => (
              <option key={s.name} value={s.name}>
                {s.kind === 'personal' ? 'Personal' : s.name === 'team' ? 'Team' : s.name}
              </option>
            ))}
          </select>
        </div>

        {settings?.keepAudio.available ? (
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={keepAudio}
              disabled={busy}
              onChange={(e) => setKeepAudio(e.target.checked)}
              data-testid="upload-recording-keep-audio"
              className="size-4 rounded border-ash-strong accent-ember"
            />
            Keep audio on the meeting note
            {settings.keepAudio.retentionDays ? (
              <span className="text-ink-faint">
                (deleted after {settings.keepAudio.retentionDays} days)
              </span>
            ) : null}
          </label>
        ) : null}

        {busy ? (
          <div
            className="flex flex-col gap-1.5"
            data-testid="upload-recording-status"
            role="status"
          >
            <div className="flex items-center justify-between text-xs text-ink-soft">
              <span>
                {phase === 'uploading'
                  ? 'Uploading…'
                  : 'Extracting audio and transcribing… Longer recordings can take a minute or two.'}
              </span>
              {phase === 'uploading' ? <span>{progress}%</span> : null}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-sunk">
              <div
                className={`h-full rounded-full bg-ember transition-all ${
                  phase === 'transcribing' ? 'w-full animate-pulse' : ''
                }`}
                style={phase === 'uploading' ? { width: `${progress}%` } : undefined}
              />
            </div>
          </div>
        ) : null}

        {unavailable ? (
          <p className="text-sm text-ember" role="alert">
            Speech transcription isn’t set up on this server.
          </p>
        ) : null}

        {error ? (
          <p className="text-sm text-ember" role="alert" data-testid="upload-recording-error">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className={secondaryButton}
            disabled={phase === 'transcribing'}
            onClick={handleCancel}
            data-testid="upload-recording-cancel"
          >
            Cancel
          </button>
          <button
            type="submit"
            className={primaryButton}
            disabled={!file || !space || busy || unavailable}
            data-testid="upload-recording-submit"
          >
            {phase === 'uploading'
              ? 'Uploading…'
              : phase === 'transcribing'
                ? 'Transcribing…'
                : 'Transcribe'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
