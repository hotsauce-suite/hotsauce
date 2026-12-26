import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { get as httpGet, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { serveBuiltFiles } from './webStatic.js'

const dirs: string[] = []
const servers: Server[] = []
afterEach(async () => {
  while (servers.length) {
    const server = servers.pop() as Server
    await new Promise((resolve) => server.close(resolve))
  }
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
}

/** A real Node server, as in production (@hono/node-server), read as raw bytes. */
async function listen(app: Hono) {
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as Server
  servers.push(server)
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo
  return {
    request: (url: string, init: { headers?: Record<string, string> } = {}) =>
      new Promise<Reply>((resolve, reject) => {
        httpGet({ host: '127.0.0.1', port, path: url, headers: init.headers }, (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          )
        }).on('error', reject)
      }),
  }
}

const JS = `export const greeting = ${JSON.stringify('hello '.repeat(400))}\n`

/** A built web app with one precompressed script, one plain script and an audio file. */
function builtApp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'hotsauce-web-static-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'assets'))
  mkdirSync(path.join(dir, 'music'))
  writeFileSync(path.join(dir, 'assets/app.js'), JS)
  writeFileSync(path.join(dir, 'assets/app.js.br'), brotliCompressSync(JS))
  writeFileSync(path.join(dir, 'assets/app.js.gz'), gzipSync(JS))
  writeFileSync(path.join(dir, 'assets/tiny.js'), 'export {}\n')
  writeFileSync(path.join(dir, 'music/song.mp3'), Buffer.alloc(4096, 7))
  const app = new Hono()
  app.get(
    '*',
    serveBuiltFiles(path.relative(process.cwd(), dir), (_file, c) => {
      c.header('Cache-Control', 'no-cache')
    }),
  )
  return listen(app)
}

describe('serveBuiltFiles', () => {
  it('sends the Brotli copy to a browser that accepts it', async () => {
    const res = await (await builtApp()).request('/assets/app.js', {
      headers: { 'Accept-Encoding': 'gzip, deflate, br, zstd' },
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('br')
    expect(res.headers.vary).toBe('Accept-Encoding')
    expect(res.headers['content-type']).toMatch(/^text\/javascript/)
    expect(res.headers['cache-control']).toBe('no-cache')
    const body = res.body
    expect(Number(res.headers['content-length'])).toBe(body.length)
    expect(body.length).toBeLessThan(JS.length / 10)
    expect(brotliDecompressSync(body).toString()).toBe(JS)
  })

  it('sends the gzip copy when Brotli is not accepted', async () => {
    const res = await (await builtApp()).request('/assets/app.js', {
      headers: { 'Accept-Encoding': 'gzip, deflate' },
    })
    expect(res.headers['content-encoding']).toBe('gzip')
    expect(res.headers.vary).toBe('Accept-Encoding')
    expect(gunzipSync(res.body).toString()).toBe(JS)
  })

  it('sends the file as built when no compression is accepted, still varying on it', async () => {
    const res = await (await builtApp()).request('/assets/app.js')
    expect(res.headers['content-encoding']).toBeUndefined()
    expect(res.headers.vary).toBe('Accept-Encoding')
    expect(res.body.toString()).toBe(JS)
  })

  it('never answers a range request with compressed bytes', async () => {
    const res = await (await builtApp()).request('/assets/app.js', {
      headers: { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-9' },
    })
    expect(res.status).toBe(206)
    expect(res.headers['content-encoding']).toBeUndefined()
    expect(res.headers['content-range']).toBe(`bytes 0-9/${JS.length}`)
    expect(res.body.toString()).toBe(JS.slice(0, 10))
  })

  it('leaves files without compressed copies alone, audio included', async () => {
    const app = await builtApp()
    for (const url of ['/assets/tiny.js', '/music/song.mp3']) {
      const res = await app.request(url, { headers: { 'Accept-Encoding': 'br, gzip' } })
      expect(res.status).toBe(200)
      expect(res.headers['content-encoding']).toBeUndefined()
      expect(res.headers.vary).toBeUndefined()
    }
    const ranged = await app.request('/music/song.mp3', {
      headers: { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-99' },
    })
    expect(ranged.status).toBe(206)
    expect(ranged.headers['content-encoding']).toBeUndefined()
  })
})
