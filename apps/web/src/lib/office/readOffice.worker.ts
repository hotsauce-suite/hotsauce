import { loadOffice, runOfficeWasm } from './readOffice'

interface OfficeWorkerRequest {
  kind: number
  data: ArrayBuffer
}

type OfficeWorkerReply = { ok: true; deck: unknown } | { ok: false; error: string }

self.addEventListener('message', (event: MessageEvent<OfficeWorkerRequest>) => {
  const { kind, data } = event.data
  void loadOffice()
    .then((module) => runOfficeWasm(module, kind, data))
    .then(
      (deck) => self.postMessage({ ok: true, deck } satisfies OfficeWorkerReply),
      (err: unknown) =>
        self.postMessage({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'the file is damaged, too large, or uses something the reader doesn’t understand',
        } satisfies OfficeWorkerReply),
    )
})
