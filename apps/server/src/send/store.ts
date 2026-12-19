import fs from 'node:fs'
import path from 'node:path'
import { MAX_TRACK_CHUNK_MS } from '@hotsauce/format'
import Database from 'better-sqlite3'
import { ulid } from 'ulid'
import { randomToken } from '../crypto/index.js'

/**
 * Viewer sessions and page-by-page analytics for Hotsauce Send (docs/PLAN-send.md).
 * Stored in `DATA_DIR/send.sqlite` (automatically picked up by backups and the Cloudflare state
 * mirror) so slide flips never clutter Git history. Migrations are forward-only and additive
 * (CONTRIBUTING rule 7).
 */

export const VIEWER_SESSION_MS = 12 * 60 * 60 * 1000
const MAX_VISITS_RETURNED = 500

const MIGRATIONS = [
  `CREATE TABLE send_visits (
     id TEXT PRIMARY KEY,
     deck_space TEXT NOT NULL,
     deck_id TEXT NOT NULL,
     link_id TEXT NOT NULL,
     link_name TEXT NOT NULL,
     version INTEGER NOT NULL,
     viewer_email TEXT,
     total_pages INTEGER NOT NULL,
     started_at TEXT NOT NULL,
     last_seen_at TEXT NOT NULL,
     total_ms INTEGER NOT NULL DEFAULT 0,
     downloaded INTEGER NOT NULL DEFAULT 0,
     user_agent TEXT
   );
   CREATE INDEX send_visits_deck ON send_visits (deck_space, deck_id, started_at DESC);
   CREATE INDEX send_visits_link ON send_visits (deck_space, deck_id, link_id);

   CREATE TABLE send_page_views (
     visit_id TEXT NOT NULL,
     page INTEGER NOT NULL,
     duration_ms INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (visit_id, page)
   );

   CREATE TABLE send_sessions (
     id TEXT PRIMARY KEY,
     token TEXT NOT NULL,
     deck_space TEXT NOT NULL,
     deck_id TEXT NOT NULL,
     link_id TEXT NOT NULL,
     version INTEGER NOT NULL,
     viewer_email TEXT,
     visit_id TEXT NOT NULL,
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL
   );
   CREATE INDEX send_sessions_deck ON send_sessions (deck_space, deck_id, link_id);`,
]

export interface SendSession {
  id: string
  token: string
  deckSpace: string
  deckId: string
  linkId: string
  version: number
  viewerEmail: string | null
  visitId: string
  createdAt: string
  expiresAt: string
}

export interface VisitPageStat {
  page: number
  durationMs: number
}

export interface VisitSummary {
  id: string
  linkId: string
  linkName: string
  version: number
  viewerEmail: string | null
  startedAt: string
  lastSeenAt: string
  totalMs: number
  pagesViewed: number
  totalPages: number
  completion: number
  downloaded: boolean
  pages: VisitPageStat[]
}

export interface PageAggregate {
  page: number
  views: number
  totalMs: number
  avgMs: number
}

export interface DeckAnalytics {
  totalVisits: number
  uniqueViewers: number
  avgDurationMs: number
  avgCompletion: number
  downloads: number
  pages: PageAggregate[]
  visits: VisitSummary[]
}

export interface QuickStats {
  visits: number
  lastViewedAt: string | null
}

interface SessionRow {
  id: string
  token: string
  deck_space: string
  deck_id: string
  link_id: string
  version: number
  viewer_email: string | null
  visit_id: string
  created_at: string
  expires_at: string
}

interface VisitRow {
  id: string
  deck_space: string
  deck_id: string
  link_id: string
  link_name: string
  version: number
  viewer_email: string | null
  total_pages: number
  started_at: string
  last_seen_at: string
  total_ms: number
  downloaded: number
}

interface PageViewRow {
  visit_id: string
  page: number
  duration_ms: number
}

export class SendStore {
  readonly #db: Database.Database
  readonly #now: () => Date

  constructor(file: string, opts: { now?: () => Date } = {}) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.#db = new Database(file)
    this.#db.pragma('journal_mode = WAL')
    this.#db.pragma('synchronous = NORMAL')
    this.#db.pragma('busy_timeout = 5000')
    this.#now = opts.now ?? (() => new Date(Date.now()))
    this.#db
      .transaction(() => {
        this.#db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
        const row = this.#db.prepare('SELECT version FROM schema_version').get() as
          | { version: number }
          | undefined
        const current = row?.version ?? 0
        if (!row) this.#db.prepare('INSERT INTO schema_version (version) VALUES (0)').run()
        for (const sql of MIGRATIONS.slice(current)) this.#db.exec(sql)
        // Never lowered: a newer release may have migrated this file before a rollback.
        this.#db
          .prepare('UPDATE schema_version SET version = ?')
          .run(Math.max(current, MIGRATIONS.length))
      })
      .immediate()
  }

  close(): void {
    this.#db.close()
  }

  /** Opens a new viewer session + visit row after passing any link gate. */
  startSession(args: {
    token: string
    deckSpace: string
    deckId: string
    linkId: string
    linkName: string
    version: number
    totalPages: number
    viewerEmail: string | null
    userAgent: string | null
  }): SendSession {
    const now = this.#now()
    const nowIso = now.toISOString()
    const expiresAt = new Date(now.getTime() + VIEWER_SESSION_MS).toISOString()
    const sessionId = randomToken(24)
    const visitId = ulid()
    this.#db
      .transaction(() => {
        this.#db
          .prepare(
            `INSERT INTO send_visits
             (id, deck_space, deck_id, link_id, link_name, version, viewer_email, total_pages,
              started_at, last_seen_at, total_ms, downloaded, user_agent)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
          )
          .run(
            visitId,
            args.deckSpace,
            args.deckId,
            args.linkId,
            args.linkName.slice(0, 120),
            args.version,
            args.viewerEmail,
            args.totalPages,
            nowIso,
            nowIso,
            args.userAgent?.slice(0, 300) ?? null,
          )
        this.#db
          .prepare(
            `INSERT INTO send_sessions
             (id, token, deck_space, deck_id, link_id, version, viewer_email, visit_id,
              created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sessionId,
            args.token,
            args.deckSpace,
            args.deckId,
            args.linkId,
            args.version,
            args.viewerEmail,
            visitId,
            nowIso,
            expiresAt,
          )
      })
      .immediate()
    return {
      id: sessionId,
      token: args.token,
      deckSpace: args.deckSpace,
      deckId: args.deckId,
      linkId: args.linkId,
      version: args.version,
      viewerEmail: args.viewerEmail,
      visitId,
      createdAt: nowIso,
      expiresAt,
    }
  }

  /** Returns an active (unexpired) viewer session, or null. */
  getSession(sessionId: string): SendSession | null {
    if (!sessionId) return null
    const row = this.#db.prepare('SELECT * FROM send_sessions WHERE id = ?').get(sessionId) as
      | SessionRow
      | undefined
    if (!row) return null
    if (Date.parse(row.expires_at) <= this.#now().getTime()) {
      this.#db.prepare('DELETE FROM send_sessions WHERE id = ?').run(sessionId)
      return null
    }
    return {
      id: row.id,
      token: row.token,
      deckSpace: row.deck_space,
      deckId: row.deck_id,
      linkId: row.link_id,
      version: row.version,
      viewerEmail: row.viewer_email,
      visitId: row.visit_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    }
  }

  /** Records dwell time on a 1-based page for a visit (clamped to prevent bogus bursts). */
  recordPage(visitId: string, page: number, durationMs: number): boolean {
    const visit = this.#db
      .prepare('SELECT total_pages FROM send_visits WHERE id = ?')
      .get(visitId) as { total_pages: number } | undefined
    if (!visit) return false
    if (!Number.isInteger(page) || page < 1 || page > visit.total_pages) return false
    const clamped = Math.max(0, Math.min(Math.round(durationMs), MAX_TRACK_CHUNK_MS))
    const nowIso = this.#now().toISOString()
    this.#db
      .transaction(() => {
        this.#db
          .prepare(
            `INSERT INTO send_page_views (visit_id, page, duration_ms, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(visit_id, page) DO UPDATE SET
               duration_ms = duration_ms + excluded.duration_ms,
               updated_at = excluded.updated_at`,
          )
          .run(visitId, page, clamped, nowIso)
        this.#db
          .prepare(
            `UPDATE send_visits
             SET total_ms = total_ms + ?, last_seen_at = ?
             WHERE id = ?`,
          )
          .run(clamped, nowIso, visitId)
      })
      .immediate()
    return true
  }

  markDownloaded(visitId: string): void {
    const nowIso = this.#now().toISOString()
    this.#db
      .prepare('UPDATE send_visits SET downloaded = 1, last_seen_at = ? WHERE id = ?')
      .run(nowIso, visitId)
  }

  revokeLinkSessions(deckSpace: string, deckId: string, linkId: string): void {
    this.#db
      .prepare('DELETE FROM send_sessions WHERE deck_space = ? AND deck_id = ? AND link_id = ?')
      .run(deckSpace, deckId, linkId)
  }

  revokeDeckSessions(deckSpace: string, deckId: string): void {
    this.#db
      .prepare('DELETE FROM send_sessions WHERE deck_space = ? AND deck_id = ?')
      .run(deckSpace, deckId)
  }

  moveDeck(fromSpace: string, toSpace: string, deckId: string): void {
    this.#db
      .transaction(() => {
        this.#db
          .prepare('UPDATE send_visits SET deck_space = ? WHERE deck_space = ? AND deck_id = ?')
          .run(toSpace, fromSpace, deckId)
        this.#db
          .prepare('UPDATE send_sessions SET deck_space = ? WHERE deck_space = ? AND deck_id = ?')
          .run(toSpace, fromSpace, deckId)
      })
      .immediate()
  }

  quickStats(deckSpace: string, deckId: string): QuickStats {
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS visits, MAX(last_seen_at) AS last_seen
         FROM send_visits
         WHERE deck_space = ? AND deck_id = ?`,
      )
      .get(deckSpace, deckId) as { visits: number; last_seen: string | null }
    return { visits: row.visits, lastViewedAt: row.last_seen }
  }

  linkStats(deckSpace: string, deckId: string): Map<string, QuickStats> {
    const rows = this.#db
      .prepare(
        `SELECT link_id, COUNT(*) AS visits, MAX(last_seen_at) AS last_seen
         FROM send_visits
         WHERE deck_space = ? AND deck_id = ?
         GROUP BY link_id`,
      )
      .all(deckSpace, deckId) as Array<{
      link_id: string
      visits: number
      last_seen: string | null
    }>
    const out = new Map<string, QuickStats>()
    for (const r of rows) out.set(r.link_id, { visits: r.visits, lastViewedAt: r.last_seen })
    return out
  }

  analytics(deckSpace: string, deckId: string, totalPages: number): DeckAnalytics {
    // The visit table is capped, but the metrics and chart cover the whole deck history.
    const totals = this.#db
      .prepare(
        `SELECT COUNT(*) AS totalVisits,
                COUNT(DISTINCT COALESCE('email:' || lower(viewer_email), 'anon:' || id))
                  AS uniqueViewers,
                COALESCE(SUM(downloaded), 0) AS downloads,
                COALESCE(ROUND(AVG(total_ms)), 0) AS avgDurationMs,
                COALESCE(ROUND(AVG(ROUND(MIN(100.0, 100.0 *
                  (SELECT COUNT(*) FROM send_page_views WHERE visit_id = v.id)
                  / MAX(1, v.total_pages))))), 0) AS avgCompletion
         FROM send_visits v WHERE deck_space = ? AND deck_id = ?`,
      )
      .get(deckSpace, deckId) as Omit<DeckAnalytics, 'visits' | 'pages'>

    const chart = this.#db
      .prepare(
        `SELECT pv.page, COUNT(*) AS views, SUM(pv.duration_ms) AS totalMs
         FROM send_visits v JOIN send_page_views pv ON pv.visit_id = v.id
         WHERE v.deck_space = ? AND v.deck_id = ?
         GROUP BY pv.page`,
      )
      .all(deckSpace, deckId) as Omit<PageAggregate, 'avgMs'>[]
    const pageBuckets = new Map(chart.map((row) => [row.page, row]))

    const visitRows = this.#db
      .prepare(
        `SELECT id, deck_space, deck_id, link_id, link_name, version, viewer_email,
                total_pages, started_at, last_seen_at, total_ms, downloaded
         FROM send_visits
         WHERE deck_space = ? AND deck_id = ?
         ORDER BY started_at DESC, id DESC
         LIMIT ?`,
      )
      .all(deckSpace, deckId, MAX_VISITS_RETURNED) as VisitRow[]

    const pagesByVisit = new Map<string, VisitPageStat[]>()
    if (visitRows.length > 0) {
      const pageRows = this.#db
        .prepare(
          `SELECT visit_id, page, duration_ms FROM send_page_views
           WHERE visit_id IN (SELECT value FROM json_each(?))
           ORDER BY page ASC`,
        )
        .all(JSON.stringify(visitRows.map((v) => v.id))) as PageViewRow[]
      for (const row of pageRows) {
        const list = pagesByVisit.get(row.visit_id) ?? []
        list.push({ page: row.page, durationMs: row.duration_ms })
        pagesByVisit.set(row.visit_id, list)
      }
    }

    const visits: VisitSummary[] = visitRows.map((v) => {
      const pages = pagesByVisit.get(v.id) ?? []
      const denom = Math.max(1, v.total_pages)
      const pagesViewed = Math.min(denom, pages.length)
      const completion = Math.round((pagesViewed / denom) * 100)
      return {
        id: v.id,
        linkId: v.link_id,
        linkName: v.link_name,
        version: v.version,
        viewerEmail: v.viewer_email,
        startedAt: v.started_at,
        lastSeenAt: v.last_seen_at,
        totalMs: v.total_ms,
        pagesViewed,
        totalPages: v.total_pages,
        completion,
        downloaded: v.downloaded === 1,
        pages,
      }
    })

    const pages: PageAggregate[] = []
    for (let p = 1; p <= totalPages; p++) {
      const b = pageBuckets.get(p) ?? { views: 0, totalMs: 0 }
      pages.push({
        page: p,
        views: b.views,
        totalMs: b.totalMs,
        avgMs: b.views > 0 ? Math.round(b.totalMs / b.views) : 0,
      })
    }

    return { ...totals, pages, visits }
  }
}
