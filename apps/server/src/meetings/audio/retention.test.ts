import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import fc from 'fast-check'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { KeptAudioRetention, keptAudioKeysToDelete, recordedAt } from './retention.js'
import type { AudioStore } from './types.js'

// The retention job deletes from a store that also holds Briefcast episodes, Files, Clips and
// (on R2) backups. Only kept meeting audio of the pointer's own space and recording may go.

const ID = '01JA2Z8Q4M7V3K9R5T1XWYB6CD'
const OTHER = '01JA2Z8Q4M7V3K9R5T1XWYB6CE'
const PATH = `.hearth/meetings/audio/${ID}.yaml`

function pointer(fields: {
  id?: string
  store?: string
  me?: string | null
  them?: string | null
  meetingId?: string
}): string {
  const tracks: Record<string, unknown> = {}
  const me = fields.me === undefined ? `meetings/alice/${ID}/me.wav` : fields.me
  const them = fields.them === undefined ? `meetings/alice/${ID}/them.wav` : fields.them
  if (me !== null) tracks.me = { key: me, bytes: 10, seconds: 1 }
  if (them !== null) tracks.them = { key: them, bytes: 10, seconds: 1 }
  return stringify({
    id: fields.id ?? ID,
    ...(fields.meetingId ? { meetingId: fields.meetingId } : {}),
    note: 'meetings/2026/01/kickoff.md',
    store: fields.store ?? 'local',
    tracks,
  })
}

describe('keptAudioKeysToDelete', () => {
  it('returns both tracks of the pointer’s own recording', () => {
    expect(keptAudioKeysToDelete('alice', PATH, pointer({}), 'local')).toEqual([
      `meetings/alice/${ID}/me.wav`,
      `meetings/alice/${ID}/them.wav`,
    ])
    expect(keptAudioKeysToDelete('alice', PATH, pointer({ me: null }), 'local')).toEqual([
      `meetings/alice/${ID}/them.wav`,
    ])
    // A continued recording's pointer names its parent; its own audio still goes.
    expect(
      keptAudioKeysToDelete('alice', PATH, pointer({ meetingId: OTHER, them: null }), 'local'),
    ).toEqual([`meetings/alice/${ID}/me.wav`])
  })

  it('never returns a key that isn’t this space’s kept meeting audio', () => {
    const foreign = [
      `meetings/bob/${ID}/me.wav`, // another space's audio
      `meetings/alice/${OTHER}/me.wav`, // another recording
      `meetings/alice/${ID}/them.wav`, // the other track's name under "me"
      `meetings/alice/${ID}/me.mp3`,
      `meetings/alice/${ID}/me.wav.tmp`,
      `meetings/alice/${ID}/../${OTHER}/me.wav`,
      `meetings/alice/../bob/${ID}/me.wav`,
      `/meetings/alice/${ID}/me.wav`,
      `meetings//alice/${ID}/me.wav`,
      `meetings/alice/${ID.toLowerCase()}/me.wav`,
      `briefcast/alice/2026-11-12.mp3`,
      `clips/${ID}/screen.webm`,
      `files/alice/${ID}`,
      `backups/office.example/2026-12-01.tar.gz.enc`,
      `kept-audio/meetings/alice/${ID}/me.wav`,
      '',
    ]
    for (const key of foreign) {
      expect(
        keptAudioKeysToDelete('alice', PATH, pointer({ me: key, them: null }), 'local'),
      ).toEqual([])
    }
  })

  it('ignores a pointer for another recording, in another store, or that isn’t one at all', () => {
    // The file name and the id inside must agree.
    expect(keptAudioKeysToDelete('alice', PATH, pointer({ id: OTHER }), 'local')).toEqual([])
    // Audio in R2 isn't reachable from a local store (and the other way round).
    expect(keptAudioKeysToDelete('alice', PATH, pointer({ store: 'r2' }), 'local')).toEqual([])
    expect(keptAudioKeysToDelete('alice', PATH, pointer({}), 'r2')).toEqual([])
    for (const bad of ['', 'not: [yaml', 'id: 1', '- a\n- b', 'tracks: nope']) {
      expect(keptAudioKeysToDelete('alice', PATH, bad, 'local')).toEqual([])
    }
  })

  it('only reads pointers at their own path', () => {
    for (const path of [
      `.hearth/meetings/audio/${ID}.yml`,
      `.hearth/meetings/audio/${ID.toLowerCase()}.yaml`,
      `.hearth/meetings/audio/sub/${ID}.yaml`,
      `.trash/2026-01-01/.hearth/meetings/audio/${ID}.yaml`,
      `meetings/2026/01/${ID}.yaml`,
      `.hearth/meetings/audio/${ID}.yaml.bak`,
      `.hearth/meetings/audio/notes.yaml`,
    ]) {
      expect(keptAudioKeysToDelete('alice', path, pointer({}), 'local')).toEqual([])
    }
  })

  it('never returns a key outside the space’s own kept audio, whatever the pointer says', () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        fc.constantFrom('alice', 'team', 'bob'),
        (a, b, space) => {
          const keys = keptAudioKeysToDelete(space, PATH, pointer({ me: a, them: b }), 'local')
          for (const key of keys) {
            expect([
              `meetings/${space}/${ID}/me.wav`,
              `meetings/${space}/${ID}/them.wav`,
            ]).toContain(key)
          }
        },
      ),
    )
  })
})

describe('recordedAt', () => {
  it('reads the recording time from the meeting id in the pointer’s name', () => {
    const at = Date.parse('2026-09-01T10:00:00Z')
    expect(recordedAt(`.hearth/meetings/audio/${ulid(at)}.yaml`)).toBe(at)
    expect(recordedAt('.hearth/meetings/audio/readme.yaml')).toBeNull()
    expect(recordedAt(`docs/${ulid(at)}.yaml`)).toBeNull()
  })
})

describe('KeptAudioRetention', () => {
  const DAY = 86_400_000
  const NOW = Date.parse('2026-12-28T12:00:00Z')
  let dataDir: string
  let logs: string[]
  /** Pointers in one space, `alice`, by path. */
  let pointers: Map<string, string>

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'kept-audio-retention-'))
    logs = []
    pointers = new Map()
    // The job has been running here for a month: its first-run grace period is over.
    await writeFile(
      path.join(dataDir, 'kept-audio-retention.json'),
      JSON.stringify({ firstRunAt: new Date(NOW - 30 * DAY).toISOString(), done: {} }),
    )
  })
  afterEach(() => rm(dataDir, { recursive: true, force: true }))

  const git = {
    listTree: async () =>
      [...pointers.keys()].map((p) => ({ type: 'file', path: p, name: path.basename(p) })),
    readFile: async (_space: string, p: string) => ({ content: pointers.get(p) ?? '' }),
  } as unknown as ConstructorParameters<typeof KeptAudioRetention>[0]['git']

  /** An old recording in `alice` whose pointer says its audio is in `store`. */
  function old(store: 'local' | 'r2', daysAgo = 200) {
    const id = ulid(NOW - daysAgo * DAY)
    const keys = [`meetings/alice/${id}/me.wav`, `meetings/alice/${id}/them.wav`]
    pointers.set(
      `.hearth/meetings/audio/${id}.yaml`,
      stringify({
        id,
        note: 'meetings/x.md',
        store,
        tracks: {
          me: { key: keys[0], bytes: 1, seconds: 1 },
          them: { key: keys[1], bytes: 1, seconds: 1 },
        },
      }),
    )
    return { id, keys }
  }

  function fakeStore(kind: 'local' | 'r2', failFirst = 0) {
    const deleted: string[] = []
    let failures = failFirst
    const store: AudioStore = {
      kind,
      put: async () => {},
      get: async () => null,
      delete: async (key) => {
        if (failures > 0) {
          failures--
          throw new Error('store unavailable')
        }
        deleted.push(key)
      },
    }
    return { store, deleted }
  }

  const job = (store: AudioStore | null, days = 90) =>
    new KeptAudioRetention({
      git,
      spaces: () => ['alice'],
      store,
      days,
      dataDir,
      now: () => new Date(NOW),
      log: (m) => logs.push(m),
    })

  it('deletes audio a pointer keeps locally after the server moved to R2, from the volume', async () => {
    const { id, keys } = old('local')
    for (const key of keys) {
      const file = path.join(dataDir, 'kept-audio', key)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, 'RIFF')
    }
    const r2 = fakeStore('r2')
    const retention = job(r2.store)
    expect(await retention.run()).toEqual({ recordings: 1, files: 2, failed: 0 })
    for (const key of keys) expect(existsSync(path.join(dataDir, 'kept-audio', key))).toBe(false)
    expect(r2.deleted).toEqual([])
    expect((await retention.status('alice', id)).removed).not.toBeNull()
  })

  it('never marks done audio it couldn’t reach: R2 audio on a server that keeps audio locally', async () => {
    const { id } = old('r2')
    const local = fakeStore('local')
    const retention = job(local.store)
    expect(await retention.run()).toEqual({ recordings: 0, files: 0, failed: 1 })
    expect(local.deleted).toEqual([])
    expect((await retention.status('alice', id)).removed).toBeNull()
    expect(logs.join('\n')).toMatch(
      /skipped alice\/\.hearth\/meetings\/audio\/.*can’t reach|can't reach/,
    )
  })

  it('logs and skips a pointer it can’t parse, without marking it done', async () => {
    const id = ulid(NOW - 200 * DAY)
    pointers.set(`.hearth/meetings/audio/${id}.yaml`, 'id: [unclosed\n')
    const retention = job(fakeStore('local').store)
    expect(await retention.run()).toEqual({ recordings: 0, files: 0, failed: 1 })
    expect((await retention.status('alice', id)).removed).toBeNull()
    expect(logs.some((l) => l.includes('skipped'))).toBe(true)
  })

  it('tries a failed delete again on the next run', async () => {
    const { id, keys } = old('local')
    const flaky = fakeStore('local', 1)
    const retention = job(flaky.store)
    expect(await retention.run()).toMatchObject({ recordings: 0, failed: 1 })
    expect((await retention.status('alice', id)).removed).toBeNull()
    expect(await retention.run()).toEqual({ recordings: 1, files: 2, failed: 0 })
    expect(flaky.deleted).toEqual(keys)
  })

  it('remembers what it removed across a restart, and still says so if the setting changes', async () => {
    const { id } = old('local')
    const first = fakeStore('local')
    expect(await job(first.store).run()).toMatchObject({ recordings: 1 })
    // A new process with the same volume: nothing to do again.
    const again = fakeStore('local')
    expect(await job(again.store).run()).toEqual({ recordings: 0, files: 0, failed: 0 })
    expect(again.deleted).toEqual([])
    // Raised, or set to keep audio forever: what was removed still shows as removed.
    expect((await job(again.store, 365).status('alice', id)).removed).toMatchObject({
      afterDays: 90,
    })
    expect((await job(again.store, 0).status('alice', id)).removed).toMatchObject({
      afterDays: 90,
    })
  })
})
