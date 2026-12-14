#!/usr/bin/env node
// Downloads search by meaning's model (docs/PLAN-search-by-meaning.md) into <models-dir>/<id>/,
// checking every file's SHA-256 against apps/server/src/embed/model.json. The Docker build runs it
// so images carry the model; a server without it downloads the same files on first use.
// Usage: node scripts/fetch-search-model.mjs <models-dir>
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const spec = JSON.parse(
  fs.readFileSync(path.join(here, '../apps/server/src/embed/model.json'), 'utf8'),
)
const target = process.argv[2]
if (!target) {
  console.error('Usage: node scripts/fetch-search-model.mjs <models-dir>')
  process.exit(2)
}
const dir = path.join(target, spec.id)
fs.mkdirSync(dir, { recursive: true })
for (const file of spec.files) {
  const out = path.join(dir, file.name)
  const sha = (buf) => createHash('sha256').update(buf).digest('hex')
  if (fs.existsSync(out) && sha(fs.readFileSync(out)) === file.sha256) continue
  let bytes
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${spec.base}/${file.remote}`, {
        signal: AbortSignal.timeout(5 * 60_000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      bytes = Buffer.from(await res.arrayBuffer())
      break
    } catch (err) {
      if (attempt >= 4) throw new Error(`Downloading ${file.remote} failed: ${err}`)
      await new Promise((r) => setTimeout(r, attempt * 2000))
    }
  }
  if (sha(bytes) !== file.sha256) throw new Error(`${file.remote} is not the expected file`)
  fs.writeFileSync(out, bytes)
  console.log(`${spec.id}/${file.name}: ${bytes.length} bytes`)
}
