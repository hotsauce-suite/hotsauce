// What the double-bracket links on one page point at (docs/PLAN-double-bracket-links.md). The
// server says, per member; this asks once for all the links on screen and keeps the answers for
// as long as the page is open.

import type { LinkResolution, WikiLink } from '@hotsauce/format'
import { type LinkRef, mentionsApi } from '../api/mentions'

/** Links wanted within this long are asked about together. */
const GATHER_MS = 30
/** An answer is asked for again after this, as names and files change; it shows until then. */
const FRESH_MS = 60_000
/** After a failure (offline), how long until the next try. */
const RETRY_MS = 5_000
const MAX_PER_REQUEST = 500

const keyOf = (link: LinkRef) => `${link.target}\n${link.text ?? ''}`

/** What a link says about itself, without where it is written. */
export function refOfLink(link: {
  target: string
  text?: WikiLink['text'] | undefined
  heading?: WikiLink['heading'] | undefined
}): LinkRef {
  return {
    target: link.target,
    ...(link.text ? { text: link.text } : {}),
    ...(link.heading ? { heading: link.heading } : {}),
  }
}

export class WikiLinks {
  #space: string
  readonly #answers = new Map<string, { answer: LinkResolution | null; askAgainAt: number }>()
  readonly #wanted = new Map<string, LinkRef>()
  readonly #listeners = new Set<() => void>()
  #timer: ReturnType<typeof setTimeout> | null = null

  constructor(space: string) {
    this.#space = space
  }

  get space(): string {
    return this.#space
  }

  /** A live note can switch between Personal and Team while it is open. */
  setSpace(space: string): void {
    if (space === this.#space) return
    this.#space = space
    this.refresh()
  }

  /** What is known about a link now; null until the server has answered, which listeners hear. */
  get(link: LinkRef): LinkResolution | null {
    const key = keyOf(link)
    const had = this.#answers.get(key)
    if (!had || had.askAgainAt <= Date.now()) {
      this.#wanted.set(key, { target: link.target, ...(link.text ? { text: link.text } : {}) })
      this.#timer ??= setTimeout(() => void this.#gather(), GATHER_MS)
    }
    return had?.answer ?? null
  }

  /** Asks about one link now, for a click. */
  async ask(link: LinkRef): Promise<LinkResolution> {
    const [answer] = await this.#ask([link])
    return answer ?? { status: 'none' }
  }

  /** Forgets every answer: something was created, moved or linked. */
  refresh(): void {
    for (const kept of this.#answers.values()) kept.askAgainAt = 0
    this.#changed()
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async #gather(): Promise<void> {
    this.#timer = null
    const links = [...this.#wanted.values()]
    this.#wanted.clear()
    for (let i = 0; i < links.length; i += MAX_PER_REQUEST) {
      const some = links.slice(i, i + MAX_PER_REQUEST)
      await this.#ask(some).catch(() => {
        const askAgainAt = Date.now() + RETRY_MS
        for (const link of some) {
          const answer = this.#answers.get(keyOf(link))?.answer ?? null
          this.#answers.set(keyOf(link), { answer, askAgainAt })
        }
      })
    }
  }

  async #ask(links: LinkRef[]): Promise<LinkResolution[]> {
    const space = this.#space
    const answers = await mentionsApi.resolve(space, links)
    if (space !== this.#space) return answers
    let changed = false
    links.forEach((link, i) => {
      const answer = answers[i]
      if (!answer) return
      const before = this.#answers.get(keyOf(link))?.answer
      changed ||= JSON.stringify(before) !== JSON.stringify(answer)
      this.#answers.set(keyOf(link), { answer, askAgainAt: Date.now() + FRESH_MS })
    })
    if (changed) this.#changed()
    return answers
  }

  #changed(): void {
    for (const listener of this.#listeners) listener()
  }
}
