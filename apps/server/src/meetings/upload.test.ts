import { describe, expect, it } from 'vitest'
import { HotsauceError } from '../errors.js'
import { wavHeader } from './audio/wav'
import { FakeRetranscriber } from './cleanup/retranscriber'
import {
  defaultTitleFromFilename,
  isSupportedMediaFilename,
  uploadMeetingRecording,
} from './upload'

function makeStandardWav(seconds = 2): Uint8Array {
  const pcmBytes = seconds * 32_000
  const header = wavHeader(pcmBytes)
  const out = new Uint8Array(header.byteLength + pcmBytes)
  out.set(header, 0)
  return out
}

const PRINCIPAL = {
  userId: 'u1',
  email: 'morgan@example.test',
  name: 'Morgan',
  handle: 'morgan',
  isAdmin: true,
}
const AUTHOR = { name: 'Morgan', email: 'morgan@example.test' }

describe('meeting audio/video upload', () => {
  it('recognizes supported audio/video formats and cleans default titles', () => {
    expect(isSupportedMediaFilename('coffee_chat-2026.m4a')).toBe(true)
    expect(isSupportedMediaFilename('zoom-call.mp4')).toBe(true)
    expect(isSupportedMediaFilename('notes.pdf', 'application/pdf')).toBe(false)
    expect(defaultTitleFromFilename('coffee_chat-with_rajiv.m4a')).toBe('coffee chat with rajiv')
  })

  it('transcribes a WAV upload with speaker labels, keeps audio, commits files, and runs enhance', async () => {
    const orphan = 'meetings/2026/12/2026-12-18-founder-sync.transcript.md'
    const committed = new Map<string, string>([[orphan, 'Other transcript']])
    const storedAudio = new Map<string, number>()
    let enhancedPath = ''
    const result = await uploadMeetingRecording(
      {
        git: {
          readFile: async (_space, path) => {
            const content = committed.get(path)
            if (content === undefined) throw new HotsauceError('not_found', path)
            return { content, blobOid: 'b', headOid: 'h' }
          },
          commit: async (_space, req) => {
            expect(req.guards).toEqual(req.changes.map(({ path }) => ({ path, blobOid: null })))
            for (const f of req.changes) {
              if ('content' in f && typeof f.content === 'string') committed.set(f.path, f.content)
            }
            return { status: 'committed', oid: 'oid-1', blobOid: 'b1' }
          },
        },
        spaces: {
          visibleSpaces: async () => [
            { name: 'personal-morgan', kind: 'personal', label: 'Personal' },
            { name: 'team', kind: 'team', label: 'Team' },
          ],
        },
        templates: {
          getTemplate: async () => ({
            id: 'general',
            name: 'General',
            description: 'General meeting notes',
            preamble: '',
            sections: [
              { heading: '## Summary', title: 'Summary', instructions: '' },
              { heading: '## Action items', title: 'Action items', instructions: '' },
            ],
            source: 'builtin',
          }),
        },
        retranscriber: new FakeRetranscriber({ speakers: 2 }),
        audioStore: {
          kind: 'local',
          put: async (key, _body, size) => {
            storedAudio.set(key, size)
          },
          get: async () => null,
          delete: async () => {},
        },
        ffmpegPath: 'ffmpeg',
        afterCommit: async () => {},
        enhance: async ({ path }) => {
          enhancedPath = path
          return true
        },
        now: () => new Date('2026-12-18T18:00:00Z'),
      },
      PRINCIPAL,
      AUTHOR,
      {
        filename: 'founder_sync.wav',
        bytes: makeStandardWav(2),
        space: 'team',
        tz: 'America/Los_Angeles',
      },
    )

    expect(committed.get(orphan)).toBe('Other transcript')
    expect(result.path).toMatch(/founder-sync-2\.md$/)
    expect(result.space).toBe('team')
    expect(result.enhanced).toBe(true)
    expect(enhancedPath).toBe(result.path)
    expect(committed.get(result.transcriptPath)).toContain('Speaker 1')
    expect(committed.get(result.transcriptPath)).toContain('Speaker 2')
    expect(storedAudio.size).toBe(1)
  })
})
