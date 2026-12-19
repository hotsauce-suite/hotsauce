import { Hono } from 'hono'
import { z } from 'zod'
import { HotsauceError } from '../errors.js'
import { contentDisposition } from '../meetings/audio/index.js'
import type { AppDeps, AppEnv } from './env.js'
import { viaFor } from './tokens.js'
import { valid } from './validate.js'

const ListQuery = z.object({
  view: z.enum(['my-drive', 'recent', 'shared', 'shared-drives']).optional(),
  folderId: z.string().max(128).optional(),
  driveId: z.string().max(128).optional(),
  q: z.string().max(200).optional(),
  pageToken: z.string().max(512).optional(),
  filter: z.enum(['all', 'pdf', 'docs', 'tables', 'audio-video']).optional(),
})

const ImportBody = z.object({
  fileIds: z.array(z.string().min(1).max(128)).min(1).max(20),
  space: z.string().min(1).max(100),
  folder: z.string().max(400).optional(),
  exportAs: z.enum(['office', 'pdf']).optional(),
})

const DownloadBody = z.object({
  fileId: z.string().min(1).max(128),
  exportAs: z.enum(['office', 'pdf']).optional(),
})

const MAX_CLIENT_DOWNLOAD_BYTES = 100 * 1024 * 1024 // 100 MB for client-side converters (Docs, Tables, Links)

/** Google Drive read-only browsing and import routes (docs/PLAN-google-drive-import.md). */
export function googleDriveRoutes(deps: Pick<AppDeps, 'googleDrive' | 'files'>) {
  const { googleDrive, files } = deps
  return new Hono<AppEnv>()
    .get('/google-drive/status', async (c) => {
      return c.json(await googleDrive.status(c.get('principal')))
    })
    .get('/google-drive/files', valid('query', ListQuery), async (c) => {
      return c.json(await googleDrive.list(c.get('principal'), c.req.valid('query')))
    })
    .post('/google-drive/import', valid('json', ImportBody), async (c) => {
      const p = c.get('principal')
      const { fileIds, space, folder, exportAs } = c.req.valid('json')
      const imported = []
      const errors: Array<{ fileId: string; message: string }> = []
      for (const fileId of fileIds) {
        try {
          const dl = await googleDrive.download(p, { fileId, exportAs })
          const stored = await files.storeImportedFile(
            p,
            {
              space,
              folder: folder ?? '',
              name: dl.name,
              mime: dl.mime,
              bytes: dl.bytes,
            },
            viaFor(p),
          )
          imported.push(stored)
        } catch (err) {
          if (err instanceof HotsauceError && err.code === 'forbidden') throw err
          errors.push({
            fileId,
            message: err instanceof Error ? err.message : 'Couldn’t import that file',
          })
        }
      }
      if (imported.length === 0 && errors.length > 0) {
        throw new HotsauceError(
          'bad_request',
          errors[0]?.message ?? 'Couldn’t import from Google Drive',
        )
      }
      return c.json({ files: imported, errors })
    })
    .post('/google-drive/download', valid('json', DownloadBody), async (c) => {
      const p = c.get('principal')
      const { fileId, exportAs } = c.req.valid('json')
      const dl = await googleDrive.download(p, {
        fileId,
        exportAs,
        maxBytes: MAX_CLIENT_DOWNLOAD_BYTES,
      })
      return new Response(new Uint8Array(dl.bytes), {
        status: 200,
        headers: {
          'Content-Type': dl.mime,
          'Content-Length': String(dl.size),
          'Content-Disposition': contentDisposition(dl.name),
          'X-File-Name': encodeURIComponent(dl.name),
          'Cache-Control': 'private, no-store',
        },
      })
    })
}
