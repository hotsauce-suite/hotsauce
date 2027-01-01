import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { testForgejo, testStorage } from '../org/test-keys.js'
import type { AppEnv } from './env.js'
import { handleError } from './errors.js'
import { guardOrigin } from './middleware.js'

function makeApp(publicUrl = 'https://hotsauce.acme.test') {
  const app = new Hono<AppEnv>()
  app.use('/api/*', guardOrigin({ config: { PUBLIC_URL: publicUrl } as Config }))
  app.onError(handleError)
  app.get('/api/ping', (c) => c.json({ ok: true }))
  app.post('/api/mutate', (c) => c.json({ ok: true }))
  app.post('/api/form/abc/answer', (c) => c.json({ ok: true }))
  return app
}

describe('guardOrigin CSRF middleware', () => {
  it('blocks cross-site cookie-authenticated mutations', async () => {
    const app = makeApp()
    const badOrigin = await app.request('https://hotsauce.acme.test/api/mutate', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    })
    expect(badOrigin.status).toBe(403)

    const badFetchSite = await app.request('https://hotsauce.acme.test/api/mutate', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(badFetchSite.status).toBe(403)
  })

  it('allows same-origin, GET, Bearer-authed, and public form-fill requests', async () => {
    const app = makeApp()
    expect(
      (
        await app.request('https://hotsauce.acme.test/api/mutate', {
          method: 'POST',
          headers: { origin: 'https://hotsauce.acme.test', 'sec-fetch-site': 'same-origin' },
        })
      ).status,
    ).toBe(200)

    expect(
      (
        await app.request('https://hotsauce.acme.test/api/ping', {
          method: 'GET',
          headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
        })
      ).status,
    ).toBe(200)

    expect(
      (
        await app.request('https://hotsauce.acme.test/api/mutate', {
          method: 'POST',
          headers: { authorization: 'Bearer hth_tok', origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(200)

    expect(
      (
        await app.request('https://hotsauce.acme.test/api/form/abc/answer', {
          method: 'POST',
          headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
        })
      ).status,
    ).toBe(200)
  })

  it('blocks http scheme downgrade when PUBLIC_URL is https, including behind TLS termination', async () => {
    const app = makeApp('https://hotsauce.acme.test')
    const downgraded = await app.request('https://hotsauce.acme.test/api/mutate', {
      method: 'POST',
      headers: { host: 'hotsauce.acme.test', origin: 'http://hotsauce.acme.test' },
    })
    expect(downgraded.status).toBe(403)

    const behindProxy = await app.request('http://hotsauce.acme.test/api/mutate', {
      method: 'POST',
      headers: { host: 'hotsauce.acme.test', origin: 'http://hotsauce.acme.test' },
    })
    expect(behindProxy.status).toBe(403)
  })
})

describe('admin key-test internal host SSRF guard', () => {
  it('refuses state.hotsauce, trailing-dot localhost, IPv4-mapped IPv6, and metadata endpoints before fetching', async () => {
    let called = false
    const fakeFetch: typeof fetch = async () => {
      called = true
      return new Response('ok')
    }
    const r1 = await testStorage(
      {
        endpoint: 'http://state.hotsauce',
        region: 'auto',
        accountId: '',
        accessKeyId: 'k',
        bucket: 'b',
        secretAccessKey: 's',
      },
      fakeFetch,
    )
    expect(r1.ok).toBe(false)
    expect(r1.message).toMatch(/reserved/)

    for (const target of [
      'http://169.254.169.254',
      'http://localhost.:3000',
      'http://[::ffff:169.254.169.254]',
      'http://[::ffff:0:169.254.169.254]',
      'http://[64:ff9b::169.254.169.254]',
      'http://[64:ff9b:1::169.254.169.254]',
      'http://[fd00:ec2::254]',
    ]) {
      const r = await testForgejo(target, 'org', 'tok', fakeFetch)
      expect(r.ok, target).toBe(false)
      expect(r.message, target).toMatch(/reserved/)
    }
    expect(called).toBe(false)
  })
})
