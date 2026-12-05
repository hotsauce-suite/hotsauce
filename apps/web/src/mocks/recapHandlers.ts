// MSW routes for `/api/recap` (docs/PLAN-year-in-review.md), in memory: a full sample year for
// the demo, in the same story as the seeded meetings (Acme, Dana, Priya, Sam).

import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { PersonalRecap, RecapQuote, TeamRecap } from '../api/recap'
import type { FakeUser } from './fakeRepo'

const QUOTES = [
  'If the pilot only works when we babysit it, it doesn’t work yet.',
  'Let’s write the decision down before we all remember it differently.',
  'I’d rather ship the boring version on Friday than the clever one in March.',
  'The best meeting this week was the one we turned into an email.',
]

const BY_MONTH = [14, 19, 22, 18, 25, 21, 12, 16, 27, 31, 24, 20]

function quote(i: number, year: number): RecapQuote {
  return {
    text: QUOTES[i % QUOTES.length] ?? '',
    space: 'team',
    path: 'meetings/acme-pilot-review.md',
    title: ['Acme pilot review', 'Q4 planning', 'Weekly ops', 'Northwind rerun'][i % 4] ?? '',
    date: `${year}-0${(i % 9) + 1}-14T10:00:00-04:00`,
  }
}

export function recapHandlers(deps: {
  latencyMs: number
  principal: (request: Request) => FakeUser | Response
}): AnyHandler[] {
  const state = new Map<string, { quote: number; hidden: boolean }>()
  const wait = () => (deps.latencyMs > 0 ? delay(deps.latencyMs) : Promise.resolve())
  const yearOf = (request: Request) =>
    Number(new URL(request.url).searchParams.get('year')) || new Date().getFullYear()

  const personal = (user: FakeUser, year: number): PersonalRecap => {
    const s = state.get(`${user.email}|${year}`) ?? { quote: 0, hidden: false }
    const scale = year === new Date().getFullYear() ? 1 : 0.6
    const byMonth = BY_MONTH.map((n) => Math.round(n * scale))
    const meetings = byMonth.reduce((a, b) => a + b, 0)
    return {
      year,
      years: [new Date().getFullYear(), new Date().getFullYear() - 1],
      meetings: {
        meetings,
        minutes: meetings * 38,
        people: Math.round(96 * scale),
        companies: Math.round(23 * scale),
        topCompanies: [
          { domain: 'acme.example', meetings: Math.round(41 * scale) },
          { domain: 'northwind.example', meetings: Math.round(17 * scale) },
        ],
        busiestMonth: { month: 10, meetings: byMonth[9] ?? 0 },
        busiestWeekday: { weekday: 2, meetings: Math.round(meetings * 0.26) },
        byMonth,
        topPeople: [
          { name: 'Dana Lee', email: 'dana@acme.example', meetings: Math.round(44 * scale) },
          { name: 'Priya Natarajan', email: 'priya@example.com', meetings: Math.round(39 * scale) },
          { name: 'Sam Okafor', email: 'sam@example.com', meetings: Math.round(31 * scale) },
        ],
        longest: {
          space: 'team',
          path: 'meetings/q4-planning.md',
          title: 'Q4 planning offsite',
          date: `${year}-09-18T09:00:00-04:00`,
          minutes: 245,
        },
        first: {
          space: 'team',
          path: 'meetings/kickoff.md',
          title: 'New year kickoff',
          date: `${year}-01-05T09:30:00-05:00`,
          minutes: 45,
        },
      },
      apps: { docs: 64, tasks: 312, clips: 27, words: 48210 },
      title: 'Head of Turning Pilots Into Plans',
      quote: s.hidden ? null : quote(s.quote, year),
      quoteHidden: s.hidden,
      ai: true,
    }
  }

  const team = (year: number): TeamRecap => ({
    year,
    years: [new Date().getFullYear(), new Date().getFullYear() - 1],
    org: 'Acme',
    meetings: {
      meetings: 1184,
      minutes: 1184 * 41,
      people: 214,
      companies: 58,
      topCompanies: [
        { domain: 'acme.example', meetings: 96 },
        { domain: 'northwind.example', meetings: 51 },
        { domain: 'globex.example', meetings: 33 },
        { domain: 'initech.example', meetings: 21 },
        { domain: 'umbrella.example', meetings: 12 },
      ],
      busiestMonth: { month: 10, meetings: 142 },
      busiestWeekday: { weekday: 2, meetings: 301 },
      byMonth: BY_MONTH.map((n) => n * 5),
    },
    members: 12,
    apps: { docs: 418, tasks: 2304, clips: 196, words: 391_020 },
    headline:
      'The year the pilots grew up: fewer fire drills, more written decisions, and Acme went from a trial to a team.',
    ai: true,
  })

  return [
    http.get('/api/recap', async ({ request }) => {
      const user = deps.principal(request)
      if (user instanceof Response) return user
      await wait()
      return HttpResponse.json(personal(user, yearOf(request)))
    }),
    http.get('/api/recap/team', async ({ request }) => {
      const user = deps.principal(request)
      if (user instanceof Response) return user
      await wait()
      return HttpResponse.json(team(yearOf(request)))
    }),
    http.post('/api/recap/quote', async ({ request }) => {
      const user = deps.principal(request)
      if (user instanceof Response) return user
      const { year, action } = (await request.json()) as { year: number; action: string }
      const key = `${user.email}|${year}`
      const s = state.get(key) ?? { quote: 0, hidden: false }
      if (action === 'shuffle') s.quote++
      if (action === 'hide') s.hidden = true
      if (action === 'show') s.hidden = false
      state.set(key, s)
      await wait()
      return HttpResponse.json(personal(user, year))
    }),
  ]
}
