import { parseFrontmatter } from '@hotsauce/format'
import { HotsauceError } from '../errors.js'
import { type Author, formatCommitMessage, type GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import { type AudioStore, pcmSeconds, WAV_HEADER_BYTES, wavStream } from './audio/index.js'
import {
  type CaptureInput,
  captureFiles,
  capturePaths,
  type KeptAudio,
  keptAudioKey,
  keptAudioPath,
  keptAudioPointer,
} from './files.js'

type MeetingGit = Pick<GitStore, 'readFile' | 'commit'>

export async function readMeetingFile(git: MeetingGit, space: string, path: string) {
  try {
    return await git.readFile(space, path)
  } catch (err) {
    if (err instanceof HotsauceError && err.code === 'not_found') return null
    throw err
  }
}

/** Reread the current files after Git catches up with a teammate's changes during commit. */
export async function retryMeetingWrite<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write()
    } catch (err) {
      if (!(err instanceof HotsauceError && err.code === 'conflict' && attempt < 4)) throw err
    }
  }
}

const captures = new KeyedMutex()

/**
 * Live stops, chunked uploads and direct uploads share one path allocator. The guards also
 * cover changes pulled from origin inside git.commit, after the free paths were chosen.
 */
export function saveCapture(
  git: MeetingGit,
  space: string,
  input: CaptureInput,
  author: Author,
  audio?: Pick<KeptAudio, 'store' | 'tracks'>,
  avoidPath?: string,
) {
  return captures.run(space, () =>
    retryMeetingWrite(async () => {
      for (let n = 1; n < 1000; n++) {
        const paths = capturePaths(input, n)
        if (paths.note === avoidPath) continue
        const note = await readMeetingFile(git, space, paths.note)
        if (note) {
          // A previous push failed after a local commit. Push it again with an empty diff,
          // preserving any subsequent edits to the note, transcript and raw notes.
          try {
            if (parseFrontmatter(note.content).data.id !== input.id) continue
          } catch {
            continue
          }
        } else if (await readMeetingFile(git, space, paths.transcript)) continue
        const changes = note
          ? [{ path: paths.note, content: note.content }]
          : captureFiles(input, paths)
        if (audio && !note) {
          changes.push({
            path: keptAudioPath(input.id),
            content: keptAudioPointer({ id: input.id, note: paths.note, ...audio }),
          })
        }
        const commit = await git.commit(space, {
          author,
          message: formatCommitMessage({ app: 'meetings', verb: 'capture', title: input.title }),
          changes,
          guards: changes.map(({ path }) => ({ path, blobOid: note?.blobOid ?? null })),
        })
        if (commit.status === 'conflict') throw new HotsauceError('conflict', 'Meeting changed')
        return { paths, commit }
      }
      throw new HotsauceError('conflict', `Too many meetings called "${input.title}" that day`)
    }),
  )
}

interface UploadedAudio {
  store: AudioStore
  pcmPath: string
  pcmBytes: number
}

export async function putUploadedAudio(
  space: string,
  id: string,
  { store, pcmPath, pcmBytes }: UploadedAudio,
): Promise<Pick<KeptAudio, 'store' | 'tracks'>> {
  const key = keptAudioKey(space, id, 'them')
  const bytes = pcmBytes + WAV_HEADER_BYTES
  await store.put(key, wavStream(pcmPath, pcmBytes), bytes, 'audio/wav')
  return {
    store: store.kind,
    tracks: { them: { key, bytes, seconds: pcmSeconds(pcmBytes) } },
  }
}

/** A transport error can leave the commit at local HEAD. Never remove its audio. */
export async function removeUnusedAudio(
  git: MeetingGit,
  space: string,
  id: string,
  store: AudioStore,
  log: (message: string) => void,
) {
  try {
    if (!(await readMeetingFile(git, space, keptAudioPath(id)))) {
      await store.delete(keptAudioKey(space, id, 'them'))
    }
  } catch (err) {
    log(`meeting upload ${id}: checking unused audio failed: ${err}`)
  }
}

/**
 * Finish the slow upload before publishing the note. A delete can see either all the files
 * (including the audio pointer) or none of them. Chunked uploads keep a failed upload's PCM
 * for retry, while the direct upload fails before creating a note.
 */
export async function saveUploadedCapture(
  git: MeetingGit,
  space: string,
  input: CaptureInput,
  author: Author,
  audio: UploadedAudio | null,
  onAudioError?: (message: string) => void,
) {
  let kept: Pick<KeptAudio, 'store' | 'tracks'> | undefined
  if (audio) {
    try {
      kept = await putUploadedAudio(space, input.id, audio)
    } catch (err) {
      await removeUnusedAudio(git, space, input.id, audio.store, onAudioError ?? console.error)
      if (!onAudioError) throw err
      onAudioError(`meeting upload ${input.id}: keeping audio failed: ${err}`)
    }
  }
  try {
    const saved = await saveCapture(git, space, input, author, kept)
    return { ...saved, ...(audio && !kept ? { audioFailed: true } : {}) }
  } catch (err) {
    if (kept && audio) {
      await removeUnusedAudio(git, space, input.id, audio.store, onAudioError ?? console.error)
    }
    throw err
  }
}
