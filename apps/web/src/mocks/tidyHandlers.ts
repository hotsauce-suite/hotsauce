// MSW routes for `/api/tidy` (docs/PLAN-tidy.md), in memory, so Tidy works in the live demo. The
// rules are the server's own (`@hotsauce/format`); trashed tasks and files are kept here so
// "Bring back" can put them back.

import {
  duplicateFiles,
  isTidyApp,
  newId,
  staleLinks,
  staleTasks,
  TIDY_KEEP_DAYS,
  TIDY_SHOW_FROM,
  TIDY_SNOOZE_DAYS,
  type TidyApp,
  tidyLabel,
  tidyVerb,
} from '@hotsauce/format'
import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { TidyItem, TidyRun, TidySuggestion } from '../api/tidy'
import type { FakeUser } from './fakeRepo'
import type { FakeFile, FakeFiles } from './fileHandlers'
import type { FakeLinks } from './linkHandlers'
import { type FakeTasks, seedTasksOnce } from './taskHandlers'

const DAY = 86_400_000

type StoredTask = FakeTasks['tasks'] extends Map<string, infer T> ? T : never

interface Kept {
  run: TidyRun
  refs: Array<{ space: string; id: string }>
  tasks: StoredTask[]
  files: FakeFile[]
}

export class FakeTidy {
  /** Each member's batches, newest first, by email. */
  readonly runs = new Map<string, Kept[]>()
  /** Until when each member's line is hidden, by `email/app`. */
  readonly snoozed = new Map<string, number>()
}

export interface TidyHandlerDeps {
  tidy: FakeTidy
  links: FakeLinks
  tasks: FakeTasks
  files: FakeFiles
  latencyMs: number
  seeded: boolean
  principal: (request: Request) => FakeUser | Response
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function runLabel(app: TidyApp, count: number): string {
  const s = count === 1 ? '' : 's'
  if (app === 'links') return `${count} page${s} archived`
  if (app === 'tasks') return `${count} task${s} moved to Trash`
  return `${count} duplicate${s} moved to Trash`
}

export function tidyHandlers(deps: TidyHandlerDeps): AnyHandler[] {
  const { tidy, links, tasks, files } = deps
  const wait = () => (deps.latencyMs > 0 ? delay(deps.latencyMs) : Promise.resolve())
  const mine = (user: FakeUser, space: string) => space === 'team' || space === user.handle

  function candidates(user: FakeUser, app: TidyApp): TidyItem[] {
    const now = new Date()
    if (app === 'links') {
      const all = [...links.links.values()]
        .filter((l) => mine(user, l.space))
        .map((l) => ({ ...l, opened: links.place(l.id, user.email) !== null }))
      return staleLinks(all, user.email, now).map((l) => ({
        space: l.space,
        id: l.id,
        title: l.title || l.url,
        detail: `${l.site ? `${l.site} · ` : ''}saved ${day(l.saved)}`,
      }))
    }
    if (app === 'tasks') {
      if (deps.seeded) seedTasksOnce(tasks, user)
      const all = [...tasks.tasks.values()].filter((t) => mine(user, t.space))
      return staleTasks(all, user.email, now).map((t) => ({
        space: t.space,
        id: t.id,
        title: t.title || 'Untitled task',
        detail: `${t.project ? `${t.project} · ` : ''}added ${day(t.created)}`,
      }))
    }
    const all = [...files.files.values()]
      .filter((f) => mine(user, f.space))
      .map((f) => ({ ...f, deleteAfter: null }))
    return duplicateFiles(all, user.email).map((f) => ({
      space: f.space,
      id: f.id,
      title: f.name,
      detail: `${f.folder ? `${f.folder} · ` : ''}copy uploaded ${day(f.createdAt)}`,
    }))
  }

  const route =
    (
      resolve: (ctx: {
        user: FakeUser
        request: Request
        params: Record<string, string>
      }) => Response | Promise<Response>,
    ) =>
    async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      await wait()
      const user = deps.principal(request)
      if (user instanceof Response) return user
      return resolve({ user, request, params: params as Record<string, string> })
    }
  const badApp = () =>
    HttpResponse.json({ error: { code: 'bad_request', message: 'Unknown app' } }, { status: 400 })
  const recent = (user: FakeUser) => {
    const cutoff = Date.now() - TIDY_KEEP_DAYS * DAY
    return (tidy.runs.get(user.email) ?? []).filter((k) => Date.parse(k.run.at) >= cutoff)
  }

  return [
    http.get(
      '/api/tidy/runs',
      route(({ user, request }) => {
        const app = new URL(request.url).searchParams.get('app')
        return HttpResponse.json({
          runs: recent(user)
            .filter((k) => !app || k.run.app === app)
            .map((k) => k.run),
        })
      }),
    ),
    http.post(
      '/api/tidy/runs/:id/undo',
      route(({ user, params }) => {
        const kept = recent(user).find((k) => k.run.id === params.id)
        if (!kept)
          return HttpResponse.json(
            { error: { code: 'not_found', message: 'That tidy-up is no longer kept' } },
            { status: 404 },
          )
        if (!kept.run.undone) {
          if (kept.run.app === 'links') {
            for (const r of kept.refs) {
              const l = links.get(r.space, r.id)
              if (l) l.archived = false
            }
          }
          for (const t of kept.tasks) tasks.tasks.set(tasks.key(t.space, t.id), t)
          for (const f of kept.files) files.files.set(files.key(f.space, f.id), f)
          kept.run.undone = true
        }
        return HttpResponse.json({ run: kept.run, skipped: 0 })
      }),
    ),
    http.get(
      '/api/tidy/:app',
      route(({ user, params }) => {
        const app = params.app
        if (!isTidyApp(app)) return badApp()
        const items = candidates(user, app)
        const snoozed = (tidy.snoozed.get(`${user.email}/${app}`) ?? 0) > Date.now()
        const body: TidySuggestion = {
          app,
          label: items.length > 0 ? tidyLabel(app, items.length) : '',
          verb: tidyVerb(app),
          items,
          show: items.length >= TIDY_SHOW_FROM && !snoozed,
        }
        return HttpResponse.json(body)
      }),
    ),
    http.post(
      '/api/tidy/:app/not-now',
      route(({ user, params }) => {
        const app = params.app
        if (!isTidyApp(app)) return badApp()
        const until = Date.now() + TIDY_SNOOZE_DAYS * DAY
        tidy.snoozed.set(`${user.email}/${app}`, until)
        return HttpResponse.json({ until: new Date(until).toISOString() })
      }),
    ),
    http.post(
      '/api/tidy/:app',
      route(async ({ user, params, request }) => {
        const app = params.app
        if (!isTidyApp(app)) return badApp()
        const { items } = (await request.json()) as {
          items?: Array<{ space: string; id: string }>
        }
        if (!items?.length)
          return HttpResponse.json(
            { error: { code: 'bad_request', message: 'Nothing to tidy' } },
            { status: 400 },
          )
        const current = new Set(candidates(user, app).map((i) => `${i.space}/${i.id}`))
        const kept: Kept = {
          run: {
            id: newId(),
            app,
            at: new Date().toISOString(),
            label: '',
            count: 0,
            undone: false,
          },
          refs: [],
          tasks: [],
          files: [],
        }
        for (const ref of items) {
          if (!current.has(`${ref.space}/${ref.id}`)) continue
          if (app === 'links') {
            const l = links.get(ref.space, ref.id)
            if (!l) continue
            l.archived = true
          } else if (app === 'tasks') {
            const key = tasks.key(ref.space, ref.id)
            const t = tasks.tasks.get(key)
            if (!t) continue
            tasks.tasks.delete(key)
            kept.tasks.push(t)
          } else {
            const f = files.get(ref.space, ref.id)
            if (!f) continue
            files.files.delete(files.key(ref.space, ref.id))
            kept.files.push(f)
          }
          kept.refs.push(ref)
        }
        kept.run.count = kept.refs.length
        kept.run.label = runLabel(app, kept.run.count)
        if (kept.run.count > 0)
          tidy.runs.set(user.email, [kept, ...(tidy.runs.get(user.email) ?? [])])
        return HttpResponse.json({ run: kept.run, skipped: items.length - kept.run.count })
      }),
    ),
  ]
}
