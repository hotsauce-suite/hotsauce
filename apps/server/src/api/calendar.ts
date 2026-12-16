import { Hono } from 'hono'
import { z } from 'zod'
import { isMemberEmail, memberEmails, type Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { findEvent } from '../meetings/calendar/types.js'
import { coverage, matchMeetEvent, type NoteRef } from '../meetings/index.js'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Meetings home asks for a refresh on every open; more often than this, the cache answers. */
const REFRESH_MAX_AGE_MS = 60_000
const calendarIds = z.array(z.string().min(1).max(500)).max(50)
const Instant = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), 'expected an ISO timestamp')
  .transform((s) => new Date(s).toISOString())

interface CalendarChoice {
  id: string
  name: string
  primary: boolean
  selected: boolean
  personal?: boolean
  /** Someone else's calendar on the team: only meetings the member is invited to are taken. */
  colleague?: boolean
  color?: string
}

/** ARCHITECTURE §7.2 and §7.8: the member's calendar, read from the sync's cache. */
export function calendarRoutes(deps: AppDeps) {
  const { calendar, calendarSync } = deps.meetings

  const status = (principal: Principal) => {
    if (!calendarSync) return { lastSyncedAt: null, error: null }
    const s = calendarSync.cache.status(principal.userId)
    return {
      lastSyncedAt: s.syncedAt === null ? null : new Date(s.syncedAt).toISOString(),
      error: s.error,
    }
  }

  const notesByEvent = (principal: Principal) => meetingNotesByEvent(deps, principal)

  // A calendar whose id is a teammate's address (their domain, or another member's address) isn't
  // the member's second account, so "All meetings" there would take a colleague's whole calendar.
  const colleague = (principal: Principal, id: string): boolean => {
    const at = id.lastIndexOf('@')
    if (at < 1 || isMemberEmail(principal, id)) return false
    const domain = id.slice(at + 1).toLowerCase()
    return (
      deps.config.ALLOWED_EMAIL_DOMAINS.some((d) => d.toLowerCase() === domain) ||
      (calendarSync?.cache.members() ?? []).some(
        (m) => m.userId !== principal.userId && isMemberEmail(m, id),
      )
    )
  }

  const choices = async (principal: Principal): Promise<CalendarChoice[]> => {
    if (!calendarSync) return [{ id: 'primary', name: 'Calendar', primary: true, selected: true }]
    const selected = new Set(calendarSync.cache.calendars(principal.userId))
    const personal = calendarSync.cache.personalCalendars(principal.userId)
    const listed = await calendarSync.google.listCalendars(principal)
    return listed
      .map((c) => ({
        id: c.id,
        name: c.name,
        primary: c.primary,
        selected: c.primary || selected.has(c.id),
        ...(personal.has(c.id) ? { personal: true } : {}),
        ...(!c.primary && colleague(principal, c.id) ? { colleague: true } : {}),
        ...(c.color ? { color: c.color } : {}),
      }))
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name))
  }

  return (
    new Hono<AppEnv>()
      .get(
        '/calendar/upcoming',
        valid('query', z.object({ from: Instant.optional(), to: Instant.optional() })),
        async (c) => {
          const query = c.req.valid('query')
          const from = query.from ?? new Date().toISOString()
          const to = query.to ?? new Date(Date.parse(from) + DAY_MS).toISOString()
          return c.json(await calendar.upcoming(c.get('principal'), { from, to }))
        },
      )
      .get('/calendar/status', (c) => c.json(status(c.get('principal'))))
      .post('/calendar/refresh', async (c) => {
        const principal = c.get('principal')
        await calendar.refresh?.(principal, { maxAgeMs: REFRESH_MAX_AGE_MS })
        return c.json(status(principal))
      })
      .get(
        '/calendar/match',
        valid('query', z.object({ meet: z.string().max(64).default('') })),
        async (c) => {
          const principal = c.get('principal')
          const now = Date.now()
          const events = await calendar.upcoming(principal, {
            from: new Date(now - 12 * HOUR_MS).toISOString(),
            to: new Date(now + 12 * HOUR_MS).toISOString(),
          })
          return c.json(
            matchMeetEvent(events, c.req.valid('query').meet, memberEmails(principal), now),
          )
        },
      )
      .get(
        '/calendar/coverage',
        valid('query', z.object({ from: Instant.optional(), to: Instant.optional() })),
        async (c) => {
          const principal = c.get('principal')
          const query = c.req.valid('query')
          const now = Date.now()
          const to = query.to ?? new Date(now).toISOString()
          const from = query.from ?? new Date(Date.parse(to) - 14 * DAY_MS).toISOString()
          const events = await calendar.upcoming(principal, { from, to })
          const until = Math.min(now, Date.parse(to))
          return c.json(
            coverage(events, await notesByEvent(principal), memberEmails(principal), until),
          )
        },
      )
      // Meeting prep for one upcoming event (docs/PLAN-meeting-prep.md): `at` is its start, which
      // finds it in the cache without reading the whole calendar.
      .get(
        '/calendar/prep',
        valid('query', z.object({ event: z.string().min(1).max(1024), at: Instant })),
        async (c) => {
          const principal = c.get('principal')
          const { event: id, at } = c.req.valid('query')
          const event = await findEvent(calendar, principal, id, new Date(at))
          if (!event) throw new HotsauceError('not_found', 'That meeting isn’t on your calendar')
          const prep = await deps.people.prep(principal, event)
          const automatic = deps.research
            ? await deps.meetings.reminderStore.researchEnabled(principal.userId)
            : undefined
          return c.json({ ...prep, automatic })
        },
      )
      .put(
        '/calendar/prep/settings',
        valid('json', z.object({ automatic: z.boolean() })),
        async (c) => {
          const member = c.get('principal')
          const { automatic } = c.req.valid('json')
          await deps.meetings.reminderStore.setResearch(member.userId, automatic)
          return c.json({ automatic })
        },
      )
      .post(
        '/calendar/prep/research',
        valid(
          'json',
          z.object({
            event: z.string().min(1).max(1024),
            at: Instant,
            once: z.boolean(),
            guest: z
              .object({
                email: z.string().max(320),
                name: z
                  .string()
                  .trim()
                  .max(80)
                  .regex(/^[\p{L}\p{M}.'’ -]+$/u)
                  .regex(/\p{L} +\p{L}/u),
              })
              .optional(),
          }),
        ),
        async (c) => {
          const member = c.get('principal')
          const { event: id, at, guest, once } = c.req.valid('json')
          const event = await findEvent(calendar, member, id, new Date(at))
          if (!event || !deps.research)
            throw new HotsauceError('not_found', 'Meeting research unavailable')
          const prep = await deps.people.prep(member, event)
          if (guest && (!once || !prep.guests.some((g) => g.email === guest.email)))
            throw new HotsauceError('bad_request', 'Choose a guest on this invite')
          const allowed = once || (await deps.meetings.reminderStore.researchEnabled(member.userId))
          return c.json({ brief: await deps.research.run(member, event, prep, allowed, guest) })
        },
      )
      .get('/calendar/calendars', async (c) =>
        c.json({ calendars: await choices(c.get('principal')) }),
      )
      .put(
        '/calendar/calendars',
        valid('json', z.object({ ids: calendarIds, personal: calendarIds.optional() })),
        async (c) => {
          const principal = c.get('principal')
          if (!calendarSync) throw new HotsauceError('bad_request', 'This calendar has no choices')
          const listed = await calendarSync.google.listCalendars(principal)
          const others = new Set(listed.filter((l) => !l.primary).map((l) => l.id))
          const primary = new Set(listed.filter((l) => l.primary).map((l) => l.id))
          const ids = c.req.valid('json').ids.filter((id) => id !== 'primary' && !primary.has(id))
          const unknown = ids.filter((id) => !others.has(id))
          if (unknown.length > 0) {
            throw new HotsauceError(
              'bad_request',
              `Not one of your calendars: ${unknown.join(', ')}`,
            )
          }
          calendarSync.cache.register(principal)
          const personal = c.req.valid('json').personal?.filter((id) => !colleague(principal, id))
          calendarSync.cache.setCalendars(principal.userId, ids, personal)
          // Fill the newly chosen calendars now; a failure is recorded and retried on the next pass.
          await calendarSync.resync(principal).catch(() => {})
          return c.json({ calendars: await choices(principal) })
        },
      )
  )
}

/** Meeting notes by `calendar_event_id` in spaces the member reads, their own space first. */
export async function meetingNotesByEvent(
  deps: Pick<AppDeps, 'spaces' | 'index'>,
  principal: Principal,
): Promise<Map<string, NoteRef>> {
  const spaces = (await deps.spaces.visibleSpaces(principal)).sort(
    (a, b) => Number(b.kind === 'personal') - Number(a.kind === 'personal'),
  )
  const notes = new Map<string, NoteRef>()
  for (const space of spaces) {
    for (const file of deps.index.listFiles({ space: space.name, kind: 'meeting' })) {
      const id = file.frontmatter?.calendar_event_id
      if (file.frontmatter?.type !== 'meeting' || typeof id !== 'string' || notes.has(id)) continue
      notes.set(id, { space: space.name, path: file.path, title: file.title })
    }
  }
  return notes
}
