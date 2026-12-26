import { join } from 'node:path'
import { RECIPES_DIR, recipePath, STARTER_RECIPES } from '@hotsauce/format'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Recipes: saved questions for Ask (docs/PLAN-recipes.md R3 to R6).

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-recipes-')
  services = createServices(
    loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data'),
      LOCAL_HOST_DIR: join(root, 'remotes'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ADMIN_EMAILS: ALICE,
    }),
  )
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', ALICE)
  await call('GET', '/api/me', BOB)
})

afterEach(async () => {
  vi.restoreAllMocks()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

async function call(method: string, url: string, as = ALICE, json?: unknown): Promise<Response> {
  return app.request(url, {
    method,
    headers: {
      'x-hearth-dev-user': as,
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  })
}

interface View {
  id: string
  name: string
  prompt: string
  meeting: boolean
  fill: boolean
  source: string
}

async function list(as = ALICE): Promise<View[]> {
  const res = await call('GET', '/api/recipes', as)
  expect(res.status).toBe(200)
  return ((await res.json()) as { recipes: View[] }).recipes
}

async function spaceOf(email: string, kind: 'team' | 'personal'): Promise<string> {
  const spaces = await services.spaces.visibleSpaces({ email } as never)
  return spaces.find((s) => s.kind === kind)?.name ?? ''
}

describe('Recipes', () => {
  it('R3: everyone starts with the starters, in order, blanks marked', async () => {
    const recipes = await list()
    expect(recipes.map((r) => r.id)).toEqual(STARTER_RECIPES.map((r) => r.id))
    expect(recipes.every((r) => r.source === 'starter')).toBe(true)
    expect(recipes.find((r) => r.id === 'what-did-we-decide')).toMatchObject({
      fill: true,
      meeting: true,
    })
    expect(recipes.find((r) => r.id === 'my-open-to-dos')?.fill).toBe(false)
  })

  it('R4: a team recipe is a file in the team space, seen by everyone; a personal one only by its owner', async () => {
    const team = await call('POST', '/api/recipes', ALICE, {
      name: 'Weekly wins',
      prompt: 'What went well this week?',
      meeting: false,
      where: 'team',
    })
    expect(team.status).toBe(201)
    expect(await team.json()).toMatchObject({ id: 'weekly-wins', source: 'team' })
    const file = await services.git.readFile(
      await spaceOf(ALICE, 'team'),
      recipePath('weekly-wins'),
    )
    expect(file.content).toBe('---\nname: Weekly wins\n---\nWhat went well this week?\n')

    await call('POST', '/api/recipes', ALICE, {
      name: 'Weekly wins',
      prompt: 'Mine only',
      meeting: true,
      where: 'personal',
    })
    const alice = await list(ALICE)
    // The same name gets a new id rather than replacing the team one.
    expect(alice.filter((r) => r.name === 'Weekly wins').map((r) => [r.id, r.source])).toEqual([
      ['weekly-wins', 'team'],
      ['weekly-wins-2', 'personal'],
    ])
    const bob = await list(BOB)
    expect(bob.map((r) => r.id)).toContain('weekly-wins')
    expect(bob.map((r) => r.id)).not.toContain('weekly-wins-2')
  })

  it('R4: editing keeps the id; editing a starter keeps the change for that member only', async () => {
    await call('POST', '/api/recipes', ALICE, { name: 'Wins', prompt: 'a', where: 'team' })
    const put = await call('PUT', '/api/recipes/team/wins', BOB, {
      name: 'Wins renamed',
      prompt: 'b',
      meeting: true,
    })
    expect(put.status).toBe(200)
    expect((await list(ALICE)).find((r) => r.id === 'wins')).toMatchObject({
      name: 'Wins renamed',
      prompt: 'b',
      meeting: true,
      source: 'team',
    })

    await call('PUT', '/api/recipes/starter/prep-my-day', ALICE, {
      name: 'Prep my day',
      prompt: 'Shorter please',
    })
    expect((await list(ALICE)).find((r) => r.id === 'prep-my-day')).toMatchObject({
      prompt: 'Shorter please',
      source: 'personal',
    })
    expect((await list(BOB)).find((r) => r.id === 'prep-my-day')?.source).toBe('starter')
  })

  it('R5: removing deletes the file, and a removed starter is hidden for that member only', async () => {
    await call('POST', '/api/recipes', ALICE, { name: 'Wins', prompt: 'a', where: 'team' })
    expect((await call('DELETE', '/api/recipes/team/wins', BOB)).status).toBe(204)
    await expect(
      services.git.readFile(await spaceOf(ALICE, 'team'), recipePath('wins')),
    ).rejects.toThrow()
    expect((await list(ALICE)).map((r) => r.id)).not.toContain('wins')

    expect((await call('DELETE', '/api/recipes/starter/prep-my-day', ALICE)).status).toBe(204)
    expect((await list(ALICE)).map((r) => r.id)).not.toContain('prep-my-day')
    expect((await list(BOB)).map((r) => r.id)).toContain('prep-my-day')
  })

  it('R5: removing a changed starter does not bring the original back', async () => {
    await call('PUT', '/api/recipes/starter/prep-my-day', ALICE, { name: 'Mine', prompt: 'x' })
    expect((await call('DELETE', '/api/recipes/personal/prep-my-day', ALICE)).status).toBe(204)
    expect((await list(ALICE)).map((r) => r.id)).not.toContain('prep-my-day')

    await call('PUT', '/api/recipes/starter/my-open-to-dos', BOB, { name: 'Ours', prompt: 'y' })
    // Bob's change is personal; Alice still has the starter and removes it for herself only.
    expect((await list(ALICE)).find((r) => r.id === 'my-open-to-dos')?.source).toBe('starter')
  })

  it('reads every recipe in a space with one batch read, not one read per file', async () => {
    for (let i = 1; i <= 8; i++) {
      const res = await call('POST', '/api/recipes', ALICE, {
        name: `Recipe ${i}`,
        prompt: `Question ${i}?`,
        where: 'team',
      })
      expect(res.status).toBe(201)
    }
    const batch = vi.spyOn(services.git, 'readBlobsBatch')
    const single = vi.spyOn(services.git, 'readFile')
    const recipes = await list(ALICE)
    expect(recipes.filter((r) => r.source === 'team')).toHaveLength(8)
    const team = await spaceOf(ALICE, 'team')
    const teamBatches = batch.mock.calls.filter(([space]) => space === team)
    expect(teamBatches).toHaveLength(1)
    expect(teamBatches[0]?.[1]).toHaveLength(8)
    expect(single.mock.calls.filter(([, path]) => path.startsWith(RECIPES_DIR))).toEqual([])
  })

  it('a brand-new, empty space lists just the starters', async () => {
    const carol = 'carol@example.test'
    expect((await list(carol)).map((r) => [r.id, r.source])).toEqual(
      STARTER_RECIPES.map((r) => [r.id, 'starter']),
    )
  })

  it('still lists every recipe when the batch read fails', async () => {
    await call('POST', '/api/recipes', ALICE, { name: 'Wins', prompt: 'a', where: 'team' })
    vi.spyOn(services.git, 'readBlobsBatch').mockRejectedValue(new Error('too big'))
    expect((await list(ALICE)).find((r) => r.id === 'wins')?.source).toBe('team')
  })

  it('R6: bad input is a 400, an unknown recipe a 404', async () => {
    expect(
      (await call('POST', '/api/recipes', ALICE, { name: '', prompt: 'x', where: 'team' })).status,
    ).toBe(400)
    expect(
      (await call('POST', '/api/recipes', ALICE, { name: 'x', prompt: ' ', where: 'team' })).status,
    ).toBe(400)
    expect(
      (await call('POST', '/api/recipes', ALICE, { name: 'x', prompt: 'y', where: 'mars' })).status,
    ).toBe(400)
    expect(
      (
        await call('POST', '/api/recipes', ALICE, {
          name: 'x'.repeat(61),
          prompt: 'y',
          where: 'team',
        })
      ).status,
    ).toBe(400)
    expect(
      (await call('PUT', '/api/recipes/team/nope', ALICE, { name: 'x', prompt: 'y' })).status,
    ).toBe(404)
    expect((await call('DELETE', '/api/recipes/personal/..%2Fx', ALICE)).status).toBe(404)
  })
})
