import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { useAddressBook } from '../../src/auth/addresses.js'
import { type Authenticator, type Principal, toPrincipal } from '../../src/auth/principal.js'
import { loadConfig } from '../../src/config.js'
import { makeTestPdf } from '../../src/links/test-pdf.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// A member with two addresses, through the API (docs/PLAN-member-addresses.md A5, A6, A8). Ada's
// Workspace was renamed from old.test to new.test: her things are filed under ada@old.test, she
// is shown as ada@new.test, and teammates may use either.

const OLD = 'ada@old.test'
const NEW = 'ada@new.test'
const BOB = 'bob@new.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
/** Whether Ada's account lists the new address yet (before the rename it doesn't). */
let renamed: boolean

/** Stands in for the sign-in provider, which auth/addresses.test.ts covers with Clerk's shapes. */
const auth: Authenticator = {
  async authenticate(req) {
    const who = req.headers.get('x-test-user')
    return who ? principalFor(who) : null
  },
  async principalForUser(userId) {
    return principalFor(userId === 'user_ada' ? OLD : BOB)
  },
}

function principalFor(who: string): Principal {
  if (who === OLD) {
    return toPrincipal(
      renamed
        ? { userId: 'user_ada', email: OLD, shownEmail: NEW, emails: [OLD, NEW], name: 'Ada Lin' }
        : { userId: 'user_ada', email: OLD, name: 'Ada Lin' },
      [],
    )
  }
  return toPrincipal({ userId: 'user_bob', email: who, name: 'Bob Ray' }, [])
}

beforeEach(async () => {
  root = await makeTempDir('hotsauce-addresses-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'old.test,new.test',
    ORG_NAME: 'Fieldwork',
    PUBLIC_URL: 'https://hotsauce.example.test',
  })
  services = createServices(config, { llm: new FakeLLM(scriptedResponse) })
  // What the sign-in record knows once Ada has signed in after the rename.
  useAddressBook((e) => (e === OLD || e === NEW ? OLD : null))
  renamed = true
  await services.spaces.ensureTeamSpace()
  app = createApp({ ...services, auth })
})

afterEach(async () => {
  useAddressBook(null)
  await services.meetings.sessions.close()
  services.meetings.calendarSync?.cache.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(
  method: string,
  path: string,
  opts: { as?: string; json?: unknown; status?: number } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'x-test-user': opts.as ?? OLD }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(path, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
  })
  const text = await res.text()
  expect(res.status, `${method} ${path} → ${text}`).toBe(opts.status ?? 200)
  return (
    text && (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text
  ) as T
}

const sig = (id: string, signer: string) => ({
  id,
  signer,
  type: 'signature',
  page: 1,
  x: 0.1,
  y: 0.7,
  width: 0.3,
  height: 0.06,
})

async function teamEnvelope(as: string) {
  await api('GET', '/api/sign', { as })
  const pdf = makeTestPdf([['Offer letter', 'Sign below.']], 'Offer letter')
  const file = await services.files.storeFormFile(
    { name: 'x', email: as },
    { space: 'team', folder: 'Contracts', name: 'offer.pdf', bytes: pdf },
  )
  return api('POST', '/api/sign', {
    as,
    json: { fileSpace: 'team', fileId: file.id, space: 'team' },
  })
}

describe('a member whose address changed', () => {
  it('A8: is shown by the new address, and keeps her personal space and settings', async () => {
    renamed = false
    await api('PUT', '/api/pins', { json: { pins: ['docs', 'tasks'] } })
    const before = await api('GET', '/api/me')
    expect(before.principal).toMatchObject({ email: OLD })
    expect(before.principal.shownEmail).toBeUndefined()

    renamed = true
    const after = await api('GET', '/api/me')
    expect(after.principal).toMatchObject({ email: OLD, shownEmail: NEW, emails: [OLD, NEW] })
    expect(after.spaces.map((s: { name: string }) => s.name)).toEqual(
      before.spaces.map((s: { name: string }) => s.name),
    )
    expect(after.spaces.some((s: { kind: string }) => s.kind === 'personal')).toBe(true)
    expect(JSON.stringify((await api('GET', '/api/pins')).pins)).toContain('tasks')
  })

  it('A6: an envelope sent to her new address waits on her and she can sign it', async () => {
    const made = await teamEnvelope(BOB)
    const env = await api('PUT', `/api/sign/team/${made.id}`, {
      as: BOB,
      json: {
        title: 'NDA',
        fields: [sig('f1', 's2')],
        signers: [{ id: 's2', name: 'Ada Lin', email: NEW, order: 1, role: 'signer' }],
        blobOid: made.blobOid,
      },
    })
    const sent = await api('POST', `/api/sign/team/${env.id}/send`, {
      as: BOB,
      json: { blobOid: env.blobOid },
    })
    const needs = await api('GET', '/api/needs-you?date=2026-12-12')
    expect(needs.items.some((i: { kind: string }) => i.kind === 'sign')).toBe(true)
    const view = await api('GET', `/api/sign/team/${env.id}`)
    expect(view.canSign).toBe(true)
    const signed = await api('POST', `/api/sign/team/${env.id}/sign`, {
      json: { values: [{ field: 'f1', value: 'Ada Lin' }], consent: true, blobOid: sent.blobOid },
    })
    expect(signed.status).toBe('completed')
  })

  it('A6: an envelope she makes names her new address, and she can still send it', async () => {
    const made = await teamEnvelope(OLD)
    expect(made.createdBy).toBe(NEW)
    expect(made.signerList).toMatchObject([{ email: NEW }])
    const env = await api('PUT', `/api/sign/team/${made.id}`, {
      json: {
        title: 'NDA',
        fields: [sig('f1', 's2')],
        signers: [{ id: 's2', name: 'Bob Ray', email: BOB, order: 1, role: 'signer' }],
        blobOid: made.blobOid,
      },
    })
    const sent = await api('POST', `/api/sign/team/${env.id}/send`, {
      json: { blobOid: env.blobOid },
    })
    expect(sent.status).toBe('sent')
  })

  it('A7: a task assigned to her new address is hers, filed under her home address', async () => {
    await api('GET', '/api/me')
    const task = await api('POST', '/api/tasks', {
      as: BOB,
      json: { title: 'Read the contract', space: 'team', assignee: NEW },
      status: 201,
    })
    expect(task.assignee).toBe(OLD)
    const mine = await api('GET', '/api/tasks?mine=true')
    expect(mine.tasks.map((t: { title: string }) => t.title)).toContain('Read the contract')
  })
})
