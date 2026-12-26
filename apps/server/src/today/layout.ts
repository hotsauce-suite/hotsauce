// The member's Today layout (ARCHITECTURE §16.4): `.hearth/today.json` in their personal space.
// The file is the truth; nothing about it is indexed.

import {
  defaultTodayLayout,
  offerForYou,
  offerGettingStarted,
  parseTodayLayout,
  serializeTodayLayout,
  TODAY_LAYOUT_PATH,
  type TodayLayout,
  TodayLayoutError,
} from '@hotsauce/format'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import { formatCommitMessage, type GitStore } from '../git/index.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'

export interface TodayLayoutsDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  /** Saves the git read on every Today load; pass the one the server shares. */
  cache?: HeadFileCache
}

export interface TodayLayoutView {
  layout: TodayLayout
  /** False until the member saves one: they see the default. */
  saved: boolean
}

export class TodayLayouts {
  readonly #deps: TodayLayoutsDeps

  constructor(deps: TodayLayoutsDeps) {
    this.#deps = deps
  }

  async get(principal: Principal): Promise<TodayLayoutView> {
    const space = await this.#personalSpace(principal)
    // Nowhere to save, so nothing they could hide or finish: no Getting started.
    if (!space) return { layout: offerForYou(defaultTodayLayout()), saved: false }
    const content = await this.#read(space)
    if (content === null)
      return { layout: offerGettingStarted(offerForYou(defaultTodayLayout())), saved: false }
    try {
      // A layout saved before Getting started existed is offered it once (PLAN-getting-started F4).
      return { layout: offerGettingStarted(offerForYou(parseTodayLayout(content))), saved: true }
    } catch (err) {
      // A hand-edited file that no longer parses: show the default rather than an empty Today.
      if (err instanceof TodayLayoutError)
        return { layout: offerGettingStarted(offerForYou(defaultTodayLayout())), saved: false }
      throw err
    }
  }

  /** Validates (dropping tiles it doesn't know) and commits; saving the same layout is a no-op. */
  async save(principal: Principal, input: unknown): Promise<TodayLayoutView> {
    let layout: TodayLayout
    try {
      layout = parseTodayLayout(input)
    } catch (err) {
      if (err instanceof TodayLayoutError) throw new HotsauceError('bad_request', err.message)
      throw err
    }
    const space = await this.#personalSpace(principal)
    if (!space)
      throw new HotsauceError(
        'bad_request',
        'You have no personal space to save your Today layout in',
      )
    const content = serializeTodayLayout(layout)
    const current = await this.#deps.git.readFile(space, TODAY_LAYOUT_PATH).catch(() => null)
    if (current?.content !== content) {
      await this.#deps.git.commit(space, {
        changes: [{ path: TODAY_LAYOUT_PATH, content }],
        author: { name: principal.name, email: principal.email },
        message: formatCommitMessage({ app: 'today', verb: 'arrange', title: 'Today' }),
      })
      this.#deps.cache?.clear(space, TODAY_LAYOUT_PATH)
      await this.#deps.syncer.afterHeadChanged(space)
    }
    // As the file now reads, with its Getting started mark.
    return { layout: parseTodayLayout(content), saved: true }
  }

  /** The file's text, or null when there is none. */
  async #read(space: string): Promise<string | null> {
    const { git, cache } = this.#deps
    if (cache) return cache.readFile(git, space, TODAY_LAYOUT_PATH)
    try {
      return (await git.readFile(space, TODAY_LAYOUT_PATH)).content
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') return null
      throw err
    }
  }

  async #personalSpace(principal: Principal): Promise<string | null> {
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    return spaces.find((s) => s.kind === 'personal')?.name ?? null
  }
}
