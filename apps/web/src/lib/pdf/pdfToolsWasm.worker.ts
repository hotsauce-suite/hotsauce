import {
  loadPdfToolsWasm,
  PdfPasswordRequiredError,
  type PdfWorkerMessage,
  PdfWrongPasswordError,
  runPdfToolsWasm,
} from './pdfToolsWasm'

type WorkerReply =
  | { ok: true; value: unknown }
  | { ok: false; error: string; code?: string | undefined }

self.addEventListener('message', (event: MessageEvent<PdfWorkerMessage>) => {
  const msg = event.data
  void loadPdfToolsWasm()
    .then((module) => runPdfToolsWasm(module, msg))
    .then(
      (value) => {
        if (value instanceof Uint8Array) {
          self.postMessage({ ok: true, value } satisfies WorkerReply, {
            transfer: [value.buffer],
          })
        } else {
          self.postMessage({ ok: true, value } satisfies WorkerReply)
        }
      },
      (err: unknown) => {
        const code =
          err instanceof PdfPasswordRequiredError
            ? 'password_required'
            : err instanceof PdfWrongPasswordError
              ? 'wrong_password'
              : undefined
        self.postMessage({
          ok: false,
          error: err instanceof Error ? err.message : 'This PDF couldn’t be processed here.',
          code,
        } satisfies WorkerReply)
      },
    )
})
