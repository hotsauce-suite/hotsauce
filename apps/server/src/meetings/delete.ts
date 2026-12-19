import { MeetingFrontmatter, parseFrontmatter, transcriptPathFor } from '@hotsauce/format'
import { parse as parseYaml } from 'yaml'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import {
  type Change,
  type CommitResult,
  formatCommitMessage,
  type GitStore,
  withVia,
} from '../git/index.js'
import type { AudioStore } from './audio/index.js'
import { KeptAudioSchema, keptAudioKey, keptAudioPath, rawNotesPath, takeIds } from './files.js'
import { readMeetingFile } from './save-capture.js'
import type { MeetingSessions } from './sessions.js'
import type { MeetingUploads } from './uploads.js'

export interface DeleteMeetingDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  /** Where kept audio lives; null when this server keeps none. */
  audioStore: AudioStore | null
  /** Serializes the delete with a kept-audio upload still under way for the same meeting. */
  sessions: Pick<MeetingSessions, 'deleting'>
  uploads?: Pick<MeetingUploads, 'dropPendingAudio'>
  /** Refuses a path Hotsauce must never change (`.hearth/space.yaml`); returns it normalized. */
  writablePath: (path: string) => string
  afterCommit: (space: string, path: string, result: CommitResult) => Promise<void>
  /** The conversation under the note, as deletions for the same commit (ARCHITECTURE §27.1). */
  commentRemovals?: (space: string, path: string) => Change[]
  log?: (message: string) => void
}

/** Meeting ids are ULIDs; anything else didn't come from Hotsauce and names no files of ours. */
const MEETING_ID = /^[0-9A-Z]{26}$/

/**
 * `POST /api/meetings/delete`: removes a meeting note and everything Hotsauce saved with it (the
 * transcript, the raw notes, the kept-audio pointer) in one commit, `meetings: delete "<title>"`,
 * then the kept audio itself. Git history still has the files; the audio is gone for good.
 * `blobOid`, when given, is the note as the member saw it: a note changed since is refused.
 */
export async function deleteMeeting(
  deps: DeleteMeetingDeps,
  principal: Principal,
  args: { space: string; path: string; blobOid?: string | undefined; via?: string | undefined },
): Promise<{ deleted: string[] }> {
  const { git } = deps
  const { space } = args
  const path = deps.writablePath(args.path)
  const note = await git.readFile(space, path)
  const meeting = MeetingFrontmatter.safeParse(parseFrontmatter(note.content).data)
  if (!meeting.success || !MEETING_ID.test(meeting.data.id)) {
    throw new HotsauceError('bad_request', `${path} is not a meeting note`)
  }
  const fm = meeting.data
  if (args.blobOid && args.blobOid !== note.blobOid) {
    throw new HotsauceError(
      'conflict',
      'This note changed since you opened it; reload and try again',
    )
  }

  // The transcript is named in the note's frontmatter, which anyone can edit: only a transcript
  // file beside it is ever deleted, never another note or Hotsauce's own files.
  const named = transcriptPathFor(path, fm)
  const transcript = named?.endsWith('.transcript.md') ? deps.writablePath(named) : null
  const rawPath = rawNotesPath(fm.id)
  const takes = new Set(takeIds(fm.continued_takes))
  const ids = [fm.id, ...takeIds(fm.kept_takes).filter((id) => id !== fm.id && takes.has(id))]
  const title = fm.title.replace(/\s+/g, ' ').trim()

  return deps.sessions.deleting(space, fm.id, async () => {
    const [transcriptFile, raw] = await Promise.all([
      transcript ? readMeetingFile(git, space, transcript) : null,
      readMeetingFile(git, space, rawPath),
    ])
    const changes: Change[] = [{ path, content: null }]
    const guards = [{ path: rawPath, blobOid: raw?.blobOid ?? null }]
    if (transcript) {
      guards.push({ path: transcript, blobOid: transcriptFile?.blobOid ?? null })
      if (transcriptFile && !isMeetingNote(transcriptFile.content)) {
        changes.push({ path: transcript, content: null })
      }
    }
    if (raw) changes.push({ path: rawPath, content: null })
    // A retry may still be finishing. Even an absent pointer is guarded, so a delete
    // can't leave a newly committed pointer behind. A take must identify its parent.
    const audioKeys: string[] = []
    for (const id of ids) {
      const pointerPath = keptAudioPath(id)
      const file = await readMeetingFile(git, space, pointerPath)
      guards.push({ path: pointerPath, blobOid: file?.blobOid ?? null })
      if (!file) continue
      const pointer = KeptAudioSchema.safeParse(safeYaml(file.content))
      if (id !== fm.id && (!pointer.success || pointer.data.meetingId !== fm.id)) continue
      const reachable = pointer.success && deps.audioStore?.kind === pointer.data.store
      if (!pointer.success || pointer.data.id !== id || reachable) {
        changes.push({ path: pointerPath, content: null })
      }
      if (pointer.success && pointer.data.id === id && reachable) {
        for (const track of ['me', 'them'] as const) {
          const key = pointer.data.tracks[track]?.key
          if (key && key === keptAudioKey(space, id, track)) audioKeys.push(key)
        }
      }
    }

    changes.push(...(deps.commentRemovals?.(space, path) ?? []))

    const result = await git.commit(space, {
      changes,
      author: { name: principal.name, email: principal.email },
      message: withVia(formatCommitMessage({ app: 'meetings', verb: 'delete', title }), args.via),
      // A deletion isn't merged: the note must still be exactly what was read above.
      unchanged: { path, blobOid: note.blobOid },
      guards,
    })
    await deps.afterCommit(space, path, result)
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', 'The note changed while it was being deleted; try again')
    }

    await deps.uploads?.dropPendingAudio(space, fm.id).catch((err: unknown) => {
      ;(deps.log ?? console.warn)(`couldn't remove pending audio for ${fm.id}: ${err}`)
    })
    const store = deps.audioStore
    if (store) {
      for (const key of audioKeys) {
        // The note is already gone; leftover audio is only storage, so a failure is logged.
        await store.delete(key).catch((err: unknown) => {
          ;(deps.log ?? console.warn)(`couldn't delete kept audio ${key}: ${err}`)
        })
      }
    }
    return { deleted: changes.map((c) => c.path) }
  })
}

function isMeetingNote(text: string): boolean {
  try {
    return parseFrontmatter(text).data.type === 'meeting'
  } catch {
    return false
  }
}

function safeYaml(text: string): unknown {
  try {
    return parseYaml(text)
  } catch {
    return null
  }
}
