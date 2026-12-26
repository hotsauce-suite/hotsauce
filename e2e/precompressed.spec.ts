import { expect, test } from '@playwright/test'

// The web build writes Brotli and gzip copies of its text files, and the server sends them to a
// browser that accepts them (apps/web/scripts/precompress.mjs, apps/server/src/webStatic.ts).
test('the built app is sent precompressed, never for a range or the app shell', async ({
  request,
}) => {
  const shell = await request.get('/', { headers: { 'Accept-Encoding': 'br, gzip' } })
  // The server writes the product name into the shell, so it goes out as rewritten.
  expect(shell.headers()['content-encoding']).toBeUndefined()
  const html = await shell.text()
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1] as string
  expect(script).toBeTruthy()

  const br = await request.get(script, {
    headers: { 'Accept-Encoding': 'gzip, deflate, br, zstd' },
  })
  expect(br.status()).toBe(200)
  expect(br.headers()['content-encoding']).toBe('br')
  expect(br.headers().vary).toBe('Accept-Encoding')
  expect(br.headers()['cache-control']).toBe('public, max-age=31536000, immutable')
  const source = await br.text()

  // Plain-HTTP browsers offer only gzip.
  const gz = await request.get(script, { headers: { 'Accept-Encoding': 'gzip, deflate' } })
  expect(gz.headers()['content-encoding']).toBe('gzip')
  expect(await gz.text()).toBe(source)

  const plain = await request.get(script, { headers: { 'Accept-Encoding': 'identity' } })
  expect(plain.headers()['content-encoding']).toBeUndefined()
  expect(await plain.text()).toBe(source)

  const ranged = await request.get(script, {
    headers: { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-99' },
  })
  expect(ranged.status()).toBe(206)
  expect(ranged.headers()['content-encoding']).toBeUndefined()
  expect(await ranged.body()).toEqual((await plain.body()).subarray(0, 100))
})
