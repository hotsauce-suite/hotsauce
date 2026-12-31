import { StateMirror } from './mirror.js'
import { HttpStateRemote, type StateRemote } from './remote.js'
import { VercelBlobStateRemote } from './vercel-blob.js'

export { isDurable, StateMirror } from './mirror.js'
export { ensurePushKeys } from './push-keys.js'
export { HttpStateRemote, MemoryStateRemote, type StateRemote } from './remote.js'
export { ensureSealKey } from './seal-key.js'
export { VercelBlobStateRemote } from './vercel-blob.js'

export interface OpenedStateMirror {
  mirror: StateMirror
  kind: 'http' | 'vercel-blob'
  restoredCount: number
  remote: StateRemote
}

/**
 * With STATE_URL (or Vercel Blob) set, restores DATA_DIR's durable files from the store and returns
 * the running mirror; without either, null and nothing is contacted (R6).
 */
export async function openStateMirror(
  env: Record<string, string | undefined>,
  dataDir: string,
  opts: { attempts?: number; delayMs?: number } = {},
): Promise<StateMirror | null> {
  const opened = await openStateMirrorDetailed(env, dataDir, opts)
  return opened ? opened.mirror : null
}

export async function openStateMirrorDetailed(
  env: Record<string, string | undefined>,
  dataDir: string,
  opts: { attempts?: number; delayMs?: number } = {},
): Promise<OpenedStateMirror | null> {
  let remote: StateRemote
  let kind: 'http' | 'vercel-blob'
  if (env.STATE_URL) {
    remote = new HttpStateRemote(env.STATE_URL, env.STATE_TOKEN || undefined)
    kind = 'http'
  } else if (env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID) {
    remote = new VercelBlobStateRemote()
    kind = 'vercel-blob'
  } else {
    return null
  }
  const intervalMs = Number(env.STATE_SYNC_MS) > 0 ? Number(env.STATE_SYNC_MS) : 15_000
  const mirror = new StateMirror({
    dataDir,
    remote,
    intervalMs,
  })
  const attempts = opts.attempts ?? 12
  let restoredCount = 0
  for (let i = 1; ; i++) {
    try {
      restoredCount = await mirror.restore()
      console.log(`State restored from the store (${kind}): ${restoredCount} file(s)`)
      break
    } catch (err) {
      if (i >= attempts)
        throw new Error(`Can't reach the state store (${kind}): ${(err as Error).message}`)
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 5_000))
    }
  }
  mirror.start()
  return { mirror, kind, restoredCount, remote }
}
