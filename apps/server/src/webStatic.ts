import { existsSync } from 'node:fs'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Context, MiddlewareHandler } from 'hono'

/**
 * The built web app's files. The web build writes `.br` and `.gz` copies next to its text files
 * (apps/web/scripts/precompress.mjs); a browser that accepts one gets it, with Content-Encoding
 * and Vary set, so a server with no proxy in front still sends compressed scripts. A range
 * request always gets the file as built, so byte offsets mean what the client thinks they mean.
 */
export function serveBuiltFiles(
  root: string,
  onFound: (file: string, c: Context) => void,
): MiddlewareHandler {
  const found = (file: string, c: Context) => {
    // The plain file of one that has compressed copies varies on Accept-Encoding too, so a shared
    // cache doesn't hand it to everyone (serveStatic sets Vary only on the compressed answer).
    // (`file` is the copy actually sent; reading c.res here would detach the response.)
    if (!/\.(?:br|gz)$/.test(file) && hasCompressedCopy(file)) {
      c.header('Vary', 'Accept-Encoding', { append: true })
    }
    onFound(file, c)
  }
  const compressed = serveStatic({ root, precompressed: true, onFound: found })
  const plain = serveStatic({ root, onFound: found })
  return (c, next) => (c.req.header('Range') ? plain(c, next) : compressed(c, next))
}

function hasCompressedCopy(file: string): boolean {
  return existsSync(`${file}.br`) || existsSync(`${file}.gz`)
}
