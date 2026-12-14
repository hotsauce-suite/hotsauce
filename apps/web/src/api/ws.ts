import { getAuthHeaders } from './client'
import type { ServerEvent } from './types'

export type ChangedEvent = Extract<ServerEvent, { type: 'changed' }>
export type ConflictEvent = Extract<ServerEvent, { type: 'conflict' }>
export type MacAppEvent = Extract<ServerEvent, { type: 'mac-app' }>

export type SocketAuthMessage = { type: 'auth'; token: string } | { type: 'auth'; devUser: string }

const MAX_BACKOFF_MS = 30_000
/** Close code the server uses when the auth message is missing or invalid. */
export const AUTH_FAILED_CLOSE_CODE = 4401

export function socketUrl(): string {
  const url = new URL('/ws', window.location.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/**
 * Browsers can't set headers on a WebSocket and query strings end up in access logs, so the
 * credentials go in the first message instead. Derived from the same headers HTTP calls use,
 * fetched fresh on every (re)connect because Clerk tokens are short-lived.
 */
export function authMessage(headers: Record<string, string>): SocketAuthMessage | null {
  const bearer = headers.authorization ?? headers.Authorization
  if (bearer?.startsWith('Bearer ')) return { type: 'auth', token: bearer.slice('Bearer '.length) }
  const devUser = headers['x-hearth-dev-user']
  if (devUser) return { type: 'auth', devUser }
  return null
}

export class HotsauceSocket {
  private socket: WebSocket | null = null
  private stopped = true
  private attempts = 0
  private everReady = false
  /** The last auth was refused: the next connect asks for a fresh token, once. */
  private freshAuth = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly changed = new Set<(event: ChangedEvent) => void>()
  private readonly conflict = new Set<(event: ConflictEvent) => void>()
  private readonly reconnect = new Set<() => void>()
  private readonly macApp = new Set<(event: MacAppEvent) => void>()

  private readonly onWake = () => {
    if (this.stopped || this.socket) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.attempts = 0
    this.connect()
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    if (typeof window !== 'undefined') window.addEventListener('online', this.onWake)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onWake)
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onWake)
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', this.onWake)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const socket = this.socket
    this.socket = null
    socket?.close()
  }

  /** A new Mac app build is out. */
  onMacApp(listener: (event: MacAppEvent) => void): () => void {
    this.macApp.add(listener)
    return () => this.macApp.delete(listener)
  }

  onChanged(listener: (event: ChangedEvent) => void): () => void {
    this.changed.add(listener)
    return () => this.changed.delete(listener)
  }

  onConflict(listener: (event: ConflictEvent) => void): () => void {
    this.conflict.add(listener)
    return () => this.conflict.delete(listener)
  }

  /** Fires when a dropped connection is ready again; events may have been missed meanwhile. */
  onReconnect(listener: () => void): () => void {
    this.reconnect.add(listener)
    return () => this.reconnect.delete(listener)
  }

  private connect(): void {
    if (this.stopped) return
    const socket = new WebSocket(socketUrl())
    this.socket = socket
    socket.addEventListener('open', () => void this.authenticate(socket))
    socket.addEventListener('message', (event) => this.handle(event.data))
    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return
      this.socket = null
      // A refused token may only have gone stale (a Mac waking from sleep): try once more with a
      // fresh one. Refused again, it won't succeed on retry; wait until sign-in restarts it.
      if (event.code === AUTH_FAILED_CLOSE_CODE) {
        if (this.freshAuth) {
          this.freshAuth = false
          this.stop()
          return
        }
        this.freshAuth = true
        this.connect()
        return
      }
      this.scheduleReconnect()
    })
  }

  private async authenticate(socket: WebSocket): Promise<void> {
    const message = authMessage(await getAuthHeaders(this.freshAuth ? { fresh: true } : undefined))
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return
    if (!message) {
      socket.close()
      return
    }
    socket.send(JSON.stringify(message))
  }

  private scheduleReconnect(): void {
    if (this.stopped) return
    const base = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts)
    const delay = Math.round(base * (0.75 + Math.random() * 0.5))
    this.attempts += 1
    this.timer = setTimeout(() => {
      this.timer = null
      this.connect()
    }, delay)
  }

  private handle(data: unknown): void {
    if (typeof data !== 'string') return
    let event: ServerEvent | { type: 'ready' }
    try {
      event = JSON.parse(data) as ServerEvent | { type: 'ready' }
    } catch {
      return
    }
    if (event.type === 'ready') {
      this.attempts = 0
      this.freshAuth = false
      if (this.everReady) for (const listener of this.reconnect) listener()
      this.everReady = true
    }
    if (event.type === 'changed') for (const listener of this.changed) listener(event)
    if (event.type === 'conflict') for (const listener of this.conflict) listener(event)
    if (event.type === 'mac-app') for (const listener of this.macApp) listener(event)
  }
}

export const hotsauceSocket = new HotsauceSocket()
