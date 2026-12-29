import { HttpResponse, http } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { mockApi, server } from '../test/mockServer'
import {
  api,
  assetBatches,
  errorText,
  HotsauceApiError,
  setAuthHeaders,
  setUnauthorizedHandler,
  toApiError,
} from './client'
import { authMessage, HotsauceSocket } from './ws'

async function rejection(promise: Promise<unknown>): Promise<HotsauceApiError> {
  try {
    await promise
  } catch (err) {
    if (err instanceof HotsauceApiError) return err
    throw err
  }
  throw new Error('expected the call to fail')
}

describe('api client', () => {
  it('sends the auth headers on every request', async () => {
    const me = await api.me()
    expect(me.principal.email).toBe('ada@example.test')
    expect(me.spaces.map((s) => s.name)).toEqual(['team', 'ada'])
  })

  it('maps the server error body to code, message and status', async () => {
    const err = await rejection(api.readFile('team', 'docs/missing.md'))
    expect(err.code).toBe('not_found')
    expect(err.status).toBe(404)
    expect(err.message).toContain('docs/missing.md')
  })

  it('maps a domain lock rejection', async () => {
    setAuthHeaders(() => ({ 'x-hearth-dev-user': 'someone@gmail.com' }))
    const err = await rejection(api.me())
    expect(err).toMatchObject({ code: 'domain_not_allowed', status: 403 })
  })

  it('falls back to a status-derived code when the body is not JSON', async () => {
    server.use(http.get('/api/me', () => new HttpResponse('Bad Gateway', { status: 502 })))
    const err = await rejection(api.me())
    expect(err).toMatchObject({ code: 'server_error', status: 502 })
    expect(err.message).toMatch(/isn’t answering right now/)
  })

  // docs/PLAN-ai-limit-message.md L3
  it('says when a reached AI spending limit resets, in the member’s own time zone', async () => {
    const resetsAt = '2027-01-01T00:00:00.000Z'
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json(
          {
            error: {
              code: 'llm_error',
              message: 'AI spending limit reached. It resets Jan 1, 12:00 AM UTC',
              details: { reason: 'spending_limit', resetsAt },
            },
          },
          { status: 503 },
        ),
      ),
    )
    const err = await rejection(api.me())
    const local = new Date(resetsAt).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    expect(err.message).toContain(`It resets ${local},`)
    expect(err.message).not.toContain('UTC')
  })

  it('leaves every other message as the server wrote it', () => {
    expect(errorText('AI is out of credit.', { reason: 'no_credit' })).toBe('AI is out of credit.')
    expect(errorText('Limit', { reason: 'spending_limit' })).toBe('Limit')
    expect(errorText('Limit', { reason: 'spending_limit', resetsAt: 'soon' })).toBe('Limit')
    expect(errorText('No', undefined)).toBe('No')
  })

  it('reports network failures as code "network" with status 0', async () => {
    server.use(http.get('/api/me', () => HttpResponse.error()))
    const err = await rejection(api.me())
    expect(err).toMatchObject({ code: 'network', status: 0 })
  })

  it('calls the unauthorized handler when a fresh token is refused too', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    const headers = vi.fn((_opts?: { fresh?: boolean }) => ({}))
    setAuthHeaders(headers)
    const err = await rejection(api.me())
    expect(err.status).toBe(401)
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(headers.mock.calls.map(([opts]) => opts?.fresh === true)).toEqual([false, true])
  })

  // A token that went stale (a Mac waking from sleep, clocks a few seconds apart) must not end
  // the session: the call is sent again with a fresh token and the member stays signed in.
  it('retries a refused token once with a fresh one and stays signed in', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    const headers = vi.fn((opts?: { fresh?: boolean }) =>
      opts?.fresh ? { 'x-hearth-dev-user': 'ada@example.test' } : {},
    )
    setAuthHeaders(headers)
    const me = await api.me()
    expect(me.principal.email).toBe('ada@example.test')
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(headers).toHaveBeenCalledTimes(2)
  })

  it('shares one fresh token between calls refused together', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    const headers = vi.fn(async (opts?: { fresh?: boolean }) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return opts?.fresh ? { 'x-hearth-dev-user': 'ada@example.test' } : {}
    })
    setAuthHeaders(headers)
    await Promise.all([api.me(), api.me(), api.me()])
    expect(headers.mock.calls.filter(([opts]) => opts?.fresh).length).toBe(1)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('sends a refused write again with its body', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    let refused = false
    server.use(
      http.post('/api/spaces/:space/assets', async ({ request }) => {
        const form = await request.formData()
        if (!refused) {
          refused = true
          return HttpResponse.json(
            { error: { code: 'unauthorized', message: 'Sign in first' } },
            { status: 401 },
          )
        }
        return HttpResponse.json({ path: form.has('file') ? 'assets/pic.png' : 'no file' })
      }),
    )
    const result = await api.uploadAsset('team', new File(['x'], 'pic.png'))
    expect(result.path).toBe('assets/pic.png')
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('returns a 409 conflict on PUT as a CommitResult, not an error', async () => {
    const before = await api.readFile('team', 'docs/team-rituals.md')
    const result = await api.putFile('team', {
      path: 'docs/team-rituals.md',
      content: before.content.replace('Standup is at 9:30', 'Standup is at 10:00'),
      baseBlobOid: before.blobOid,
    })
    expect(result.status).toBe('conflict')
    if (result.status !== 'conflict') return
    expect(result.theirs.content).toContain('9:45')
    expect(result.conflictRef).toMatch(/^refs\/heads\/conflicts\//)
  })

  it('throws on a 409 whose body is an error rather than a CommitResult', async () => {
    server.use(
      http.put('/api/spaces/:space/file', () =>
        HttpResponse.json({ error: { code: 'conflict', message: 'Busy' } }, { status: 409 }),
      ),
    )
    const err = await rejection(api.putFile('team', { path: 'docs/x.md', content: 'x' }))
    expect(err).toMatchObject({ code: 'conflict', status: 409, message: 'Busy' })
  })

  it('toApiError keeps details from the error body', async () => {
    const res = new Response(
      JSON.stringify({
        error: { code: 'bad_request', message: 'Nope', details: { field: 'path' } },
      }),
      { status: 400 },
    )
    const err = await toApiError(res)
    expect(err.details).toEqual({ field: 'path' })
  })

  it('merges a stale save that touched a different region', async () => {
    const before = await api.readFile('team', 'docs/team-rituals.md')
    const result = await api.putFile('team', {
      path: 'docs/team-rituals.md',
      content: before.content.replace('Offsite in the first week', 'Offsite in the second week'),
      baseBlobOid: before.blobOid,
    })
    expect(result.status).toBe('merged')
    if (result.status !== 'merged') return
    expect(result.content).toContain('second week')
    expect(result.content).toContain('9:45')
  })
})

describe('socket', () => {
  it('builds the auth message from either header style', () => {
    expect(authMessage({ Authorization: 'Bearer abc' })).toEqual({ type: 'auth', token: 'abc' })
    expect(authMessage({ 'x-hearth-dev-user': 'a@example.test' })).toEqual({
      type: 'auth',
      devUser: 'a@example.test',
    })
    expect(authMessage({})).toBeNull()
  })

  it('authenticates with the first message and then receives events', async () => {
    const socket = new HotsauceSocket()
    const changed = vi.fn()
    socket.onChanged(changed)
    socket.start()
    // Events only flow after the server's "ready", which follows the auth message.
    await vi.waitFor(() => {
      mockApi().broadcast({ type: 'changed', space: 'team', headOid: 'abc', paths: ['docs/a.md'] })
      expect(changed).toHaveBeenCalled()
    })
    expect(changed.mock.calls[0]?.[0]).toMatchObject({ type: 'changed', paths: ['docs/a.md'] })
    socket.stop()
  })

  it('reconnects once with a fresh token when its token is refused', async () => {
    const headers = vi.fn((opts?: { fresh?: boolean }) =>
      opts?.fresh
        ? { 'x-hearth-dev-user': 'ada@example.test' }
        : { 'x-hearth-dev-user': 'x@gmail.com' },
    )
    setAuthHeaders(headers)
    const socket = new HotsauceSocket()
    const changed = vi.fn()
    socket.onChanged(changed)
    socket.start()
    await vi.waitFor(() => {
      mockApi().broadcast({ type: 'changed', space: 'team', headOid: 'abc', paths: ['docs/b.md'] })
      expect(changed).toHaveBeenCalled()
    })
    expect(headers.mock.calls.map(([opts]) => opts?.fresh === true)).toEqual([false, true])
    socket.stop()
  })
})

describe('assetBatches', () => {
  const sized = (name: string, mb: number) => new File([new Uint8Array(mb * 1024 * 1024)], name)
  const names = (batches: File[][]) => batches.map((b) => b.map((f) => f.name))

  it('keeps order, and starts a new upload at 25 files or about 11 MB', () => {
    const small = Array.from({ length: 30 }, (_, i) => new File(['x'], `${i}`))
    expect(assetBatches(small).map((b) => b.length)).toEqual([25, 5])
    expect(assetBatches(small).flat()).toEqual(small)
    expect(names(assetBatches([sized('a', 4), sized('b', 4), sized('c', 4)]))).toEqual([
      ['a', 'b'],
      ['c'],
    ])
  })

  it('sends a file of 10 MB or more on its own', () => {
    const files = [new File(['x'], 'a'), sized('big', 10), new File(['x'], 'b')]
    expect(names(assetBatches(files))).toEqual([['a'], ['big'], ['b']])
  })
})
