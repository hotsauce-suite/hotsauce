// Writes Brotli (.br) and gzip (.gz) copies next to the built web app's text files, so the server
// can send them compressed without compressing on every request (apps/server/src/webStatic.ts).
// Runs after `vite build`: node scripts/precompress.mjs [dist]
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

const brotli = promisify(brotliCompress)
const gz = promisify(gzip)

const TEXT = /\.(?:js|mjs|css|html|svg|json|wasm)$/
// Smaller files gain too little to be worth a second request path.
const MIN_BYTES = 1024
// Quality 9 is within a few percent of 11 at a fraction of the build time.
const BROTLI_QUALITY = 9
// gzip only matters to browsers on plain HTTP (they never offer Brotli there). Big on-demand
// files (OCR and office wasm) get Brotli only, which keeps about 12 MiB out of the image.
const MAX_GZIP_BYTES = 256 * 1024

async function precompress(dist) {
  const files = await textFiles(dist)
  let raw = 0
  let br = 0
  let n = 0
  // zlib's async calls run on libuv's thread pool, so a handful at a time use every core.
  const queue = [...files]
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const data = await readFile(file)
      const [b, g] = await Promise.all([
        brotli(data, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
            [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
          },
        }),
        data.length <= MAX_GZIP_BYTES ? gz(data, { level: 9 }) : null,
      ])
      // A copy no smaller than the file is no use (some wasm and svg).
      if (b.length < data.length) await writeFile(`${file}.br`, b)
      if (g && g.length < data.length) await writeFile(`${file}.gz`, g)
      raw += data.length
      br += Math.min(b.length, data.length)
      n++
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return { files: n, raw, br }
}

async function textFiles(dist) {
  const out = []
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !TEXT.test(entry.name)) continue
    const file = path.join(entry.parentPath, entry.name)
    // The server rewrites the app shell at startup (the organization's name), so a copy of the
    // built one would be wrong.
    if (file === path.join(dist, 'index.html')) continue
    if ((await stat(file)).size < MIN_BYTES) continue
    out.push(file)
  }
  return out
}

const dist = path.resolve(process.argv[2] ?? 'dist')
const started = Date.now()
const { files, raw, br } = await precompress(dist)
const kib = (n) => `${Math.round(n / 1024).toLocaleString('en-US')} KiB`
console.log(
  `precompressed ${files} files (${kib(raw)} → ${kib(br)} Brotli) in ${((Date.now() - started) / 1000).toFixed(1)} s`,
)
