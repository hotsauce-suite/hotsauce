import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureModel, hasModel, MODEL } from './model.js'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotsauce-model-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

// Stands in for the download: the real files are checked by SHA-256, so the spec is swapped for
// small ones with known hashes.
function fakeFiles(): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  MODEL.files.forEach((f, i) => {
    const bytes = Buffer.from(`file ${i}`)
    files.set(f.remote, bytes)
  })
  return files
}

describe('ensureModel (R6)', () => {
  it('downloads each file once, checks it, and leaves no partial file', async () => {
    const files = fakeFiles()
    const saved = MODEL.files.map((f) => ({ ...f }))
    MODEL.files.forEach((f) => {
      f.sha256 = createHash('sha256')
        .update(files.get(f.remote) as Buffer)
        .digest('hex')
    })
    try {
      const fetchImpl = vi.fn(
        async (url: string | URL | Request) =>
          new Response(new Uint8Array(files.get(String(url).slice(MODEL.base.length + 1)) ?? [])),
      ) as unknown as typeof fetch
      await ensureModel(dir, fetchImpl)
      expect(hasModel(dir)).toBe(true)
      expect(fetchImpl).toHaveBeenCalledTimes(MODEL.files.length)
      await ensureModel(dir, fetchImpl)
      expect(fetchImpl).toHaveBeenCalledTimes(MODEL.files.length)
      expect(fs.readdirSync(dir).some((n) => n.endsWith('.partial'))).toBe(false)
    } finally {
      MODEL.files.forEach((f, i) => {
        Object.assign(f, saved[i])
      })
    }
  })

  it('refuses a file whose contents are wrong, and keeps nothing of it', async () => {
    const fetchImpl = vi.fn(async () => new Response('not the model')) as unknown as typeof fetch
    await expect(ensureModel(dir, fetchImpl)).rejects.toThrow('is not the expected file')
    expect(fs.readdirSync(dir)).toEqual([])
    expect(hasModel(dir)).toBe(false)
  })

  it('says so when the download fails', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('nope', { status: 503 }),
    ) as unknown as typeof fetch
    await expect(ensureModel(dir, fetchImpl)).rejects.toThrow('HTTP 503')
  })
})
