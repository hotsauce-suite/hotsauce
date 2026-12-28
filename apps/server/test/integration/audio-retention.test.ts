import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Kept meeting audio older than MEETING_AUDIO_RETENTION_DAYS (by recording date, from the meeting
// id) is deleted by a daily job; the note, transcript and pointer stay, and nothing else in the
// store is touched. Audio is in the local store (DATA_DIR/kept-audio); time is a fake clock.
//
// The same suite runs against every host adapter this environment can reach, as hosts.test.ts
// does: LocalHost always; Forgejo with FORGEJO_URL + FORGEJO_TOKEN (scripts/forgejo-init.sh);
// GitHub only with GITHUB_TOKEN + GITHUB_TEST_ORG. Each test's member has a personal space of
// its own, so runs against a real host never share a repo.

interface HostCase {
  name: string
  env: (root: string) => Record<string, string>
}

const hostCases: HostCase[] = [
  { name: 'local', env: (root) => ({ HOST_KIND: 'local', LOCAL_HOST_DIR: join(root, 'remotes') }) },
]
const { FORGEJO_URL, FORGEJO_TOKEN, GITHUB_TOKEN, GITHUB_TEST_ORG } = process.env
if (FORGEJO_URL && FORGEJO_TOKEN) {
  hostCases.push({
    name: 'forgejo',
    env: () => ({
      HOST_KIND: 'forgejo',
      FORGEJO_URL,
      FORGEJO_TOKEN,
      FORGEJO_ORG: process.env.FORGEJO_ORG ?? 'hotsauce-test',
    }),
  })
}
if (GITHUB_TOKEN && GITHUB_TEST_ORG) {
  hostCases.push({
    name: 'github',
    env: () => ({ HOST_KIND: 'github', GITHUB_TOKEN, GITHUB_ORG: GITHUB_TEST_ORG }),
  })
}

const runId = ulid().toLowerCase().slice(-10)
let counter = 0
const DAY = 86_400_000
const NOW = Date.parse('2026-12-28T12:00:00Z')

describe.each(hostCases)('kept meeting audio is deleted after 90 days: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let space: string
  let email: string
  let now: number

  /**
   * A server with MEETING_AUDIO_RETENTION_DAYS=`days`. Unless `firstRun` is set, the job has
   * been running on it for a month, so its first-run grace period is over.
   */
  async function setUp(days?: string, opts: { firstRun?: boolean } = {}) {
    root = await makeTempDir('hotsauce-audio-retention-')
    now = NOW
    if (!opts.firstRun) {
      await mkdir(join(root, 'data'), { recursive: true })
      await writeFile(
        join(root, 'data', 'kept-audio-retention.json'),
        JSON.stringify({ firstRunAt: new Date(NOW - 30 * DAY).toISOString(), done: {} }),
      )
    }
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      AUDIO_STORE: 'local',
      ...(days !== undefined ? { MEETING_AUDIO_RETENTION_DAYS: days } : {}),
      ...host.env(root),
    })
    services = createServices(config, { keptAudioNow: () => new Date(now) })
    await services.spaces.ensureTeamSpace()
    app = createApp(services)
    space = `a${runId}${counter++}`
    email = `${space}@example.test`
    expect((await call('GET', '/api/me')).status).toBe(200)
  }

  afterEach(async () => {
    await services.keptAudioRetention.close()
    if (host.name !== 'local') await services.host.deleteRepo(space).catch(() => {})
    services.index.close()
    services.dictation.store.close()
    await removeDir(root)
  })

  async function call(method: string, url: string, json?: unknown): Promise<Response> {
    const headers: Record<string, string> = { 'x-hearth-dev-user': email }
    if (json !== undefined) headers['content-type'] = 'application/json'
    return app.request(url, {
      method,
      headers,
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    })
  }

  async function put(path: string, content: string, inSpace = space) {
    const res = await call('PUT', `/api/spaces/${inSpace}/file`, { path, content })
    expect(res.status, await res.clone().text()).toBe(200)
  }

  const stored = (key: string) => join(root, 'data', 'kept-audio', key)
  async function storeBytes(key: string) {
    await mkdir(dirname(stored(key)), { recursive: true })
    await writeFile(stored(key), 'RIFF....WAVE')
  }

  /** A meeting recorded `daysAgo` days ago with both tracks kept; `bytes: false` leaves the store empty. */
  async function recording(daysAgo: number, opts: { bytes?: boolean; space?: string } = {}) {
    const where = opts.space ?? space
    const id = ulid(NOW - daysAgo * DAY)
    const note = `meetings/2026/${id}.md`
    await put(
      note,
      `---\ntype: meeting\nid: ${id}\ntitle: Call ${id}\n---\n# Call\n\nNotes\n`,
      where,
    )
    const keys = {
      me: `meetings/${where}/${id}/me.wav`,
      them: `meetings/${where}/${id}/them.wav`,
    }
    await put(
      `.hearth/meetings/audio/${id}.yaml`,
      stringify({
        id,
        note,
        store: 'local',
        tracks: {
          me: { key: keys.me, bytes: 12, seconds: 1 },
          them: { key: keys.them, bytes: 12, seconds: 1 },
        },
      }),
      where,
    )
    if (opts.bytes !== false) {
      await storeBytes(keys.me)
      await storeBytes(keys.them)
    }
    return { id, note, keys }
  }

  // biome-ignore lint/suspicious/noExplicitAny: shape checked by the assertions
  const status = async (id: string, inSpace = space): Promise<any> =>
    (await call('GET', `/api/meetings/audio/status?space=${inSpace}&id=${id}`)).json()

  const read = async (path: string) =>
    (await call('GET', `/api/spaces/${space}/file?path=${encodeURIComponent(path)}`)).status

  describe('with the default of 90 days', () => {
    beforeEach(() => setUp())

    it('deletes audio recorded over 90 days ago and keeps newer audio, notes and pointers', async () => {
      const old = await recording(91)
      const fresh = await recording(89)
      const result = await services.keptAudioRetention.run()
      expect(result).toEqual({ recordings: 1, files: 2, failed: 0 })
      expect(existsSync(stored(old.keys.me))).toBe(false)
      expect(existsSync(stored(old.keys.them))).toBe(false)
      expect(existsSync(stored(fresh.keys.me))).toBe(true)
      expect(existsSync(stored(fresh.keys.them))).toBe(true)
      // The note and the pointer stay in Git; the audio endpoint says it's gone.
      expect(await read(old.note)).toBe(200)
      expect(await read(`.hearth/meetings/audio/${old.id}.yaml`)).toBe(200)
      const res = await call('GET', `/api/meetings/audio?space=${space}&id=${old.id}&track=me`)
      expect(res.status).toBe(404)
      // The meeting page asks the job's record: removed for the old one, there for the new one.
      expect(await status(old.id)).toEqual({
        removed: { at: new Date(NOW).toISOString(), afterDays: 90 },
        removesOn: null,
      })
      expect(await status(fresh.id)).toEqual({ removed: null, removesOn: null })
      // Each recording is handled once: the next day's run has nothing to do.
      expect(await services.keptAudioRetention.run()).toEqual({
        recordings: 0,
        files: 0,
        failed: 0,
      })
      // The settings say how long audio is kept.
      const settings = await (await call('GET', '/api/meetings/settings')).json()
      expect(settings.keepAudio.retentionDays).toBe(90)
    })

    it('leaves everything else in the store alone, even when a pointer names it', async () => {
      const others = [
        'briefcast/someone/2026-01-02.mp3',
        `clips/${ulid(NOW - 400 * DAY)}/screen.webm`,
        `files/${space}/${ulid(NOW - 400 * DAY)}`,
        `meetings/team/${ulid(NOW - 400 * DAY)}/me.wav`,
      ]
      for (const key of others) await storeBytes(key)
      // An old pointer committed by hand that names another space's audio and a clip.
      const id = ulid(NOW - 200 * DAY)
      const victim = `meetings/team/${id}/me.wav`
      await storeBytes(victim)
      await put(
        `.hearth/meetings/audio/${id}.yaml`,
        stringify({
          id,
          note: 'meetings/x.md',
          store: 'local',
          tracks: {
            me: { key: victim, bytes: 1, seconds: 1 },
            them: { key: others[1], bytes: 1, seconds: 1 },
          },
        }),
      )
      // Not pointers at all.
      await put('.hearth/meetings/audio/readme.yaml', 'id: nope\n')
      await put(`docs/${ulid(NOW - 300 * DAY)}.md`, '# An old doc\n')

      const result = await services.keptAudioRetention.run()
      // The forged pointer is skipped and logged, never marked done; nothing is deleted.
      expect(result).toEqual({ recordings: 0, files: 0, failed: 1 })
      expect((await status(id)).removed).toBeNull()
      for (const key of [...others, victim]) expect(existsSync(stored(key)), key).toBe(true)
    })

    it('tolerates audio that is already gone', async () => {
      const gone = await recording(120, { bytes: false })
      const old = await recording(95)
      const result = await services.keptAudioRetention.run()
      expect(result.failed).toBe(0)
      expect(existsSync(stored(old.keys.me))).toBe(false)
      expect(await read(gone.note)).toBe(200)
    })

    it('deletes old kept audio in the team space too', async () => {
      const team = await recording(100, { space: 'team' })
      const result = await services.keptAudioRetention.run()
      // On a shared host the team space can hold other tests' old pointers too, so count at least.
      expect(result.recordings).toBeGreaterThanOrEqual(1)
      expect(result.failed).toBe(0)
      expect(existsSync(stored(team.keys.me))).toBe(false)
      expect(existsSync(stored(team.keys.them))).toBe(false)
      expect((await status(team.id, 'team')).removed).not.toBeNull()
    })
  })

  describe('the first time it runs on a server', () => {
    beforeEach(() => setUp(undefined, { firstRun: true }))

    it('deletes nothing for 14 days, and says when old audio will go', async () => {
      const old = await recording(200)
      const fresh = await recording(10)
      // Before the first run, and after it: nothing goes, and the old one has a date.
      const graceEnds = new Date(NOW + 14 * DAY).toISOString()
      expect(await status(old.id)).toEqual({ removed: null, removesOn: graceEnds })
      expect(await services.keptAudioRetention.run()).toEqual({
        recordings: 0,
        files: 0,
        failed: 0,
      })
      expect(existsSync(stored(old.keys.me))).toBe(true)
      expect(await status(old.id)).toEqual({ removed: null, removesOn: graceEnds })
      expect(await status(fresh.id)).toEqual({ removed: null, removesOn: null })
      // The links keep working meanwhile.
      const res = await call('GET', `/api/meetings/audio?space=${space}&id=${old.id}&track=me`)
      expect(res.status).toBe(200)

      now = NOW + 13 * DAY
      await services.keptAudioRetention.run()
      expect(existsSync(stored(old.keys.me))).toBe(true)

      now = NOW + 14 * DAY
      // On a shared host the team space can hold other tests' old pointers too, so count at least.
      const result = await services.keptAudioRetention.run()
      expect(result.recordings).toBeGreaterThanOrEqual(1)
      expect(result.failed).toBe(0)
      expect(existsSync(stored(old.keys.me))).toBe(false)
      expect(existsSync(stored(fresh.keys.me))).toBe(true)
      expect((await status(old.id)).removed).toMatchObject({ afterDays: 90 })
    })
  })

  describe('with 0 days', () => {
    beforeEach(() => setUp('0'))

    it('keeps all audio forever', async () => {
      const ancient = await recording(2_000)
      expect(services.keptAudioRetention.enabled).toBe(false)
      expect(await services.keptAudioRetention.run()).toEqual({
        recordings: 0,
        files: 0,
        failed: 0,
      })
      expect(existsSync(stored(ancient.keys.me))).toBe(true)
      expect(existsSync(stored(ancient.keys.them))).toBe(true)
      const settings = await (await call('GET', '/api/meetings/settings')).json()
      expect(settings.keepAudio.retentionDays).toBe(0)
    })
  })
})
