import fc from 'fast-check'
import { ulid } from 'ulid'
import { describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { keptAudioKeysToDelete, recordedAt } from './retention.js'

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
