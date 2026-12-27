// Upload an existing audio or video recording into Meetings (docs/PLAN-hotsauce-voice.md R9):
// transcribes with speaker labels, keeps the audio for playback, and generates AI notes.

import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useNavigate } from 'react-router'
import { HotsauceApiError } from '../../api/client'
import { formatBytes } from '../../api/files'
import { meetingsApi, UPLOAD_MAX_BYTES, uncertainUpload } from '../../api/meetings'
import { product } from '../../brand/product'
import { Icon } from '../../components/Icon'
import { meetingUrl } from '../../lib/paths'
import { useSession } from '../../state/session'
import {
  MeetingsPageHeader,
  primaryButton,
  TemplateSelect,
  useTemplates,
} from './components/common'

const ACCEPT =
  'audio/*,video/mp4,video/quicktime,video/webm,.mp3,.m4a,.wav,.mp4,.mov,.webm,.ogg,.flac,.aac'

function defaultTitle(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export default function UploadAudio() {
  const navigate = useNavigate()
  const session = useSession()
  const templates = useTemplates()
  const inputRef = useRef<HTMLInputElement>(null)
  const hasTeam = session.spaces.some((s) => s.kind === 'team')

  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [space, setSpace] = useState<'personal' | 'team'>('personal')
  const [template, setTemplate] = useState('general')
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [retry, setRetry] = useState<{ id: string; url: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Whether keeping audio is offered, and the box's state (starts at the workspace default).
  const [keep, setKeep] = useState<{ available: boolean; on: boolean } | null>(null)

  useEffect(() => {
    let live = true
    meetingsApi.settings().then(
      (s) => live && setKeep({ available: s.keepAudio.available, on: s.keepAudio.byDefault }),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    document.title = `Upload audio · ${product()} Meetings`
  }, [])

  const pickFile = (next: File | null) => {
    if (busy || retry || pending) return
    setError(null)
    if (!next) return
    if (next.size > UPLOAD_MAX_BYTES) {
      setError(
        `That file is larger than ${formatBytes(UPLOAD_MAX_BYTES)}. Split or compress it and try again.`,
      )
      return
    }
    setFile(next)
    setTitle((cur) => cur.trim() || defaultTitle(next.name))
  }

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    pickFile(e.target.files?.[0] ?? null)
    e.target.value = ''
  }

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
    pickFile(e.dataTransfer.files?.[0] ?? null)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!file || busy) return
    setBusy(true)
    setError(null)
    let uploading: string | undefined
    let completing: string | undefined
    try {
      let id = retry?.id ?? pending
      if (!id) {
        const target = session.spaces.find((s) => s.kind === space)
        if (!target) {
          setError('That space is no longer available. Choose where to save the recording.')
          return
        }
        const k: { available: boolean; on: boolean } =
          keep ??
          (await meetingsApi.settings().then((s) => ({
            available: s.keepAudio.available,
            on: s.keepAudio.byDefault,
          })))
        const started = await meetingsApi.startUpload({
          filename: file.name,
          size: file.size,
          ...(title.trim() ? { title: title.trim() } : {}),
          space: target.name,
          template,
          keepAudio: k.available && k.on,
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
        id = started.id
        uploading = id
        const size = started.chunkSize
        for (let offset = 0; offset < file.size; offset += size) {
          await meetingsApi.uploadChunk(id, offset / size, file.slice(offset, offset + size))
        }
        uploading = undefined
      }
      completing = id
      const result = await meetingsApi.completeUpload(id)
      setPending(null)
      const url = meetingUrl(result.space, result.path)
      if (result.audioFailed) {
        setRetry({ id, url })
        return
      }
      navigate(url, { state: { enhance: true } })
    } catch (err) {
      if (!retry && completing && uncertainUpload(err)) setPending(completing)
      if (uploading) await meetingsApi.abortUpload(uploading).catch(() => {})
      setError(
        err instanceof HotsauceApiError
          ? err.message
          : 'Couldn’t upload and transcribe that file. Try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (pending) {
    return (
      <form onSubmit={submit} className="mx-auto max-w-xl space-y-4 p-6">
        <p role="alert">
          We couldn’t confirm the save. Check the same upload again or look for the note in Meetings
          before uploading another copy.
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" disabled={busy} className={primaryButton}>
          Check upload
        </button>
        <button type="button" onClick={() => navigate('/meetings')} className="ml-4 underline">
          View meetings
        </button>
      </form>
    )
  }

  if (retry) {
    return (
      <form onSubmit={submit} className="mx-auto max-w-xl space-y-4 p-6">
        <p role="alert">
          Your note was saved, but playback is unavailable. Keep the original file. You can retry
          saving the audio here for up to two hours without creating another note.
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" disabled={busy} className={primaryButton}>
          Retry keeping audio
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void meetingsApi.abortUpload(retry.id).catch(() => {})
            navigate(retry.url, { state: { enhance: true } })
          }}
          className="ml-4 underline"
        >
          Open note without audio
        </button>
      </form>
    )
  }

  return (
    <>
      <MeetingsPageHeader title="Upload audio" back={{ to: '/meetings', label: 'Meetings' }} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <form
          onSubmit={(e) => void submit(e)}
          data-testid="upload-audio-form"
          className="mx-auto w-full max-w-xl px-4 pt-8 pb-24 md:px-8 md:pt-12"
        >
          <h2 className="font-display text-2xl font-semibold tracking-tight text-ink">
            Turn a recording into meeting notes
          </h2>
          <p className="mt-2 text-sm text-ink-soft">
            Drop in an audio or video file (MP3, M4A, WAV, MP4, or MOV up to{' '}
            {formatBytes(UPLOAD_MAX_BYTES)}). We’ll transcribe it with speaker labels and generate
            structured notes.
          </p>

          <section
            aria-label="Audio or video file drop zone"
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`mt-6 rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
              dragging
                ? 'border-ember bg-ember-wash'
                : 'border-ash-strong bg-paper-raised/60 hover:border-ember/60'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              data-testid="upload-audio-input"
              onChange={onFileChange}
              disabled={busy}
              className="sr-only"
            />
            <Icon name="upload" className="mx-auto size-7 text-ink-faint" />
            {file ? (
              <div className="mt-3">
                <p className="font-medium text-ink" data-testid="upload-audio-filename">
                  {file.name}
                </p>
                <p className="mt-0.5 text-xs text-ink-faint">{formatSize(file.size)}</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                  className="mt-3 text-sm font-medium text-ember-strong underline underline-offset-2"
                >
                  Choose a different file
                </button>
              </div>
            ) : (
              <div className="mt-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-ash-strong bg-paper px-4 text-sm font-medium text-ink hover:border-ember"
                >
                  Choose audio or video file
                </button>
                <p className="mt-2 text-xs text-ink-faint">or drag and drop it here</p>
              </div>
            )}
          </section>

          <div className="mt-6 space-y-4">
            <div>
              <label htmlFor="upload-title" className="block text-sm font-medium text-ink">
                Title
              </label>
              <input
                id="upload-title"
                type="text"
                data-testid="upload-audio-title"
                value={title}
                disabled={busy}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Customer interview, voice memo…"
                className="mt-1.5 h-10 w-full rounded-lg border border-ash bg-paper-raised px-3 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {hasTeam ? (
                <div>
                  <span className="block text-sm font-medium text-ink">Save to</span>
                  <fieldset
                    aria-label="Save to space"
                    className="mt-1.5 inline-flex w-full rounded-lg border border-ash bg-paper-raised p-0.5"
                  >
                    {(['personal', 'team'] as const).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={space === kind}
                        disabled={busy}
                        onClick={() => setSpace(kind)}
                        className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${
                          space === kind
                            ? 'bg-ember text-paper-raised'
                            : 'text-ink-soft hover:text-ink'
                        }`}
                      >
                        {kind === 'team' ? 'Team' : 'Personal'}
                      </button>
                    ))}
                  </fieldset>
                </div>
              ) : null}

              <div>
                <label htmlFor="upload-template" className="block text-sm font-medium text-ink">
                  Template
                </label>
                <div className="mt-1.5">
                  <TemplateSelect
                    templates={templates}
                    value={template}
                    onChange={setTemplate}
                    testId="upload-audio-template"
                    disabled={busy}
                    className="w-full"
                  />
                </div>
              </div>
            </div>
          </div>

          {keep?.available ? (
            <label className="mt-4 flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={keep.on}
                disabled={busy}
                onChange={(e) => setKeep({ available: true, on: e.target.checked })}
                data-testid="upload-audio-keep-audio"
                className="size-4 rounded border-ash-strong accent-ember"
              />
              Keep audio on the meeting note
            </label>
          ) : null}

          {error ? (
            <p role="alert" className="mt-4 text-sm text-ember-strong">
              {error}
            </p>
          ) : null}

          <div className="mt-6 flex items-center gap-3">
            <button
              type="submit"
              data-testid="upload-audio-submit"
              disabled={!file || busy}
              className={primaryButton}
            >
              {busy ? 'Transcribing & generating notes…' : 'Transcribe & generate notes'}
            </button>
            {busy ? (
              <span className="text-xs text-ink-soft">
                Long recordings can take a minute. Keep this tab open.
              </span>
            ) : null}
          </div>
        </form>
      </div>
    </>
  )
}
