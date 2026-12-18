// Pre-recorded audio/video upload for Meetings (docs/PLAN-hotsauce-voice.md R9):
// converts MP3/M4A/WAV/MP4/MOV/WEBM/OGG to 16 kHz mono PCM via ffmpeg, stores kept audio,
// transcribes with speaker labels (Deepgram diarization), and auto-enhances into meeting notes.

import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { newId } from '@hotsauce/format'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { Author, CommitResult, GitStore } from '../git/index.js'
import type { SpaceService } from '../spaces/index.js'
import { type AudioStore, pcmSeconds, WAV_HEADER_BYTES, wavStream } from './audio/index.js'
import type { MeetingRetranscriber } from './cleanup/retranscriber.js'
import {
  type CaptureInput,
  type CapturePaths,
  captureFiles,
  capturePaths,
  keptAudioKey,
  keptAudioPath,
  keptAudioPointer,
} from './files.js'
import type { MeetingTemplates } from './templates.js'
import { assertTimeZone } from './zoned-time.js'

const execFileAsync = promisify(execFile)

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024
const FFMPEG_TIMEOUT_MS = 5 * 60_000

const ALLOWED_EXTS = new Set([
  '.mp3',
  '.m4a',
  '.wav',
  '.mp4',
  '.mov',
  '.webm',
  '.ogg',
  '.flac',
  '.aac',
])

export interface UploadMeetingDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  templates: Pick<MeetingTemplates, 'getTemplate'>
  retranscriber: MeetingRetranscriber | null
  audioStore: AudioStore | null
  ffmpegPath: string
  vocabulary?: (principal: Principal) => string[]
  afterCommit: (space: string, notePath: string, commit: CommitResult) => Promise<void>
  enhance?: (args: {
    principal: Principal
    space: string
    path: string
    template: string
  }) => Promise<boolean>
  now?: () => Date
}

export interface UploadMeetingInput {
  filename: string
  bytes: Uint8Array
  title?: string | undefined
  space?: 'personal' | 'team' | undefined
  template?: string | undefined
  tz?: string | undefined
}

export interface UploadMeetingResult {
  id: string
  space: string
  path: string
  transcriptPath: string
  enhanced: boolean
}

export function defaultTitleFromFilename(filename: string): string {
  const base = path.basename(filename).replace(/\.[^.]+$/, '')
  const cleaned = base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.slice(0, 120) || 'Uploaded recording'
}

export function isSupportedMediaFilename(filename: string, contentType?: string): boolean {
  const ext = path.extname(filename).toLowerCase()
  if (ALLOWED_EXTS.has(ext)) return true
  const mime = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return (
    mime.startsWith('audio/') ||
    mime === 'video/mp4' ||
    mime === 'video/quicktime' ||
    mime === 'video/webm'
  )
}

/** Extracts raw 16 kHz mono PCM16 LE from a 44-byte RIFF/WAVE file if already in target format. */
function rawPcmFromStandardWav(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length <= WAV_HEADER_BYTES) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const riff = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!)
  const wave = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!)
  if (riff !== 'RIFF' || wave !== 'WAVE') return null
  const audioFormat = view.getUint16(20, true)
  const channels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  const bitsPerSample = view.getUint16(34, true)
  if (audioFormat !== 1 || channels !== 1 || sampleRate !== 16_000 || bitsPerSample !== 16) {
    return null
  }
  return bytes.subarray(WAV_HEADER_BYTES)
}

async function convertToPcm(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  rawBytes: Uint8Array,
): Promise<number> {
  const direct = rawPcmFromStandardWav(rawBytes)
  if (direct) {
    await writeFile(outputPath, direct)
    return direct.byteLength
  }
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        's16le',
        '-acodec',
        'pcm_s16le',
        outputPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new HotsauceError(
      'bad_request',
      `Couldn’t read audio from that file (${msg.slice(0, 180)}). Try MP3, M4A, WAV, MP4, or MOV.`,
    )
  }
  const info = await stat(outputPath)
  if (info.size === 0) {
    throw new HotsauceError('bad_request', 'No audio track was found in that file.')
  }
  return info.size
}

async function freePaths(
  git: Pick<GitStore, 'readFile'>,
  space: string,
  input: Pick<CaptureInput, 'id' | 'title' | 'startedAt' | 'tz'>,
): Promise<CapturePaths> {
  for (let n = 1; n < 200; n++) {
    const paths = capturePaths(input, n)
    try {
      await git.readFile(space, paths.note)
    } catch {
      return paths
    }
  }
  throw new HotsauceError('conflict', 'Too many meetings with the same name today')
}

export async function uploadMeetingRecording(
  deps: UploadMeetingDeps,
  principal: Principal,
  author: Author,
  input: UploadMeetingInput,
): Promise<UploadMeetingResult> {
  if (!deps.retranscriber) {
    throw new HotsauceError(
      'not_configured',
      'Transcription isn’t set up on this server. Add a Deepgram API key in Settings.',
    )
  }
  if (input.bytes.byteLength === 0) {
    throw new HotsauceError('bad_request', 'Choose an audio or video file first.')
  }
  if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new HotsauceError(
      'bad_request',
      'That file is larger than 200 MB. Split or compress it and try again.',
      { status: 413 },
    )
  }
  const tz = input.tz ?? 'UTC'
  assertTimeZone(tz)
  const visible = await deps.spaces.visibleSpaces(principal)
  const preferredKind = input.space ?? 'personal'
  const space =
    visible.find((s) => s.kind === preferredKind) ?? visible.find((s) => s.kind === 'personal')
  if (!space) {
    throw new HotsauceError('forbidden', 'No space is available to save this meeting.')
  }

  const templateId = input.template || 'general'
  const template = await deps.templates.getTemplate(principal, templateId)
  const title = input.title?.trim() || defaultTitleFromFilename(input.filename)
  const id = newId()
  const startedAt = deps.now?.() ?? new Date()
  const ext = path.extname(input.filename).toLowerCase() || '.bin'

  const workDir = await mkdtemp(path.join(tmpdir(), 'hotsauce-upload-'))
  try {
    const rawPath = path.join(workDir, `input${ext}`)
    const pcmPath = path.join(workDir, 'audio.pcm')
    await writeFile(rawPath, input.bytes)
    const pcmBytes = await convertToPcm(deps.ffmpegPath, rawPath, pcmPath, input.bytes)

    const vocabulary = deps.vocabulary ? deps.vocabulary(principal) : []
    // Using track 'them' turns on Deepgram speaker diarization (Speaker 1, Speaker 2, ...).
    const segments = await deps.retranscriber.transcribe({
      track: 'them',
      file: pcmPath,
      bytes: pcmBytes,
      vocabulary,
    })

    const capture: CaptureInput = {
      id,
      title,
      templateId: template.id,
      templateHeadings: template.sections.map((s) => s.heading),
      startedAt,
      tz,
      audioBytes: pcmBytes,
      attendees: [],
      companies: [],
      rawNotes: '',
      segments,
    }
    const paths = await freePaths(deps.git, space.name, capture)
    const files = captureFiles(capture, paths)

    // Uploaded files always keep their audio when an audio store is available.
    if (deps.audioStore) {
      const key = keptAudioKey(space.name, id, 'them')
      await deps.audioStore.put(
        key,
        wavStream(pcmPath, pcmBytes),
        WAV_HEADER_BYTES + pcmBytes,
        'audio/wav',
      )
      files.push({
        path: keptAudioPath(id),
        content: keptAudioPointer({
          id,
          note: paths.note,
          store: deps.audioStore.kind,
          tracks: {
            them: {
              key,
              bytes: WAV_HEADER_BYTES + pcmBytes,
              seconds: pcmSeconds(pcmBytes),
            },
          },
        }),
      })
    }

    const commit = await deps.git.commit(space.name, {
      author,
      message: `meetings: capture "${title}"`,
      changes: files,
    })
    await deps.afterCommit(space.name, paths.note, commit)

    let enhanced = false
    if (deps.enhance) {
      try {
        enhanced = await deps.enhance({
          principal,
          space: space.name,
          path: paths.note,
          template: template.id,
        })
      } catch {
        // Keep the saved transcript & note even if AI enhancement is unconfigured or fails.
        enhanced = false
      }
    }

    return {
      id,
      space: space.name,
      path: paths.note,
      transcriptPath: paths.transcript,
      enhanced,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}
