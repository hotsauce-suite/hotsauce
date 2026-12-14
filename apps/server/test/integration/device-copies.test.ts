import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Who a read-only link is for and when it ends; clip and file links (docs/PLAN-outside-links.md).

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const GUEST = 'guest@elsewhere.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-device-copies-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    ALLOWED_EMAILS: GUEST,
    ADMIN_EMAILS: ALICE,
    AUDIO_STORE: 'local',
  })
  services = createServices(config, { llm: new FakeLLM(scriptedResponse) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', { as: ALICE })
  await call('GET', '/api/me', { as: BOB })
})

afterEach(async () => {
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

interface Options {
  as?: string | null
  json?: unknown
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (opts.as) headers['x-hearth-dev-user'] = opts.as
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  return app.request(url, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(
  method: string,
  url: string,
  opts: Options & { status?: number } = {},
): Promise<T> {
  const res = await call(method, url, { as: ALICE, ...opts })
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(opts.status ?? 200)
  return (text ? JSON.parse(text) : null) as T
}

// Whether members' devices keep a copy for offline (docs/PLAN-offline.md, B10).
describe('offline copies on devices', () => {
  it('is on by default and every member’s /api/me says so', async () => {
    const me = await api<{ settings: { deviceCopies: boolean } }>('GET', '/api/me', { as: BOB })
    expect(me.settings.deviceCopies).toBe(true)
  })

  it('an admin turns it off for everyone, at once', async () => {
    const saved = await api('PUT', '/api/device-copies', { json: { deviceCopies: false } })
    expect(saved).toEqual({ deviceCopies: false })
    const me = await api<{ settings: { deviceCopies: boolean } }>('GET', '/api/me', { as: BOB })
    expect(me.settings.deviceCopies).toBe(false)
  })

  it('a member who isn’t an admin can’t change it', async () => {
    await api('PUT', '/api/device-copies', {
      as: BOB,
      json: { deviceCopies: false },
      status: 403,
    })
    const me = await api<{ settings: { deviceCopies: boolean } }>('GET', '/api/me', { as: BOB })
    expect(me.settings.deviceCopies).toBe(true)
  })
})
