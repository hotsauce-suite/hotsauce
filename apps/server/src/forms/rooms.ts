import { lookup } from 'node:dns/promises'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { z } from 'zod'
import { randomToken } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import { isPublicAddress } from '../links/fetch.js'

/**
 * Chat rooms that Hotsauce Forms posts new answers to (ARCHITECTURE §21.5). Each room is a
 * Slack-compatible incoming webhook: a chat app such as Slack gives every bot one per room, and Slack
 * itself works too. The webhook URL is a credential, so it lives on the volume, never in Git or an
 * API response; members see a room's name, admins also its last four characters.
 */

export const MAX_ROOMS = 20

const Room = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  /** Hotsauce keeps a searchable copy of the room (docs/PLAN-chat-context.md). */
  read: z.boolean().default(false),
})
const RoomsFile = z.object({ rooms: z.array(Room).default([]) })

export interface ChatRoom {
  id: string
  name: string
  /** The webhook's last four characters, so an admin can tell two apart. */
  last4: string
  /** The link is a bot's room address, so Hotsauce can read the room too. */
  readable: boolean
  /** Hotsauce reads the room for context. */
  read: boolean
}

/** A room Hotsauce reads: where its messages are, which carries the bot's key, so never sent out. */
export interface ReadTarget {
  id: string
  name: string
  messagesUrl: string
}

/**
 * A Campfire-style bot's room address (Campfire, Ember): `/rooms/<room>/<bot key>/slack` posts, and
 * `/rooms/<room>/<bot key>/messages` reads the room. Null for any other link (Slack's can't read).
 */
export function messagesUrlOf(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const m = /^\/rooms\/([^/.]+)\/([^/.]+)\/slack\/?$/.exec(parsed.pathname)
  if (!m || parsed.protocol !== 'https:') return null
  return `${parsed.origin}/rooms/${m[1]}/${m[2]}/messages`
}

/**
 * The chat server and room a Campfire-style bot address points to, without the bot key. Used when
 * replacing a room's link to tell a rotated bot key on the same room apart from a different room.
 */
export function roomIdentityOf(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const m = /^\/rooms\/([^/.]+)\/([^/.]+)\/slack\/?$/.exec(parsed.pathname)
  if (!m || parsed.protocol !== 'https:') return null
  return `${parsed.origin}/rooms/${m[1]}`
}

const view = (r: z.infer<typeof Room>): ChatRoom => ({
  id: r.id,
  name: r.name,
  last4: r.url.slice(-4),
  readable: messagesUrlOf(r.url) !== null,
  read: r.read && messagesUrlOf(r.url) !== null,
})

export class ChatRooms {
  readonly #file: string
  readonly #fetch: typeof fetch
  readonly #log: (message: string) => void
  readonly #resolve: (host: string) => Promise<string[]>

  constructor(opts: {
    dataDir: string
    fetch?: typeof fetch
    log?: (m: string) => void
    /** The addresses a hostname resolves to; tests pass a fake. */
    resolve?: (host: string) => Promise<string[]>
  }) {
    this.#resolve =
      opts.resolve ?? (async (host) => (await lookup(host, { all: true })).map((a) => a.address))
    this.#file = path.join(opts.dataDir, 'forms', 'rooms.json')
    this.#fetch = opts.fetch ?? fetch
    this.#log = opts.log ?? console.warn
  }

  list(): ChatRoom[] {
    return this.#read().map(view)
  }

  /** Switches reading a room for context on or off; only a bot's room address can be read. */
  setRead(id: string, read: boolean): ChatRoom {
    const rooms = this.#read()
    const room = rooms.find((r) => r.id === id)
    if (!room) throw new HotsauceError('not_found', 'No such room')
    if (read && messagesUrlOf(room.url) === null) {
      throw new HotsauceError(
        'bad_request',
        'Hotsauce can only read rooms whose link is a chat bot’s room address (it has /rooms/ in it). Slack webhook links can only post.',
      )
    }
    const next = { ...room, read }
    this.#write(rooms.map((r) => (r.id === id ? next : r)))
    return view(next)
  }

  /** The rooms to read, with their read addresses; a file that can't be read means none. */
  readTargets(): ReadTarget[] {
    let rooms: z.infer<typeof Room>[]
    try {
      rooms = this.#read()
    } catch (err) {
      this.#log(`chat: chat rooms file can't be read: ${err instanceof Error ? err.name : 'error'}`)
      return []
    }
    return rooms.flatMap((r) => {
      const messagesUrl = r.read ? messagesUrlOf(r.url) : null
      return messagesUrl ? [{ id: r.id, name: r.name, messagesUrl }] : []
    })
  }

  has(id: string): boolean {
    return this.#read().some((r) => r.id === id)
  }

  /**
   * Adds a room after posting "connected" to it, so a wrong link is refused with the reason
   * rather than saved and silently dropping every answer. Slack and Slack-compatible chat
   * addresses answer a good post with `ok`.
   */
  async add(name: string, url: string): Promise<ChatRoom> {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!clean) throw new HotsauceError('bad_request', 'Give the room a name')
    if (this.#read().length >= MAX_ROOMS) {
      throw new HotsauceError('bad_request', `At most ${MAX_ROOMS} rooms`)
    }
    const checked = await this.#validateAndTestUrl(
      url,
      'Forms is connected. New form answers will be posted here.',
    )
    const rooms = this.#read()
    if (rooms.length >= MAX_ROOMS) {
      throw new HotsauceError('bad_request', `At most ${MAX_ROOMS} rooms`)
    }
    const room = {
      id: randomToken(6),
      name: clean,
      url: checked,
      read: false,
    }
    this.#write([...rooms, room])
    return view(room)
  }

  /**
   * Replaces a room's webhook link in place, keeping its ID so Forms and Check-ins stay connected.
   * Reports whether the new link points at the same readable chat room (e.g. a rotated bot key) so
   * the caller knows whether to keep or drop the room's copied history.
   */
  async updateUrl(id: string, url: string): Promise<{ room: ChatRoom; sameSource: boolean }> {
    if (!this.#read().some((r) => r.id === id)) {
      throw new HotsauceError('not_found', 'No such room')
    }
    const checked = await this.#validateAndTestUrl(url, 'This chat room’s link was updated.')
    const rooms = this.#read()
    const existing = rooms.find((r) => r.id === id)
    if (!existing) throw new HotsauceError('not_found', 'No such room')
    const readable = messagesUrlOf(checked) !== null
    const oldIdentity = roomIdentityOf(existing.url)
    const newIdentity = roomIdentityOf(checked)
    const sameSource = readable && oldIdentity !== null && oldIdentity === newIdentity
    const next = {
      ...existing,
      url: checked,
      read: existing.read && readable,
    }
    this.#write(rooms.map((r) => (r.id === id ? next : r)))
    return { room: view(next), sameSource }
  }

  async #validateAndTestUrl(url: string, testMessage: string): Promise<string> {
    let parsed: URL
    try {
      parsed = new URL(url.trim())
    } catch {
      throw new HotsauceError('bad_request', 'That isn’t a web address')
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new HotsauceError('bad_request', 'The webhook link must start with https://')
    }
    // Only public chat services: never this server or anything on its private network.
    const host = parsed.hostname.replace(/\.+$/, '')
    const addresses = await this.#resolve(host.replace(/^\[|\]$/g, '')).catch(() => [] as string[])
    if (addresses.length === 0)
      throw new HotsauceError('bad_request', 'Couldn’t find that link’s server')
    if (isPrivateHost(host) || addresses.some(isPrivateHost)) {
      throw new HotsauceError('bad_request', 'That link points at a private address')
    }
    // Some chat apps' bots pages also offer a plain "message command" address, which takes text,
    // not a Slack message. Their Slack-compatible one ends in /slack.
    if (/\/rooms\/[^/]+\/[^/]+\/messages\/?$/.test(parsed.pathname)) {
      throw new HotsauceError(
        'bad_request',
        'That’s the bot’s message address. Use “Copy Slack-compatible webhook URL” instead (it ends in /slack).',
      )
    }
    let answer = ''
    let status = 0
    try {
      const res = await this.#fetch(parsed.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: testMessage }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'manual',
      })
      status = res.status
      answer = (await res.text()).slice(0, 200).trim()
    } catch {
      throw new HotsauceError('bad_request', 'Couldn’t reach that link. Check it and try again.')
    }
    if (status < 200 || status >= 300 || answer.toLowerCase() !== 'ok') {
      throw new HotsauceError(
        'bad_request',
        `That link didn’t take a test message (it answered ${status}). Copy the bot’s Slack-compatible webhook URL and try again.`,
      )
    }
    return parsed.toString()
  }

  remove(id: string): void {
    const rooms = this.#read()
    if (!rooms.some((r) => r.id === id)) throw new HotsauceError('not_found', 'No such room')
    this.#write(rooms.filter((r) => r.id !== id))
  }

  /** Posts Slack-formatted text; false (and a log line) when the room is gone or the post fails. */
  async post(id: string, text: string): Promise<boolean> {
    let room: z.infer<typeof Room> | undefined
    try {
      room = this.#read().find((r) => r.id === id)
    } catch (err) {
      this.#log(
        `forms: chat rooms file can't be read: ${err instanceof Error ? err.name : 'error'}`,
      )
      return false
    }
    if (!room) return false
    try {
      const host = new URL(room.url).hostname.replace(/\.+$/, '')
      const addresses = await this.#resolve(host.replace(/^\[|\]$/g, '')).catch(
        () => [] as string[],
      )
      if (addresses.length === 0 || isPrivateHost(host) || addresses.some(isPrivateHost)) {
        this.#log(`forms: chat room "${room.name}" points at a private address, not posting`)
        return false
      }
      const res = await this.#fetch(room.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'manual',
      })
      await res.body?.cancel()
      if (!res.ok) this.#log(`forms: chat room "${room.name}" answered ${res.status}`)
      return res.ok
    } catch (err) {
      this.#log(
        `forms: couldn't post to chat room "${room.name}": ${err instanceof Error ? err.name : 'error'}`,
      )
      return false
    }
  }

  #read(): z.infer<typeof Room>[] {
    if (!existsSync(this.#file)) return []
    return RoomsFile.parse(JSON.parse(readFileSync(this.#file, 'utf8'))).rooms
  }

  #write(rooms: z.infer<typeof Room>[]): void {
    mkdirSync(path.dirname(this.#file), { recursive: true })
    const tmp = `${this.#file}.${randomToken(4, 'hex')}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ rooms }, null, 2)}\n`, { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.#file)
  }
}

/** A hostname that names this machine or a private network: localhost, or a non-public IP literal. */
export function isPrivateHost(host: string): boolean {
  const h = host
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase()
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === 'state.hotsauce' ||
    h.endsWith('.state.hotsauce') ||
    h.endsWith('.internal') ||
    h.endsWith('.local')
  ) {
    return true
  }
  if (net.isIP(h) !== 0) return !isPublicAddress(h)
  return false
}
