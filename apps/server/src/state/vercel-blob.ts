import { BlobNotFoundError, del, get, list, put } from '@vercel/blob'
import type { StateRemote } from './remote.js'

const STATE_PREFIX = 'state/'

/**
 * Throwaway spike adapter: mirrors Hotsauce's durable DATA_DIR files to a private Vercel Blob
 * store (`BLOB_READ_WRITE_TOKEN` or Vercel OIDC + `BLOB_STORE_ID`).
 */
export class VercelBlobStateRemote implements StateRemote {
  readonly #prefix: string

  constructor(prefix = STATE_PREFIX) {
    this.#prefix = prefix.endsWith('/') ? prefix : `${prefix}/`
  }

  #pathname(key: string): string {
    return `${this.#prefix}${key}`
  }

  async list(): Promise<string[]> {
    const keys: string[] = []
    let cursor: string | undefined
    while (true) {
      const page = await list({
        prefix: this.#prefix,
        limit: 1000,
        ...(cursor ? { cursor } : {}),
      })
      for (const blob of page.blobs) {
        if (blob.pathname.startsWith(this.#prefix)) {
          keys.push(blob.pathname.slice(this.#prefix.length))
        }
      }
      if (!page.hasMore || !page.cursor) break
      cursor = page.cursor
    }
    return keys.sort()
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await get(this.#pathname(key), { access: 'private', useCache: false })
    if (!res || res.statusCode !== 200 || !res.stream) return null
    return new Uint8Array(await new Response(res.stream).arrayBuffer())
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    await put(this.#pathname(key), Buffer.from(body), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/octet-stream',
    })
  }

  async delete(key: string): Promise<void> {
    try {
      await del(this.#pathname(key))
    } catch (err) {
      if (err instanceof BlobNotFoundError) return
      throw err
    }
  }
}
