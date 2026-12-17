// Web Worker running proof.wasm off the main UI thread so spellcheck and grammar checks
// never drop frames while typing in Docs.

import { runProofInProcess } from './proofWasm'

interface WorkerReq {
  id: number
  op: 'check' | 'suggest'
  payload: unknown
}

self.onmessage = async (event: MessageEvent<WorkerReq>) => {
  const { id, op, payload } = event.data
  try {
    const result = await runProofInProcess(op, payload)
    self.postMessage({ id, ok: true, result })
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : 'Proofing failed.',
    })
  }
}
