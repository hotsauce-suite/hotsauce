import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import spec from './model.json' with { type: 'json' }

/**
 * The model search by meaning runs (docs/PLAN-search-by-meaning.md): BAAI's bge-small-en-v1.5 (MIT
 * licence), as the 8-bit ONNX export in Xenova/bge-small-en-v1.5, pinned to one revision and
 * checked file by file (model.json, which the Docker build's scripts/fetch-search-model.mjs reads
 * too). Changing the model changes `id`, and every vector is made again.
 */
export const MODEL: {
  id: string
  dims: number
  /** Words the model was trained to see in front of a search, never in front of a passage. */
  queryPrefix: string
  maxTokens: number
  base: string
  files: Array<{ name: string; remote: string; sha256: string }>
} = spec

const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

/** The folder holding `MODEL`'s files under a models folder. */
export function modelDir(modelsDir: string): string {
  return path.join(modelsDir, MODEL.id)
}

function sha256Of(file: string): string | null {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

/** Whether every file of the model is in `dir` with the right contents. */
export function hasModel(dir: string): boolean {
  return MODEL.files.every((f) => sha256Of(path.join(dir, f.name)) === f.sha256)
}

/**
 * Makes sure the model is in `dir`, downloading each missing or damaged file once. A file is moved
 * into place only after its SHA-256 matches, so a cut-off download is never used.
 */
export async function ensureModel(dir: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  fs.mkdirSync(dir, { recursive: true })
  for (const file of MODEL.files) {
    const target = path.join(dir, file.name)
    if (sha256Of(target) === file.sha256) continue
    const res = await fetchImpl(`${MODEL.base}/${file.remote}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`Downloading ${file.remote} failed: HTTP ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    const got = createHash('sha256').update(bytes).digest('hex')
    if (got !== file.sha256)
      throw new Error(`${file.remote} is not the expected file (sha256 ${got})`)
    const partial = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.partial`
    try {
      fs.writeFileSync(partial, bytes)
      fs.renameSync(partial, target)
    } catch (err) {
      try {
        fs.rmSync(partial, { force: true })
      } catch {
        // Ignore cleanup failure
      }
      throw err
    }
  }
}
