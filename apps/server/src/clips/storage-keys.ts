import type { ClipContainer, ClipRecord } from './store.js'

/** Playback URLs are signed for a fixed window and valid for two (so they're cacheable). */
export const URL_WINDOW_SECONDS = 3 * 3600
export const CONTENT_TYPE: Record<ClipContainer, string> = { mp4: 'video/mp4', webm: 'video/webm' }

export const MEDIA_FILES = [
  'video',
  'thumb',
  'composite',
  'camera-thumb',
  'edited',
  'edited-thumb',
] as const
export type MediaFile = (typeof MEDIA_FILES)[number]
export type ChunkTrack = 'screen' | 'camera'

/** A speaker in a clip's transcript, with the name to show. */
export interface ClipSpeaker {
  id: number
  name: string
  /** The owner named them (otherwise the name is the default). */
  named: boolean
}

/** A file name for a download: the title without characters file systems refuse. */
export function fileName(title: string, container: ClipContainer): string {
  const base =
    title
      .replace(/[\\/:*?"<>|]+/g, ' ')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
      .replace(/[\u0000-\u001f]+/g, ' ')
      .trim()
      .slice(0, 120) || 'clip'
  return `${base}.${container}`
}

export function tagged(text: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)
  return match?.[1]?.trim() || null
}

/** `[m:ss] Name: text` lines (no name without diarization), the shape the prompts read. */
export function transcriptText(clip: Pick<ClipRecord, 'transcript' | 'speakers' | 'ownerName'>) {
  const names = new Map(speakersOf(clip).map((s) => [s.id, s.name]))
  return clip.transcript
    .map((s) => {
      const m = Math.floor(s.start / 60)
      const sec = Math.floor(s.start % 60)
      const who = s.speaker === undefined ? '' : `${names.get(s.speaker) ?? 'Speaker'}: `
      return `[${m}:${String(sec).padStart(2, '0')}] ${who}${s.text}`
    })
    .join('\n')
}

/**
 * The speakers in order of number, named: the owner's name for a speaker, else the recorder's
 * name when only one person speaks, else "Speaker n".
 */
export function speakersOf(
  clip: Pick<ClipRecord, 'transcript' | 'speakers' | 'ownerName'>,
): ClipSpeaker[] {
  const ids = [
    ...new Set(clip.transcript.flatMap((s) => (s.speaker === undefined ? [] : [s.speaker]))),
  ]
  ids.sort((a, b) => a - b)
  return ids.map((id) => {
    const given = clip.speakers[String(id)]
    if (given) return { id, name: given, named: true }
    return { id, name: ids.length === 1 ? clip.ownerName : `Speaker ${id + 1}`, named: false }
  })
}

export function chunkName(seq: number): string {
  return `${String(seq).padStart(6, '0')}.part`
}

export function videoKey(id: string, container: ClipContainer): string {
  return `clips/${id}/video.${container}`
}

export function thumbKey(id: string): string {
  return `clips/${id}/thumb.jpg`
}

/** The screen recording with the camera bubble in it. */
export function compositeKey(id: string): string {
  return `clips/${id}/composite.mp4`
}

/** The camera on its own, kept so the bubble could later be moved or hidden. */
export function cameraKey(id: string, container: ClipContainer): string {
  return `clips/${id}/camera.${container}`
}

/** The composite's thumbnail, with the camera in it. */
export function compositeThumbKey(id: string): string {
  return `clips/${id}/thumb-camera.jpg`
}

/** Whether a clip still needs its folder of this kind (the sweep removes the rest). */
export function stillNeeded(clip: ClipRecord, kind: string): boolean {
  if (kind === 'uploads') {
    return (
      clip.status === 'recording' ||
      clip.status === 'processing' ||
      (clip.status === 'ready' &&
        (clip.compositeStatus === 'pending' ||
          clip.compositeStatus === 'processing' ||
          clip.compositeStatus === 'failed'))
    )
  }
  if (kind === 'work') {
    return (
      clip.status === 'processing' ||
      clip.transcriptStatus === 'pending' ||
      clip.transcriptStatus === 'processing'
    )
  }
  if (kind === 'edit') return clip.editStatus === 'processing'
  return clip.compositeStatus === 'processing'
}

/** A trimmed version of the clip: a new key per version, so caches never serve an older one. */
export function editedKey(id: string, version: number): string {
  return `clips/${id}/edited-${version}.mp4`
}

export function editedThumbKey(id: string, version: number): string {
  return `clips/${id}/thumb-edited-${version}.jpg`
}

export function mediaKey(clip: ClipRecord, file: MediaFile): string {
  if (file === 'edited') return editedKey(clip.id, clip.appliedVersion)
  if (file === 'edited-thumb') return editedThumbKey(clip.id, clip.appliedVersion)
  if (file === 'thumb') return thumbKey(clip.id)
  if (file === 'camera-thumb') return compositeThumbKey(clip.id)
  if (file === 'composite') return compositeKey(clip.id)
  return videoKey(clip.id, clip.container)
}
