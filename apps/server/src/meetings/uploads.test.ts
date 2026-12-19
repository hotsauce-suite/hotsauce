import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFrontmatter } from '@hotsauce/format'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { Change, CommitResult } from '../git/index.js'
import { LocalAudioStore, wavHeader } from './audio/index.js'
import { FakeRetranscriber } from './cleanup/retranscriber.js'
import { loadBuiltinTemplates } from './templates.js'
import { MAX_UPLOAD_BYTES, MeetingUploads, type MeetingUploadsOptions } from './uploads.js'

const ALICE: Principal = {
  userId: 'dev:alice@example.test',
  email: 'alice@example.test',
  name: 'Alice',
  handle: 'alice',
  isAdmin: false,
}

const BOB: Principal = {
  userId: 'dev:bob@example.test',
  email: 'bob@example.test',
  name: 'Bob',
  handle: 'bob',
  isAdmin: false,
}

function makeWav16kMono(seconds = 2): Buffer {
  const pcm = Buffer.alloc(seconds * 32_000, 0x11)
  return Buffer.concat([wavHeader(pcm.length), pcm])
}

class MemoryRepo {
  readonly files = new Map<string, string>()
  lastMessage = ''
  commits = 0
  conflictOnCreate = false

  async readFile(_space: string, path: string): Promise<{ content: string; blobOid: string }> {
    const content = this.files.get(path)
    if (content === undefined) throw new HotsauceError('not_found', path)
    return { content, blobOid: 'blob' }
  }

  async commit(
    _space: string,
    args: {
      changes: Change[]
      author: { name: string; email: string }
      message: string
      guards?: Array<{ path: string; blobOid: string | null }>
    },
  ): Promise<CommitResult> {
    if (this.conflictOnCreate) {
      this.conflictOnCreate = false
      const note = args.changes[0]?.path ?? ''
      this.files.set(note, 'Existing meeting')
    }
    for (const guard of args.guards ?? []) {
      const oid = this.files.has(guard.path) ? 'blob' : null
      if (oid !== guard.blobOid) throw new HotsauceError('conflict', 'File changed')
    }
    this.commits++
    for (const change of args.changes) this.files.set(change.path, String(change.content))
    this.lastMessage = args.message
    return { status: 'committed', oid: 'commit', blobOid: 'blob' }
  }
}

let dir: string
let repo: MemoryRepo
let audioStore: LocalAudioStore
let retranscriber: FakeRetranscriber
const general = loadBuiltinTemplates().find((t) => t.id === 'general')

function makeUploads(overrides: Partial<MeetingUploadsOptions> = {}): MeetingUploads {
  return new MeetingUploads({
    dataDir: dir,
    git: repo,
    afterCommit: async () => {},
    templates: {
      getTemplate: async () => {
        if (!general) throw new Error('missing general template')
        return general
      },
    },
    spaces: {
      visibleSpaces: async (p) => [
        { name: p.handle, kind: 'personal', label: 'Personal' },
        { name: 'team', kind: 'team', label: 'Team' },
      ],
    },
    audioStore,
    retranscriber,
    ffmpeg: { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
    now: () => new Date('2026-12-18T16:00:00Z'),
    log: () => {},
    ...overrides,
  })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hotsauce-uploads-'))
  repo = new MemoryRepo()
  audioStore = new LocalAudioStore(join(dir, 'audio'))
  retranscriber = new FakeRetranscriber({ speakers: 2 })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('MeetingUploads', () => {
  it('completes a chunked upload, writes a diarized meeting note, keeps audio when asked, and cleans temp files', async () => {
    const uploads = makeUploads({
      extractPcm: async (_inputPath, pcmPath) => {
        const pcm = Buffer.alloc(64_000, 0x22)
        await writeFile(pcmPath, pcm)
        return { bytes: pcm.length }
      },
    })

    const fakeMp4 = Buffer.alloc(1024, 0x55)
    const started = await uploads.start(ALICE, {
      filename: 'Customer_Discovery_Call.mp4',
      size: fakeMp4.length,
      keepAudio: true,
      tz: 'America/New_York',
    })

    await uploads.putChunk(ALICE, started.id, 0, fakeMp4.subarray(0, 400))
    await uploads.putChunk(ALICE, started.id, 1, fakeMp4.subarray(400))

    const saved = await uploads.complete(ALICE, started.id)
    expect(saved.space).toBe('alice')
    expect(saved.path).toBe('meetings/2026/12/2026-12-18-customer-discovery-call.md')
    // The first response can disappear after the note has already been committed.
    expect(await uploads.complete(ALICE, started.id)).toEqual(saved)
    await expect(uploads.complete(BOB, started.id)).rejects.toMatchObject({ code: 'forbidden' })
    expect(saved.transcriptPath).toBe(
      'meetings/2026/12/2026-12-18-customer-discovery-call.transcript.md',
    )

    const noteContent = repo.files.get(saved.path) ?? ''
    const fm = parseFrontmatter(noteContent).data
    expect(fm.type).toBe('meeting')
    expect(fm.title).toBe('Customer Discovery Call')
    expect(fm.duration_min).toBe(1)

    const transcript = repo.files.get(saved.transcriptPath) ?? ''
    expect(transcript).toContain('**Speaker 1:** their tidy sentence 1')
    expect(transcript).toContain('**Speaker 2:** their tidy sentence 2')

    // Deepgram retranscriber was called on the 'them' track so diarization runs.
    expect(retranscriber.calls).toHaveLength(1)
    expect(retranscriber.calls[0]?.track).toBe('them')

    // Kept audio pointer and WAV bytes exist.
    const pointerPath = `.hearth/meetings/audio/${String(fm.id)}.yaml`
    expect(repo.files.get(pointerPath)).toContain('them:')
    expect(repo.commits).toBe(1)

    // Temp upload directory is cleaned up.
    const remaining = await readdir(join(dir, 'meeting-uploads')).catch(() => [])
    expect(remaining).toEqual([])
  })

  it.each(['flac', 'aac'])('accepts a Voice recording with the %s extension', async (ext) => {
    const uploads = makeUploads()
    const upload = await uploads.start(ALICE, { filename: `voice.${ext}`, size: 100 })
    expect(upload.chunkSize).toBeGreaterThan(0)
    await uploads.abort(ALICE, upload.id)
  })

  it('refuses unsupported extensions, oversize files, wrong owners, out-of-order chunks, and unconfigured transcribers', async () => {
    const uploads = makeUploads()
    await expect(uploads.start(ALICE, { filename: 'notes.pdf', size: 100 })).rejects.toMatchObject({
      code: 'bad_request',
    })

    await expect(
      uploads.start(ALICE, { filename: 'huge.mp4', size: MAX_UPLOAD_BYTES + 1 }),
    ).rejects.toMatchObject({ code: 'bad_request', status: 413 })

    const started = await uploads.start(ALICE, { filename: 'call.wav', size: 100 })
    await expect(uploads.putChunk(BOB, started.id, 0, Buffer.alloc(100))).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(uploads.putChunk(ALICE, started.id, 1, Buffer.alloc(100))).rejects.toMatchObject({
      code: 'conflict',
    })

    await uploads.abort(ALICE, started.id)
    const afterAbort = await readdir(join(dir, 'meeting-uploads')).catch(() => [])
    expect(afterAbort).toEqual([])

    const unconfigured = makeUploads({ retranscriber: null })
    expect(unconfigured.available).toBe(false)
    await expect(
      unconfigured.start(ALICE, { filename: 'call.wav', size: 100 }),
    ).rejects.toMatchObject({ code: 'not_configured' })
  })

  it('rejects files with no audio track and cleans up temp files on failure', async () => {
    const uploads = makeUploads({
      extractPcm: async () => ({ bytes: 0 }),
    })
    const started = await uploads.start(ALICE, { filename: 'silent.mp4', size: 64 })
    await uploads.putChunk(ALICE, started.id, 0, Buffer.alloc(64))

    await expect(uploads.complete(ALICE, started.id)).rejects.toMatchObject({
      code: 'bad_request',
      message: expect.stringMatching(/no audio track/i),
    })

    const remaining = await readdir(join(dir, 'meeting-uploads')).catch(() => [])
    expect(remaining).toEqual([])
  })

  it('transcribes an existing WAV file from Files without modifying it and cleans up temp files', async () => {
    const uploads = makeUploads()
    const wavBytes = makeWav16kMono(2)

    const saved = await uploads.transcribeFile(
      ALICE,
      { space: 'team', id: '01J1234567890ABCDEFGHJKMNP', tz: 'UTC' },
      async (_principal, _space, _id) => ({
        file: { name: 'Board_Update.wav', size: wavBytes.length },
        size: wavBytes.length,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(wavBytes))
            controller.close()
          },
        }),
      }),
    )

    expect(saved.space).toBe('team')
    expect(saved.path).toBe('meetings/2026/12/2026-12-18-board-update.md')
    expect(repo.lastMessage).toBe('meetings: capture "Board Update"')
    const transcript = repo.files.get(saved.transcriptPath) ?? ''
    expect(transcript).toContain('**Speaker 1:**')
    expect(transcript).toContain('**Speaker 2:**')

    const remaining = await readdir(join(dir, 'meeting-uploads')).catch(() => [])
    expect(remaining).toEqual([])
  })

  it('deduplicates concurrent complete() calls, blocks abort() while transcribing, and rejects wrong-owner complete/abort', async () => {
    let extractCalls = 0
    const uploads = makeUploads({
      extractPcm: async (_inputPath, pcmPath) => {
        extractCalls++
        await new Promise((r) => setTimeout(r, 30))
        const pcm = Buffer.alloc(32_000, 0x11)
        await writeFile(pcmPath, pcm)
        return { bytes: pcm.length }
      },
    })
    const started = await uploads.start(ALICE, { filename: 'race.mp3', size: 128 })
    await expect(uploads.complete(ALICE, started.id)).rejects.toMatchObject({
      code: 'bad_request',
    })
    await uploads.putChunk(ALICE, started.id, 0, Buffer.alloc(128))
    await expect(uploads.abort(BOB, started.id)).rejects.toMatchObject({ code: 'forbidden' })

    const [a, b] = await Promise.all([
      uploads.complete(ALICE, started.id),
      uploads.complete(ALICE, started.id),
      expect(uploads.abort(ALICE, started.id)).rejects.toMatchObject({ code: 'conflict' }),
      expect(uploads.complete(BOB, started.id)).rejects.toMatchObject({ code: 'forbidden' }),
    ])
    expect(a).toEqual(b)
    expect(extractCalls).toBe(1)
    expect(retranscriber.calls).toHaveLength(1)
  })

  it('chooses new paths after a race and respects the requested template', async () => {
    const uploads = makeUploads({
      templates: {
        getTemplate: async (_principal, id) => {
          if (!general || id !== 'custom') throw new Error('unknown template')
          return { ...general, id }
        },
      },
      extractPcm: async (_input, pcm) => {
        await writeFile(pcm, Buffer.alloc(32_000))
        return { bytes: 32_000 }
      },
    })
    const input = { filename: 'call.wav', size: 2, template: 'custom' }
    await expect(uploads.start(ALICE, { ...input, template: 'missing' })).rejects.toThrow(
      /unknown template/,
    )
    const started = await uploads.start(ALICE, input)
    await uploads.putChunk(ALICE, started.id, 0, Buffer.alloc(2))
    repo.conflictOnCreate = true
    const saved = await uploads.complete(ALICE, started.id)
    expect(saved.path).toMatch(/-call-2\.md$/)
    expect(repo.files.get(saved.path.replace('-2.md', '.md'))).toBe('Existing meeting')
    expect(parseFrontmatter(repo.files.get(saved.path) ?? '').data.template).toBe('custom')
  })

  it('retries just the audio after a partial success and cleans its temporary PCM', async () => {
    const uploads = makeUploads({
      extractPcm: async (_input, pcm) => {
        await writeFile(pcm, Buffer.alloc(32_000))
        return { bytes: 32_000 }
      },
    })
    const started = await uploads.start(ALICE, { filename: 'call.mp3', size: 2, keepAudio: true })
    await uploads.putChunk(ALICE, started.id, 0, Buffer.alloc(2))
    vi.spyOn(audioStore, 'put').mockImplementationOnce(async (_key, body) => {
      body.destroy()
      throw new Error('store offline')
    })
    const saved = await uploads.complete(ALICE, started.id)
    expect(saved.audioFailed).toBe(true)
    const pointer = `.hearth/meetings/audio/${started.id}.yaml`
    expect(repo.files.has(pointer)).toBe(false)
    const retried = await uploads.complete(ALICE, started.id)
    expect(retried.path).toBe(saved.path)
    expect(retried.audioFailed).toBeUndefined()
    expect(retranscriber.calls).toHaveLength(1)
    expect(repo.files.get(pointer)).toContain(saved.path)
    expect(repo.files.size).toBe(4)
    expect(await readdir(join(dir, 'meeting-uploads'))).toEqual([])
  })

  it('drops a late audio retry when its note is deleted during the upload', async () => {
    const uploads = makeUploads({
      extractPcm: async (_input, pcm) => {
        await writeFile(pcm, Buffer.alloc(32_000))
        return { bytes: 32_000 }
      },
    })
    const { id } = await uploads.start(ALICE, { filename: 'late.mp3', size: 2, keepAudio: true })
    await uploads.putChunk(ALICE, id, 0, Buffer.alloc(2))
    const put = audioStore.put.bind(audioStore)
    const store = vi.spyOn(audioStore, 'put').mockImplementationOnce(async (_key, body) => {
      body.destroy()
      throw new Error('offline')
    })
    const saved = await uploads.complete(ALICE, id)
    expect(saved.audioFailed).toBe(true)
    store.mockImplementationOnce(async (key, body, bytes) => {
      await put(key, body, bytes)
      repo.files.delete(saved.path)
    })
    const retried = await uploads.complete(ALICE, id)
    expect(retried.audioFailed).toBe(true)
    await uploads.dropPendingAudio(saved.space, id)
    expect(repo.files.has(`.hearth/meetings/audio/${id}.yaml`)).toBe(false)
    expect(await audioStore.get(`meetings/alice/${id}/them.wav`)).toBeNull()
    expect(await readdir(join(dir, 'meeting-uploads'))).toEqual([])
  })

  it('reclaims abandoned uploads without another upload or server restart', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const uploads = makeUploads({ now: () => new Date() })
    try {
      await uploads.recover()
      const { id } = await uploads.start(ALICE, { filename: 'lost.mp3', size: 2 })
      const root = join(dir, 'meeting-uploads')
      const old = new Date(Date.now() - 3 * 60 * 60_000)
      await utimes(join(root, id), old, old)
      vi.advanceTimersByTime(60_000)
      await vi.waitFor(async () => expect(await readdir(root)).toEqual([]))
      uploads.close()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      uploads.close()
      vi.useRealTimers()
    }
  })

  it('rejects recordings exceeding the 4-hour PCM cap and sweeps orphaned temp dirs on recover()', async () => {
    const uploads = makeUploads({
      extractPcm: async (_inputPath, pcmPath) => {
        await writeFile(pcmPath, Buffer.alloc(16))
        return { bytes: 4 * 60 * 60 * 32_000 + 32_000 }
      },
    })
    const started = await uploads.start(ALICE, { filename: 'marathon.mp3', size: 64 })
    await uploads.putChunk(ALICE, started.id, 0, Buffer.alloc(64))
    await expect(uploads.complete(ALICE, started.id)).rejects.toMatchObject({
      code: 'bad_request',
      message: expect.stringMatching(/4 hours/i),
    })

    // Orphan temp dir with no meta.json (simulating a killed transcribeFile run) is cleaned by recover().
    const orphanDir = join(dir, 'meeting-uploads', '01J1234567890ABCDEFGHJKMNP')
    await import('node:fs/promises').then((fs) => fs.mkdir(orphanDir, { recursive: true }))
    expect(await uploads.recover()).toBe(1)
    uploads.close()
    const after = await readdir(join(dir, 'meeting-uploads')).catch(() => [])
    expect(after).toEqual([])
  })
})
