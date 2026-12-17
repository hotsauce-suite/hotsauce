import type { PptxExportRequest } from '../download/toPptx'
import {
  loadOffice,
  PasswordRequiredError,
  runOfficeWasm,
  runWritePptxWasm,
  WrongPasswordError,
} from './readOffice'

type OfficeWorkerRequest =
  | { op: 'read'; kind: number; data: ArrayBuffer; password?: string | undefined }
  | { op: 'writePptx'; request: PptxExportRequest }

type OfficeWorkerReply =
  | { ok: true; value: unknown }
  | { ok: false; error: string; code?: string | undefined }

self.addEventListener('message', (event: MessageEvent<OfficeWorkerRequest>) => {
  const msg = event.data
  void loadOffice()
    .then((module) =>
      msg.op === 'writePptx'
        ? runWritePptxWasm(module, msg.request)
        : runOfficeWasm(module, msg.kind, msg.data, msg.password),
    )
    .then(
      (value) => {
        if (value instanceof Uint8Array) {
          self.postMessage({ ok: true, value } satisfies OfficeWorkerReply, {
            transfer: [value.buffer],
          })
        } else {
          self.postMessage({ ok: true, value } satisfies OfficeWorkerReply)
        }
      },
      (err: unknown) => {
        const code =
          err instanceof PasswordRequiredError
            ? 'password_required'
            : err instanceof WrongPasswordError
              ? 'wrong_password'
              : undefined
        self.postMessage({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'the file is damaged, too large, or uses something the reader doesn’t understand',
          code,
        } satisfies OfficeWorkerReply)
      },
    )
})
