import { join } from 'node:path'
import { getDocumentProxy } from 'unpdf'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { makeTestPdf } from '../../src/links/test-pdf.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Sign, slice 2 (docs/PLAN-sign.md R7–R9) through the API with dev auth: a member makes an envelope
// from a PDF in Files, places fields, signs it, and the sealed PDF and certificate land in Files.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
// A 1×1 PNG, standing in for a drawn signature.
const DRAWN =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-sign-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    ORG_NAME: 'Fieldwork',
    PUBLIC_URL: 'https://hotsauce.example.test',
  })
  services = createServices(config, { llm: new FakeLLM(scriptedResponse) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
})

afterEach(async () => {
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
  opts: { as?: string; json?: unknown; status?: number; agent?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': opts.as ?? ALICE }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  if (opts.agent) headers['user-agent'] = opts.agent
  const res = await app.request(path, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
  })
  const type = res.headers.get('content-type') ?? ''
  if (type.includes('pdf')) {
    expect(res.status).toBe(opts.status ?? 200)
    return new Uint8Array(await res.arrayBuffer()) as T
  }
  const text = await res.text()
  expect(res.status, `${method} ${path} → ${text}`).toBe(opts.status ?? 200)
  return (text && type.includes('json') ? JSON.parse(text) : text) as T
}

async function upload(name: string, bytes: Uint8Array, space = 'team', as = ALICE) {
  // The member's personal space exists once they have made a request.
  await api('GET', '/api/sign', { as })
  const who = { name: as.split('@')[0] ?? as, email: as }
  return services.files.storeFormFile(who, { space, folder: 'Contracts', name, bytes })
}

const offer = () => makeTestPdf([['Offer letter', 'Sign below.'], ['Page two']], 'Offer letter')

async function draft(as = ALICE) {
  const file = await upload('offer.pdf', offer(), 'team', as)
  const env = await api('POST', '/api/sign', { as, json: { fileSpace: 'team', fileId: file.id } })
  return { file, env }
}

const FIELDS = [
  { id: 'f1', signer: 's1', type: 'signature', page: 1, x: 0.1, y: 0.7, width: 0.3, height: 0.06 },
  { id: 'f2', signer: 's1', type: 'date', page: 1, x: 0.5, y: 0.7, width: 0.2, height: 0.04 },
  {
    id: 'f3',
    signer: 's1',
    type: 'checkbox',
    page: 2,
    x: 0.1,
    y: 0.2,
    width: 0.04,
    height: 0.03,
    // As the app places a box: optional unless the sender says otherwise.
    required: false,
  },
  { id: 'f4', signer: 's1', type: 'text', page: 2, x: 0.1, y: 0.3, width: 0.5, height: 0.04 },
]

async function textOf(pdf: Uint8Array): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(pdf))
  const out: string[] = []
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent()
    out.push(content.items.map((i) => ('str' in i ? i.str : '')).join(' '))
  }
  await doc.cleanup()
  return out.join('\n')
}

describe('an envelope is one file in Git (R7)', () => {
  it('makes a draft in the member’s personal space from a PDF in Files', async () => {
    const { file, env } = await draft()
    expect(env).toMatchObject({
      space: 'alice',
      status: 'draft',
      title: 'offer',
      sourceName: 'offer.pdf',
      source: { file: file.id, space: 'team', sha256: file.sha256, size: file.size },
      signerList: [{ id: 's1', email: ALICE, status: 'pending' }],
      fields: [],
      auditIntact: true,
      canSign: false,
    })
    expect(env.source.pages).toEqual([
      { width: 612, height: 792 },
      { width: 612, height: 792 },
    ])
    expect(env.audit.map((a: { event: string }) => a.event)).toEqual(['created'])
    const list = await api('GET', '/api/sign')
    expect(list.envelopes.map((e: { id: string }) => e.id)).toEqual([env.id])
    expect(services.index.getFile('alice', `sign/${env.id}.md`)).toMatchObject({ kind: 'envelope' })
  })

  it('is private to its sender', async () => {
    const { env } = await draft()
    await api('GET', `/api/sign/alice/${env.id}`, { as: BOB, status: 403 })
    expect((await api('GET', '/api/sign', { as: BOB })).envelopes).toEqual([])
  })

  it('survives a full reindex from Git', async () => {
    const { env } = await draft()
    services.index.reindexSpace('alice', [])
    expect((await api('GET', '/api/sign')).envelopes).toEqual([])
    await services.indexer.full('alice')
    expect((await api('GET', '/api/sign')).envelopes.map((e: { id: string }) => e.id)).toEqual([
      env.id,
    ])
  })

  it('refuses a file that isn’t a PDF, and one that isn’t really a PDF', async () => {
    const note = await upload('note.txt', new TextEncoder().encode('hello'))
    await api('POST', '/api/sign', {
      json: { fileSpace: 'team', fileId: note.id },
      status: 400,
    })
    const fake = await upload('fake.pdf', new TextEncoder().encode('not a pdf at all'))
    const res = await api('POST', '/api/sign', {
      json: { fileSpace: 'team', fileId: fake.id },
      status: 400,
    })
    expect(res.error.message).toMatch(/can’t be opened/)
  })

  it('serves the source PDF to the sender for placing fields', async () => {
    const { env } = await draft()
    const pdf = await api<Uint8Array>('GET', `/api/sign/alice/${env.id}/source.pdf`)
    expect(Buffer.from(pdf).equals(Buffer.from(offer()))).toBe(true)
  })
})

describe('placing fields on a draft', () => {
  it('saves fields, refuses a field off the PDF’s pages, and refuses an old version', async () => {
    const { env } = await draft()
    const saved = await api('PUT', `/api/sign/alice/${env.id}`, {
      json: { title: 'Offer for Maya', fields: FIELDS, blobOid: env.blobOid },
    })
    expect(saved.title).toBe('Offer for Maya')
    expect(saved.fields).toHaveLength(4)
    expect(saved.canSign).toBe(true)
    const off = await api('PUT', `/api/sign/alice/${env.id}`, {
      json: { title: 'x', fields: [{ ...FIELDS[0], page: 3 }], blobOid: saved.blobOid },
      status: 400,
    })
    expect(off.error.message).toMatch(/page 3/)
    await api('PUT', `/api/sign/alice/${env.id}`, {
      json: { title: 'x', fields: FIELDS, blobOid: env.blobOid },
      status: 409,
    })
  })

  it('won’t take filled-in values while placing', async () => {
    const { env } = await draft()
    const saved = await api('PUT', `/api/sign/alice/${env.id}`, {
      json: {
        title: 'Offer',
        fields: [{ ...FIELDS[0], value: 'Forged', input: 'typed' }],
        blobOid: env.blobOid,
      },
    })
    expect(saved.fields[0].value).toBeUndefined()
  })
})

describe('signing it yourself (R9)', () => {
  async function ready() {
    const made = await draft()
    const env = await api('PUT', `/api/sign/alice/${made.env.id}`, {
      json: { title: 'Offer for Maya', fields: FIELDS, blobOid: made.env.blobOid },
    })
    return { ...made, env }
  }

  it('needs a signature field before anyone can sign', async () => {
    const { env } = await draft()
    const res = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { values: [], consent: true, blobOid: env.blobOid },
      status: 400,
    })
    expect(res.error.message).toMatch(/signature field/)
  })

  it('needs consent and a signature', async () => {
    const { env } = await ready()
    await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { values: [{ field: 'f1', value: 'Alice' }], consent: false, blobOid: env.blobOid },
      status: 400,
    })
    const res = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { values: [{ field: 'f4', value: 'x' }], consent: true, blobOid: env.blobOid },
      status: 400,
    })
    expect(res.error.message).toMatch(/Add your signature/)
  })

  it('seals the signed PDF and its certificate into Files beside the original', async () => {
    const { file, env } = await ready()
    const done = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      agent: 'Mozilla/5.0 (Test)',
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', value: 'Alice Archer' },
          { field: 'f3', checked: true },
          { field: 'f4', value: 'Санкт-Петербург' },
        ],
      },
    })
    expect(done).toMatchObject({
      status: 'completed',
      canSign: false,
      auditIntact: true,
      signerList: [{ id: 's1', status: 'signed' }],
      result: { space: 'team' },
    })
    expect(done.audit.map((a: { event: string }) => a.event)).toEqual([
      'created',
      'consented',
      'signed',
      'completed',
    ])
    expect(done.audit[2]).toMatchObject({ email: ALICE, agent: 'Mozilla/5.0 (Test)' })
    const date = done.fields.find((f: { id: string }) => f.id === 'f2')
    expect(date.value).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    const listing = await api('GET', '/api/files?space=team&folder=Contracts')
    const names = listing.files.map((f: { name: string }) => f.name).sort()
    expect(names).toEqual(['offer (certificate).pdf', 'offer (signed).pdf', 'offer.pdf'])

    const signed = await services.files.bytes('team', done.result.signedFile, 50_000_000)
    const certificate = await services.files.bytes('team', done.result.certificateFile, 50_000_000)
    if (!signed || !certificate) throw new Error('missing output')
    for (const pdf of [signed, certificate]) {
      expect(Buffer.from(pdf).toString('latin1')).toMatch(/\/SubFilter\s*\/ETSI\.CAdES\.detached/)
    }
    const signedText = await textOf(signed)
    expect(signedText).toContain('Alice Archer')
    expect(signedText).toContain('Санкт-Петербург')
    const certText = await textOf(certificate)
    expect(certText).toContain('Offer for Maya')
    expect(certText).toContain(file.sha256.slice(0, 16))

    // The original is untouched, and a finished envelope can't be signed again or edited.
    expect((await services.files.bytes('team', file.id, 50_000_000))?.length).toBe(file.size)
    await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { values: [{ field: 'f1', value: 'Again' }], consent: true, blobOid: done.blobOid },
      status: 409,
    })
    await api('PUT', `/api/sign/alice/${env.id}`, {
      json: { title: 'x', fields: FIELDS, blobOid: done.blobOid },
      status: 409,
    })
  })

  it('refuses a typed answer too long to read in its box, before anything is saved', async () => {
    const { env } = await ready()
    const res = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', value: 'Alice Archer' },
          { field: 'f4', value: 'A long answer that keeps going. '.repeat(120) },
        ],
      },
      status: 400,
    })
    expect(res.error.message).toMatch(/answer on page 2 is too long.*Shorten it to \d+ characters/)
    const after = await api('GET', `/api/sign/alice/${env.id}`)
    expect(after.status).toBe('draft')
    const listing = await api('GET', '/api/files?space=team&folder=Contracts')
    expect(listing.files.map((f: { name: string }) => f.name)).toEqual(['offer.pdf'])
  })

  it('places fields on a turned page as it is shown, and stamps them there', async () => {
    // A landscape scan: a portrait page with /Rotate 90.
    const file = await upload('scan.pdf', makeTestPdf([['Scanned form']], 'Scan', { rotate: 90 }))
    const made = await api('POST', '/api/sign', { json: { fileSpace: 'team', fileId: file.id } })
    expect(made.source.pages).toEqual([{ width: 792, height: 612 }])
    const fields = [
      {
        id: 'f1',
        signer: 's1',
        type: 'signature',
        page: 1,
        x: 0.1,
        y: 0.7,
        width: 0.3,
        height: 0.1,
      },
      { id: 'f2', signer: 's1', type: 'text', page: 1, x: 0.1, y: 0.05, width: 0.5, height: 0.1 },
    ]
    const env = await api('PUT', `/api/sign/alice/${made.id}`, {
      json: { title: 'Scan', fields, blobOid: made.blobOid },
    })
    const done = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', value: 'Alice Archer' },
          { field: 'f2', value: 'Upright' },
        ],
      },
    })
    const signed = await services.files.bytes('team', done.result.signedFile, 50_000_000)
    if (!signed) throw new Error('missing output')
    const pdf = await getDocumentProxy(new Uint8Array(signed))
    const page = await pdf.getPage(1)
    const viewport = page.getViewport({ scale: 1 })
    const items = (await page.getTextContent()).items as Array<{
      str?: string
      transform?: number[]
    }>
    const item = items.find((i) => i.str === 'Upright')
    if (!item?.transform) throw new Error('the answer is not on the page')
    // Where it shows, on the page as a reader draws it (y down from the top), and upright.
    const [a, b, c, d, e, f] = viewport.transform as number[]
    const [ta, , , td, tx, ty] = item.transform as number[]
    const x = (a as number) * (tx as number) + (c as number) * (ty as number) + (e as number)
    const y = (b as number) * (tx as number) + (d as number) * (ty as number) + (f as number)
    expect(viewport.width).toBe(792)
    expect(x).toBeGreaterThan(0.1 * 792)
    expect(x).toBeLessThan(0.6 * 792)
    expect(y).toBeGreaterThan(0.05 * 612)
    expect(y).toBeLessThan(0.15 * 612)
    // Drawn turned with the page, so it reads left to right once the page is turned.
    expect(Math.abs(ta as number)).toBeLessThan(0.001)
    expect(Math.abs(td as number)).toBeLessThan(0.001)
    await pdf.cleanup()
  })

  // Brought from SignuDoc (docs/PLAN-sign.md slice 3e): two ways a finished copy lost what the
  // source already held.
  async function signAlone(name: string, bytes: Uint8Array) {
    const file = await upload(name, bytes)
    const made = await api('POST', '/api/sign', { json: { fileSpace: 'team', fileId: file.id } })
    const env = await api('PUT', `/api/sign/alice/${made.id}`, {
      json: { title: name, fields: FIELDS.slice(0, 1), blobOid: made.blobOid },
    })
    const done = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [{ field: 'f1', value: 'Alice Archer' }],
      },
    })
    const signed = await services.files.bytes('team', done.result.signedFile, 50_000_000)
    if (!signed) throw new Error('missing output')
    return signed
  }

  it('keeps a filled-in form’s answers in the signed PDF', async () => {
    const form = makeTestPdf([['Application form']], 'Form', {
      filledField: { name: 'Employer', value: 'Harbour and Finch' },
    })
    expect(await textOf(form)).not.toContain('Harbour and Finch') // only a live form shows it
    const signed = await signAlone('form.pdf', form)
    const text = await textOf(signed)
    expect(text).toContain('Harbour and Finch')
    expect(text).toContain('Alice Archer')
  })

  it('keeps the digital signature a PDF already had, adding its own after it', async () => {
    // A copy Hotsauce sealed is itself a digitally signed PDF, like one from a bank.
    const first = await signAlone('offer.pdf', offer())
    const second = await signAlone('countersign.pdf', first)
    // Every byte the earlier seal covers is still there, unchanged, at the start of the file.
    expect(Buffer.from(second.subarray(0, first.length)).equals(Buffer.from(first))).toBe(true)
    expect(second.length).toBeGreaterThan(first.length)
    const latin = Buffer.from(second).toString('latin1')
    expect(latin.match(/\/ByteRange\s*\[/g)?.length).toBe(2)
    // The new seal covers the whole file: its byte range ends where the file ends.
    const ranges = [...latin.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)]
    const last = ranges.at(-1)?.slice(1).map(Number) ?? []
    expect((last[2] ?? 0) + (last[3] ?? 0)).toBe(second.length)
    expect(latin).toMatch(/\/T\s*\(Signature2\)/)
    expect((await textOf(second)).match(/Alice Archer/g)?.length).toBe(2)
  })

  it('takes a drawn signature', async () => {
    const { env } = await ready()
    const done = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', image: DRAWN },
          { field: 'f4', value: 'Lab 2' },
        ],
      },
    })
    expect(done.fields[0]).toMatchObject({ input: 'drawn', image: DRAWN })
    expect(done.status).toBe('completed')
  })

  it('refuses a drawn signature that isn’t a PNG', async () => {
    const { env } = await ready()
    await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', image: 'data:image/png;base64,AAAA' },
          { field: 'f4', value: 'x' },
        ],
      },
      status: 400,
    })
  })

  const SIGNED = [
    { field: 'f1', value: 'Alice' },
    { field: 'f4', value: 'x' },
  ]
  const contracts = async () =>
    (await api('GET', '/api/files?space=team&folder=Contracts')).files
      .map((f: { name: string }) => f.name)
      .sort()

  it('refuses an old version before sealing, so no stray copies land in Files', async () => {
    const { env } = await ready()
    const stale = env.blobOid
    await api('PUT', `/api/sign/alice/${env.id}`, {
      json: { title: 'Renamed', fields: FIELDS, blobOid: env.blobOid },
    })
    await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { consent: true, blobOid: stale, values: SIGNED },
      status: 409,
    })
    expect(await contracts()).toEqual(['offer.pdf'])
  })

  it('seals once when Finish is pressed twice at the same moment', async () => {
    const { env } = await ready()
    const press = () =>
      app.request(`/api/sign/alice/${env.id}/sign`, {
        method: 'POST',
        headers: { 'x-hearth-dev-user': ALICE, 'content-type': 'application/json' },
        body: JSON.stringify({ consent: true, blobOid: env.blobOid, values: SIGNED }),
      })
    const statuses = (await Promise.all([press(), press()])).map((r) => r.status).sort()
    expect(statuses).toEqual([200, 409])
    expect(await contracts()).toEqual([
      'offer (certificate).pdf',
      'offer (signed).pdf',
      'offer.pdf',
    ])
  })

  it('dates a date field with the signer’s own day, never more than a day off', async () => {
    const { env } = await ready()
    const done = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [...SIGNED, { field: 'f2', value: '1999-01-01' }],
      },
    })
    const today = new Date().toISOString().slice(0, 10)
    expect(done.fields.find((f: { id: string }) => f.id === 'f2').value).toBe(today)
  })

  it('needs a required box ticked', async () => {
    const made = await draft()
    const fields = FIELDS.map((f) => (f.id === 'f3' ? { ...f, required: true } : f))
    const env = await api('PUT', `/api/sign/alice/${made.env.id}`, {
      json: { title: 'Offer', fields, blobOid: made.env.blobOid },
    })
    const res = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { consent: true, blobOid: env.blobOid, values: SIGNED },
      status: 400,
    })
    expect(res.error.message).toMatch(/required box/)
  })

  it('refuses a drawn signature whose PNG claims to be huge', async () => {
    const { env } = await ready()
    const png = Buffer.from(DRAWN.split(',')[1] ?? '', 'base64')
    png.writeUInt32BE(30_000, 16)
    png.writeUInt32BE(30_000, 20)
    const res = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', image: `data:image/png;base64,${png.toString('base64')}` },
          { field: 'f4', value: 'x' },
        ],
      },
      status: 400,
    })
    expect(res.error.message).toMatch(/too big/)
  })

  it('keeps only a real IP address in the audit trail', async () => {
    const { env } = await ready()
    const res = await app.request(`/api/sign/alice/${env.id}/sign`, {
      method: 'POST',
      headers: {
        'x-hearth-dev-user': ALICE,
        'content-type': 'application/json',
        'x-forwarded-for': `${'x'.repeat(150)}, 10.0.0.1`,
      },
      body: JSON.stringify({ consent: true, blobOid: env.blobOid, values: SIGNED }),
    })
    expect(res.status).toBe(200)
    const done = await res.json()
    expect(done.audit[2].ip).toBeNull()
  })

  it('says the audit doesn’t check out when a signed field is edited in Git', async () => {
    const { env } = await ready()
    const done = await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: { consent: true, blobOid: env.blobOid, values: SIGNED },
    })
    expect(done.auditIntact).toBe(true)
    const path = `sign/${env.id}.md`
    const file = await services.git.readFile('alice', path)
    await services.git.commit('alice', {
      changes: [{ path, content: file.content.replace('value: Alice', 'value: Mallory') }],
      message: 'edit by hand',
      author: { name: 'x', email: 'x@example.test' },
    })
    const after = await api('GET', `/api/sign/alice/${env.id}`)
    expect(after.auditIntact).toBe(false)
  })

  it('reuses the install’s seal key from the data folder', async () => {
    const { env } = await ready()
    await api('POST', `/api/sign/alice/${env.id}/sign`, {
      json: {
        consent: true,
        blobOid: env.blobOid,
        values: [
          { field: 'f1', value: 'Alice' },
          { field: 'f4', value: 'x' },
        ],
      },
    })
    const { readFileSync, statSync } = await import('node:fs')
    const keyFile = join(root, 'data', 'sign', 'seal.json')
    expect(statSync(keyFile).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(keyFile, 'utf8')).certificateChainPem).toHaveLength(1)
  })
})

describe('removing an envelope', () => {
  it('moves it to the trash', async () => {
    const { env } = await draft()
    await api('DELETE', `/api/sign/alice/${env.id}`, { status: 204 })
    await api('GET', `/api/sign/alice/${env.id}`, { status: 404 })
    expect((await api('GET', '/api/sign')).envelopes).toEqual([])
  })
})
