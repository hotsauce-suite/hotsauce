import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HotsauceError } from '../../errors.js'
import { FakeLLM } from '../llm/fake.js'
import type { TranscriptSegment } from '../transcriber/types.js'
import { type CleanupJob, TranscriptCleanup } from './cleanup.js'
import { FakeRetranscriber, type MeetingRetranscriber } from './retranscriber.js'

const PATH = 'meetings/2026/11/2026-11-12-sync.transcript.md'
const LIVE = [
  '# Sync: transcript',
  '',
  '[00:00:00] **Me:** we met pria at acme bio lab',
  '[00:00:02] **Them:** great to meet you all today',
  '',
].join('\n')

/** Just enough of GitStore: one file, a blob id per content, `unchanged` refused when stale. */
class OneFileGit {
  content: string | null = LIVE
  version = 1
  commits: Array<{ content: string; message: string }> = []
  async readFile(_space: string, _path: string) {
    if (this.content === null) throw new HotsauceError('not_found', 'gone')
    return { content: this.content, blobOid: String(this.version).padStart(40, '0') }
  }
  async commit(
    _space: string,
    args: {
      changes: Array<{ path: string; content: string }>
      message: string
      unchanged?: { blobOid: string }
    },
  ) {
    if (args.unchanged && args.unchanged.blobOid !== String(this.version).padStart(40, '0')) {
      throw new HotsauceError('conflict', 'changed')
    }
    this.content = args.changes[0]?.content ?? ''
    this.version++
    this.commits.push({ content: this.content, message: args.message })
    return { status: 'committed' as const, oid: 'x', blobOid: 'y' }
  }
}

let dir: string
let git: OneFileGit
let logs: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hotsauce-cleanup-'))
  await writeFile(join(dir, 'me.pcm'), new Uint8Array(64_000))
  await writeFile(join(dir, 'them.pcm'), new Uint8Array(64_000))
  git = new OneFileGit()
  logs = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

function cleanup(opts: { retranscriber?: MeetingRetranscriber | null; llm?: FakeLLM | null }) {
  return new TranscriptCleanup({
    git: git as never,
    afterCommit: async () => {},
    retranscriber: opts.retranscriber ?? null,
    llm: opts.llm ?? null,
    model: 'claude-haiku-5-5',
    log: (m) => logs.push(m),
  })
}

function job(withAudio: boolean): CleanupJob {
  return {
    id: 'm1',
    space: 'alice',
    title: 'Sync',
    transcriptPath: PATH,
    author: { name: 'Alice', email: 'alice@example.test' },
    vocabulary: ['Priya Shah', 'Priya', 'AcmeBioLab'],
    ...(withAudio
      ? {
          audio: {
            me: { file: join(dir, 'me.pcm'), bytes: 64_000 },
            them: { file: join(dir, 'them.pcm'), bytes: 64_000 },
          },
        }
      : {}),
  }
}

/** Seconds of audio sent to the speech service, per track. */
function sentSeconds(fake: FakeRetranscriber): Record<'me' | 'them', number> {
  const out = { me: 0, them: 0 }
  for (const call of fake.calls) out[call.track] += call.bytes / 32_000
  return out
}

const fixes = new FakeLLM(() =>
  JSON.stringify([
    { line: 0, from: 'pria', to: 'Priya' },
    { line: 0, from: 'acme bio lab', to: 'AcmeBioLab' },
  ]),
)

describe('TranscriptCleanup', () => {
  it('re-transcribes the call’s kept audio, keeps the mic’s live lines, and commits as the owner', async () => {
    const fake = new FakeRetranscriber({ speakers: 2 })
    const c = cleanup({ retranscriber: fake, llm: fixes })
    expect(await c.start(job(true))).toBe('retranscribed')
    expect(git.commits).toHaveLength(1)
    expect(git.commits[0]?.message).toBe('meetings: clean up transcript of "Sync"')
    expect(git.content).toContain('[00:00:01] **Speaker 2:** their tidy sentence 2')
    expect(git.content).toContain('[00:00:00] **Me:** we met pria at acme bio lab')
    expect(git.content).not.toContain('my clean words')
    expect(git.content).not.toContain('great to meet you all today')
    // Only the call's track went to the speech service: 2 s of the meeting's 4 s of audio.
    expect(fake.calls.map((c) => c.track)).toEqual(['them'])
    expect(sentSeconds(fake)).toEqual({ me: 0, them: 2 })
  })

  it('merges the kept mic lines with the call’s new lines in time order', async () => {
    git.content = [
      '# Sync: transcript',
      '',
      '[00:00:00] **Them:** hello there',
      '[00:00:01] **Me:** hi everyone thanks for joining',
      '[00:00:03] **Me:** shall we start with the numbers',
      '[00:00:04] **Them:** sure',
      '',
    ].join('\n')
    await writeFile(join(dir, 'them.pcm'), new Uint8Array(32_000 * 5))
    const fake = new FakeRetranscriber({ speakers: 2 })
    const withCall = {
      ...job(true),
      audio: {
        me: { file: join(dir, 'me.pcm'), bytes: 64_000 },
        them: { file: join(dir, 'them.pcm'), bytes: 32_000 * 5 },
      },
    }
    expect(await cleanup({ retranscriber: fake }).start(withCall)).toBe('retranscribed')
    expect(git.content).toBe(
      [
        '# Sync: transcript',
        '',
        '[00:00:00] **Speaker 1:** their tidy sentence 1',
        '[00:00:01] **Speaker 2:** their tidy sentence 2',
        '[00:00:01] **Me:** hi everyone thanks for joining',
        '[00:00:02] **Speaker 1:** their tidy sentence 3',
        '[00:00:03] **Speaker 2:** their tidy sentence 4',
        '[00:00:03] **Me:** shall we start with the numbers',
        '[00:00:04] **Speaker 1:** their tidy sentence 5',
        '',
      ].join('\n'),
    )
    expect(sentSeconds(fake)).toEqual({ me: 0, them: 5 })
  })

  it('re-transcribes the mic too when its live transcript is missing or had a gap, or there is no call', async () => {
    // Live transcription of the mic had a gap (a drop, an overflow, a restart): both tracks.
    let fake = new FakeRetranscriber({ speakers: 2 })
    expect(await cleanup({ retranscriber: fake }).start({ ...job(true), liveGaps: ['me'] })).toBe(
      'retranscribed',
    )
    expect(fake.calls.map((c) => c.track).sort()).toEqual(['me', 'them'])
    expect(sentSeconds(fake)).toEqual({ me: 2, them: 2 })
    expect(git.content).toContain('[00:00:00] **Me:** my clean words 1')

    // The live transcript has nothing from the mic though the mic recorded audio.
    git = new OneFileGit()
    git.content = '# Sync: transcript\n\n[00:00:02] **Them:** great to meet you all today\n'
    fake = new FakeRetranscriber({ speakers: 2 })
    expect(await cleanup({ retranscriber: fake }).start(job(true))).toBe('retranscribed')
    expect(fake.calls.map((c) => c.track).sort()).toEqual(['me', 'them'])
    expect(git.content).toContain('**Me:** my clean words 1')

    // No call audio (an in-person meeting): the mic is the whole room, so it is sent.
    git = new OneFileGit()
    fake = new FakeRetranscriber()
    const micOnly = { ...job(true), audio: { me: { file: join(dir, 'me.pcm'), bytes: 64_000 } } }
    expect(await cleanup({ retranscriber: fake }).start(micOnly)).toBe('retranscribed')
    expect(fake.calls.map((c) => c.track)).toEqual(['me'])
  })

  it('a gap on the call’s side alone still keeps the mic’s live lines', async () => {
    const fake = new FakeRetranscriber({ speakers: 2 })
    expect(await cleanup({ retranscriber: fake }).start({ ...job(true), liveGaps: ['them'] })).toBe(
      'retranscribed',
    )
    expect(fake.calls.map((c) => c.track)).toEqual(['them'])
  })

  it('sends the mic too when the call track was silent', async () => {
    // Nothing heard from the call live, and nothing on a second listen either.
    git.content = '# Sync: transcript\n\n[00:00:00] **Me:** we met pria at acme bio lab\n'
    const silent: MeetingRetranscriber & { calls: string[] } = {
      calls: [],
      async transcribe(input) {
        this.calls.push(input.track)
        return input.track === 'them'
          ? []
          : [
              {
                track: 'me',
                speaker: 'Me',
                at: 0,
                durationMs: 1_000,
                text: 'we met Priya at AcmeBioLab',
                final: true,
              },
            ]
      },
    }
    expect(await cleanup({ retranscriber: silent }).start(job(true))).toBe('retranscribed')
    expect(silent.calls).toEqual(['them', 'me'])
    expect(git.content).toContain('**Me:** we met Priya at AcmeBioLab')

    // Silent live, but the second listen hears the call: the mic's live lines stay.
    git = new OneFileGit()
    git.content = '# Sync: transcript\n\n[00:00:00] **Me:** we met pria at acme bio lab\n'
    const fake = new FakeRetranscriber({ speakers: 2 })
    expect(await cleanup({ retranscriber: fake }).start(job(true))).toBe('retranscribed')
    expect(fake.calls.map((c) => c.track)).toEqual(['them'])
    expect(git.content).toContain('**Me:** we met pria at acme bio lab')
  })

  it('keeps the mic lines’ milliseconds, so a line said later stays later', async () => {
    // Them at 12.3 s and Me at 12.8 s print as the same second; order comes from the ms.
    const oneLine: MeetingRetranscriber = {
      async transcribe(input) {
        return [
          {
            track: input.track,
            speaker: 'Speaker 1',
            at: 12_300,
            durationMs: 400,
            text: 'over to you',
            final: true,
          },
        ]
      },
    }
    git.content = [
      '# Sync: transcript',
      '',
      '[00:00:12] **Me:** thanks I will take it from here',
      '[00:00:12] **Them:** over to you',
      '',
    ].join('\n')
    const liveMine: TranscriptSegment[] = [
      {
        track: 'me',
        speaker: 'Me',
        at: 12_800,
        durationMs: 1_500,
        text: 'thanks I will take it from here',
        final: true,
      },
    ]
    expect(await cleanup({ retranscriber: oneLine }).start({ ...job(true), liveMine })).toBe(
      'retranscribed',
    )
    expect(git.content).toBe(
      [
        '# Sync: transcript',
        '',
        '[00:00:12] **Speaker 1:** over to you',
        '[00:00:12] **Me:** thanks I will take it from here',
        '',
      ].join('\n'),
    )
  })

  it('falls back to the spelling pass without kept audio, or when re-transcribing fails', async () => {
    expect(await cleanup({ llm: fixes }).start(job(false))).toBe('spelling')
    expect(git.content).toContain('**Me:** we met Priya at AcmeBioLab')
    expect(git.content).toContain('**Them:** great to meet you all today')

    git = new OneFileGit()
    const failing = new FakeRetranscriber({ fail: true })
    expect(await cleanup({ retranscriber: failing, llm: fixes }).start(job(true))).toBe('spelling')
    expect(logs.join('\n')).toMatch(/re-transcribing kept audio failed/)
  })

  it('keeps the live transcript when the re-transcription hears much less', async () => {
    const quiet: MeetingRetranscriber = {
      async transcribe(input) {
        const seg: TranscriptSegment = {
          track: input.track,
          speaker: 'Me',
          at: 0,
          durationMs: 1,
          text: 'hm',
          final: true,
        }
        return input.track === 'me' ? [seg] : []
      },
    }
    expect(await cleanup({ retranscriber: quiet }).start(job(true))).toBe('unchanged')
    expect(git.commits).toHaveLength(0)
  })

  it('drops its result when the transcript changed since the save', async () => {
    const llm = new FakeLLM(async () => {
      // The member renames a speaker while Claude is still reading.
      git.content = LIVE.replace('**Them:**', '**Dana Lee:**')
      git.version++
      return JSON.stringify([{ line: 0, from: 'pria', to: 'Priya' }])
    })
    expect(await cleanup({ llm }).start(job(false))).toBe('skipped')
    expect(git.content).toContain('**Dana Lee:**')
    expect(git.content).toContain('pria')
  })

  it('does nothing without a word list, and never throws', async () => {
    const c = cleanup({ llm: fixes })
    expect(await c.start({ ...job(false), vocabulary: [] })).toBe('unchanged')
    git.content = null
    expect(await c.start(job(false))).toBe('skipped')
    expect(git.commits).toHaveLength(0)
  })

  it('settled waits for the cleanup, and past its limit stops it so nothing is committed', async () => {
    let release: () => void = () => {}
    const slow: MeetingRetranscriber = {
      transcribe: (input) =>
        new Promise((resolve, reject) => {
          release = () => resolve([])
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    }
    const c = cleanup({ retranscriber: slow, llm: fixes })
    const done = c.start(job(true))
    expect(c.running('m1')).toBe(true)
    await c.settled('m1', 20)
    expect(await done).toBe('skipped')
    expect(c.running('m1')).toBe(false)
    expect(git.commits).toHaveLength(0)
    expect(logs.join('\n')).toMatch(/took too long/)
    release()

    // A cleanup that finishes in time is simply awaited.
    const quick = cleanup({ llm: fixes })
    const pending = quick.start(job(false))
    await quick.settled('m1', 5_000)
    expect(await pending).toBe('spelling')
    await quick.settled('nothing-running')
  })

  it('once committing, settled waits for the commit instead of stopping it', async () => {
    let finish: () => void = () => {}
    const slowGit = new OneFileGit()
    const commit = slowGit.commit.bind(slowGit)
    slowGit.commit = (async (space: string, args: Parameters<OneFileGit['commit']>[1]) => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return commit(space, args)
    }) as OneFileGit['commit']
    git = slowGit
    const c = cleanup({ llm: fixes })
    const done = c.start(job(false))
    await new Promise((r) => setTimeout(r, 20))
    const waiting = c.settled('m1', 10)
    setTimeout(() => finish(), 50)
    await waiting
    // settled returned only after the commit landed.
    expect(slowGit.commits).toHaveLength(1)
    expect(await done).toBe('spelling')
  })

  it('abort stops a deleted meeting’s cleanup before it commits', async () => {
    const llm = new FakeLLM(async () => {
      await new Promise((r) => setTimeout(r, 30))
      return JSON.stringify([{ line: 0, from: 'pria', to: 'Priya' }])
    })
    const c = cleanup({ llm })
    const done = c.start(job(false))
    c.abort('m1')
    expect(await done).toBe('skipped')
    expect(git.commits).toHaveLength(0)
  })

  it('keeps the live transcript when one side comes back nearly empty', async () => {
    const oneSided: MeetingRetranscriber = {
      async transcribe(input) {
        return input.track === 'me'
          ? [
              {
                track: 'me',
                speaker: 'Me',
                at: 0,
                durationMs: 1,
                text: 'we met Priya at AcmeBioLab and lots more words here',
                final: true,
              },
            ]
          : []
      },
    }
    expect(await cleanup({ retranscriber: oneSided }).start(job(true))).toBe('unchanged')
    expect(logs.join('\n')).toMatch(/heard much less on them/)
  })
})
