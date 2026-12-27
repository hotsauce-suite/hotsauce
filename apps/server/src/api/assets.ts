import { assetPath, newId } from '@hotsauce/format'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { HotsauceError } from '../errors.js'
import { formatCommitMessage, GitError } from '../git/index.js'
import { type AppDeps, type AppEnv, authorOf } from './env.js'
import { afterCommit, readablePath } from './save.js'
import { PathParam, valid } from './validate.js'

export const MAX_ASSET_BYTES = 10 * 1024 * 1024
/** One request may carry several files, saved in one commit (an imported deck's pictures, say). */
export const MAX_ASSETS_PER_REQUEST = 25
// The whole request stays under the global 12 MB body cap (api/middleware.ts); this route's own
// limit only answers an oversized body with the 10 MB message sooner.
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024

function tooLarge(): never {
  throw new HotsauceError('bad_request', 'Files are limited to 10 MB', { status: 413 })
}

/** Every `file` field, in the order sent. One field comes back alone, several as an array. */
function filesOf(body: Record<string, unknown>): File[] | null {
  const field = body.file
  const files = Array.isArray(field) ? field : [field]
  return files.length > 0 && files.every((f) => f instanceof File) ? (files as File[]) : null
}

// Types a browser may render inline. Anything else is served as a download.
const INLINE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  md: 'text/plain; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
}

export function assetRoutes(deps: AppDeps) {
  const { git } = deps
  return new Hono<AppEnv>()
    .basePath('/spaces/:space')
    .post('/assets', bodyLimit({ maxSize: MAX_UPLOAD_BYTES, onError: tooLarge }), async (c) => {
      const space = c.req.param('space')
      const files = filesOf(await c.req.parseBody({ all: true }))
      if (files === null) {
        throw new HotsauceError('bad_request', 'Send the upload as multipart form field "file"')
      }
      if (files.length > MAX_ASSETS_PER_REQUEST) {
        throw new HotsauceError(
          'bad_request',
          `Send at most ${MAX_ASSETS_PER_REQUEST} files in one upload`,
        )
      }
      if (files.some((file) => file.size > MAX_ASSET_BYTES)) tooLarge()
      // A fresh id per file, so two files with the same name never share a path.
      const now = new Date()
      const changes = await Promise.all(
        files.map(async (file) => ({
          path: assetPath(file.name, now, newId()),
          content: new Uint8Array(await file.arrayBuffer()),
        })),
      )
      const names = files.map((file) => file.name.replace(/\s+/g, ' ').trim())
      // One commit, so a batch is saved whole or not at all.
      const result = await git.commit(space, {
        changes,
        author: authorOf(c.get('principal')),
        message: formatCommitMessage(
          names.length === 1
            ? { app: 'docs', verb: 'add asset', title: names[0] ?? '' }
            : {
                app: 'docs',
                verb: 'add assets',
                title: `${names[0] ?? ''} and ${names.length - 1} more`,
              },
        ),
      })
      const paths = changes.map((change) => change.path)
      await afterCommit(deps, space, paths[0] ?? '', result)
      // A single file keeps its original answer; several answer in the order they were sent.
      return files.length === 1 ? c.json({ path: paths[0] }) : c.json({ paths })
    })
    .get('/raw', valid('query', z.object({ path: PathParam })), async (c) => {
      const space = c.req.param('space')
      const path = readablePath(c.req.valid('query').path)
      // The blob id is the content's hash, so a matching ETag means the bytes are unchanged. The
      // URL names a path, whose bytes can change, so the browser revalidates every time (a 304).
      const headersFor = (blobOid: string): Record<string, string> => ({
        ETag: `"${blobOid}"`,
        'Cache-Control': 'private, no-cache',
        'X-Content-Type-Options': 'nosniff',
        // Files come from the repo, which anyone with push access can write: never let one
        // run script in Hotsauce's origin (an SVG opened directly, say).
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      })
      const ifNoneMatch = c.req.header('if-none-match')
      if (ifNoneMatch !== undefined) {
        // Revalidating: the blob id alone (one ls-tree, no bytes) answers an unchanged file.
        // A failed read (a space with no commits yet) falls through to readBlob, which answers.
        const oids = await git.blobOids(space, 'HEAD', [path]).catch((err: unknown) => {
          if (err instanceof GitError) return new Map<string, string>()
          throw err
        })
        const [current] = oids.values()
        if (current !== undefined && ifNoneMatch === `"${current}"`) {
          return c.body(null, 304, headersFor(current))
        }
      }
      const { content, blobOid } = await git.readBlob(space, path)
      const headers = headersFor(blobOid)
      if (ifNoneMatch === headers.ETag) return c.body(null, 304, headers)
      const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
      const type = INLINE_TYPES[ext]
      headers['Content-Type'] = type ?? 'application/octet-stream'
      if (type === undefined) headers['Content-Disposition'] = 'attachment'
      return c.body(new Uint8Array(content), 200, headers)
    })
}
