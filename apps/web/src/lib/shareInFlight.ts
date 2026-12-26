// One request for readers that ask the same thing at the same moment (docs/PLAN-speed-cost-hunt.md).
//
// Only the pending promise is shared, never a result: the entry goes as soon as the request
// settles, so the next ask always reaches the server. The key includes the sign-in epoch, so a
// sign-out or another member while a request is pending never joins the earlier member's request.

import { copyEpoch } from './deviceCopy'

const pending = new Map<string, Promise<unknown>>()

/** `load()`, or the same call already in flight for `key` in this sign-in. */
export function shareInFlight<T>(key: string, load: () => Promise<T>): Promise<T> {
  const id = `${copyEpoch()} ${key}`
  const inFlight = pending.get(id) as Promise<T> | undefined
  if (inFlight) return inFlight
  const request = load().finally(() => {
    if (pending.get(id) === request) pending.delete(id)
  })
  pending.set(id, request)
  return request
}
