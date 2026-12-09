// MSW routes for Pages (`/api/pages`, ARCHITECTURE §20.2): HTML pages members' AI tools published,
// in memory and shaped like the server's (apps/server/src/pages). Publishing is an MCP tool, so the
// demo only lists, shows and deletes the sample pages; a page keeps every version.

import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { PageSummary, PageVersion, PageView } from '../api/shares'
import type { FakeUser } from './fakeRepo'
import { PRIYA, SAM, seedId } from './seed'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const PAGE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/

const error = (status: number, code: string, message: string) =>
  HttpResponse.json({ error: { code, message } }, { status })

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

interface FakePage {
  space: string
  id: string
  title: string
  createdBy: string
  /** Newest first, as the server lists them. */
  versions: (PageVersion & { html: string; by: string })[]
}

export class FakePages {
  readonly pages = new Map<string, FakePage>()
  /** Members whose personal sample page is in already, so deleting it sticks. */
  readonly seeded = new Set<string>()

  key(space: string, id: string): string {
    return `${space}/${id}`
  }
}

/** A plain, readable page, as an AI tool would publish one. */
function html(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font: 16px/1.55 system-ui, sans-serif; color: #1f2328; max-width: 46rem; margin: 2.5rem auto; padding: 0 1.25rem; }
  h1 { font-size: 1.9rem; margin: 0 0 .25rem; }
  h2 { font-size: 1.2rem; margin: 2rem 0 .5rem; }
  .lede { color: #59636e; margin: 0 0 1.5rem; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: .75rem; }
  .card { border: 1px solid #d1d9e0; border-radius: .6rem; padding: .8rem 1rem; }
  .card b { display: block; font-size: 1.5rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: .45rem .6rem; border-bottom: 1px solid #d1d9e0; }
  th { font-size: .85rem; color: #59636e; }
</style>
</head>
<body>
${body}
</body>
</html>`
}

const launchPlan = (weeks: string) =>
  html(
    'Pilot launch plan',
    `<h1>Pilot launch plan</h1>
<p class="lede">What has to be true before the first customer goes live, and who owns each part.</p>
<div class="cards">
  <div class="card"><b>${weeks}</b>until launch</div>
  <div class="card"><b>3</b>pilot customers</div>
  <div class="card"><b>12</b>open tasks</div>
</div>
<h2>Milestones</h2>
<table>
  <tr><th>Milestone</th><th>Owner</th><th>Due</th></tr>
  <tr><td>Accounts set up and tested</td><td>Sam</td><td>Week 1</td></tr>
  <tr><td>Pilot agreements signed</td><td>Priya</td><td>Week 2</td></tr>
  <tr><td>Training call with each customer</td><td>Ada</td><td>Week 3</td></tr>
  <tr><td>First weekly check-in</td><td>Sam</td><td>Week 4</td></tr>
</table>
<h2>Risks</h2>
<p>Sign-off could slip a week over the holidays. We send the agreements early and keep a backup date for each training call.</p>`,
  )

/** Two team pages (one with an earlier version) and one in the visitor's own space. */
export function seedPages(fake: FakePages, now = Date.now()): void {
  const add = (page: FakePage) => fake.pages.set(fake.key(page.space, page.id), page)
  add({
    space: 'team',
    id: seedId('PG', 1),
    title: 'Pilot launch plan',
    createdBy: PRIYA.email,
    versions: [
      {
        oid: 'page-launch-2',
        date: iso(now - 5 * HOUR),
        author: PRIYA.name,
        by: PRIYA.email,
        html: launchPlan('4 weeks'),
      },
      {
        oid: 'page-launch-1',
        date: iso(now - 2 * DAY),
        author: PRIYA.name,
        by: PRIYA.email,
        html: launchPlan('5 weeks'),
      },
    ],
  })
  add({
    space: 'team',
    id: seedId('PG', 2),
    title: 'Customer interviews: what we heard',
    createdBy: SAM.email,
    versions: [
      {
        oid: 'page-interviews-1',
        date: iso(now - 3 * DAY),
        author: SAM.name,
        by: SAM.email,
        html: html(
          'Customer interviews: what we heard',
          `<h1>Customer interviews: what we heard</h1>
<p class="lede">Eight interviews in November, summarized from the meeting notes.</p>
<h2>Themes</h2>
<table>
  <tr><th>Theme</th><th>Heard in</th></tr>
  <tr><td>Setup takes too long</td><td>6 of 8</td></tr>
  <tr><td>Results need to reach the right person faster</td><td>5 of 8</td></tr>
  <tr><td>Price is fine if it replaces a manual step</td><td>4 of 8</td></tr>
</table>
<h2>What we’ll try next</h2>
<p>A guided first run that gets a new team set up in under an hour, and alerts that go straight to the person who needs them.</p>`,
        ),
      },
    ],
  })
}

function seedPersonalPage(fake: FakePages, user: FakeUser, now = Date.now()): void {
  if (fake.seeded.has(user.email)) return
  fake.seeded.add(user.email)
  const id = seedId('PG', 9)
  fake.pages.set(fake.key(user.handle, id), {
    space: user.handle,
    id,
    title: 'My week at a glance',
    createdBy: user.email,
    versions: [
      {
        oid: 'page-week-1',
        date: iso(now - 26 * HOUR),
        author: user.name,
        by: user.email,
        html: html(
          'My week at a glance',
          `<h1>My week at a glance</h1>
<p class="lede">Made from my calendar and tasks on Monday morning.</p>
<div class="cards">
  <div class="card"><b>9</b>meetings</div>
  <div class="card"><b>14</b>tasks due</div>
  <div class="card"><b>2</b>focus blocks</div>
</div>
<h2>Don’t miss</h2>
<p>Pilot launch review on Wednesday, and comments on the onboarding doc by Thursday.</p>`,
        ),
      },
    ],
  })
}

const summaryOf = (page: FakePage): PageSummary => {
  const latest = page.versions[0]
  const first = page.versions[page.versions.length - 1]
  return {
    space: page.space,
    id: page.id,
    title: page.title,
    created: first?.date ?? null,
    createdBy: page.createdBy,
    updated: latest?.date ?? null,
    updatedBy: latest?.by ?? null,
    shared: false,
  }
}

export interface PageHandlerDeps {
  pages: FakePages
  latencyMs: number
  principal: (request: Request) => FakeUser | Response
  seeded: boolean
}

export function pageHandlers(deps: PageHandlerDeps): AnyHandler[] {
  const { pages: fake, principal } = deps
  const wait = () => (deps.latencyMs > 0 ? delay(deps.latencyMs) : Promise.resolve())
  const canAccess = (user: FakeUser, space: string) => space === 'team' || space === user.handle

  type Args = { request: Request; user: FakeUser; params: Record<string, unknown>; url: URL }
  const authed =
    (fn: (args: Args) => Response | Promise<Response>) =>
    async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      if (deps.seeded) seedPersonalPage(fake, user)
      return fn({ request, user, params, url: new URL(request.url) })
    }

  const one = (user: FakeUser, params: Record<string, unknown>): FakePage | Response => {
    const space = String(params.space)
    const id = String(params.id)
    if (!canAccess(user, space)) {
      return error(403, 'forbidden', `You don't have access to the space "${space}"`)
    }
    const page = PAGE_ID.test(id) ? fake.pages.get(fake.key(space, id)) : undefined
    return page ?? error(404, 'not_found', 'No such page')
  }

  return [
    http.get(
      '/api/pages',
      authed(({ user }) => {
        const list = [...fake.pages.values()]
          .filter((p) => canAccess(user, p.space))
          .map(summaryOf)
          .sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''))
        return HttpResponse.json({ pages: list })
      }),
    ),

    http.get(
      '/api/pages/:space/:id',
      authed(({ user, params, url }) => {
        const page = one(user, params)
        if (page instanceof Response) return page
        const asked = url.searchParams.get('version')
        const shown = asked ? page.versions.find((v) => v.oid === asked) : page.versions[0]
        if (!shown) return error(404, 'not_found', 'No such version')
        const view: PageView = {
          ...summaryOf(page),
          html: shown.html,
          version: asked ? shown.oid : null,
          versions: page.versions.map(({ oid, date, author }) => ({ oid, date, author })),
          share: { token: null, url: null, link: null },
        }
        return HttpResponse.json(view)
      }),
    ),

    http.delete(
      '/api/pages/:space/:id',
      authed(({ user, params }) => {
        const page = one(user, params)
        if (page instanceof Response) return page
        fake.pages.delete(fake.key(page.space, page.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ),
  ]
}
