import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { Principal } from '../auth/index.js'
import { dictationRoutes } from './dictation.js'
import type { AppDeps, AppEnv } from './env.js'

describe('dictationRoutes GET /dictation/words', () => {
  it('returns shownEmail as account when the member changed email address', async () => {
    const principal: Principal = {
      userId: 'user_1',
      email: 'morgan@old-domain.test',
      shownEmail: 'morgan@new-domain.test',
      emails: ['morgan@old-domain.test', 'morgan@new-domain.test'],
      name: 'Morgan',
      handle: 'morgan',
      isAdmin: false,
    }
    const deps = {
      dictation: {
        store: {
          words: () => [],
          heardAs: () => ({}),
          snippets: () => [],
        },
        fixes: () => [],
        snippets: () => [],
      },
    } as unknown as AppDeps

    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('principal', principal)
      await next()
    })
    app.route('/api', dictationRoutes(deps))

    const res = await app.request('/api/dictation/words')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { account: string }
    expect(body.account).toBe('morgan@new-domain.test')
  })

  it('falls back to email when shownEmail is not set and returns snippets', async () => {
    const principal: Principal = {
      userId: 'user_2',
      email: 'sam@example.test',
      name: 'Sam',
      handle: 'sam',
      isAdmin: false,
    }
    const mineSnippets = [{ trigger: 'my link', expansion: 'https://example.test/sam' }]
    const teamSnippets = [{ trigger: 'support', expansion: 'https://example.test/help' }]
    const deps = {
      dictation: {
        store: {
          words: () => ['Hotsauce'],
          heardAs: () => ({}),
          snippets: (scope: string) => (scope === 'team' ? teamSnippets : mineSnippets),
          setSnippets: (_scope: string, list: typeof mineSnippets) => list,
        },
        fixes: () => [],
        snippets: () => [...mineSnippets, ...teamSnippets],
      },
    } as unknown as AppDeps

    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('principal', principal)
      await next()
    })
    app.route('/api', dictationRoutes(deps))

    const res = await app.request('/api/dictation/words')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      account: string
      mine: string[]
      snippets: { mine: typeof mineSnippets; team: typeof teamSnippets }
      snippetList: typeof mineSnippets
    }
    expect(body.account).toBe('sam@example.test')
    expect(body.mine).toEqual(['Hotsauce'])
    expect(body.snippets).toEqual({ mine: mineSnippets, team: teamSnippets })
    expect(body.snippetList).toEqual([...mineSnippets, ...teamSnippets])

    const saved = await app.request('/api/dictation/snippets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'mine', snippets: mineSnippets }),
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ scope: 'mine', snippets: mineSnippets })
  })
})
