// People's list, person and company pages reload after a change to what they are built from
// (meeting notes, People files, tasks, the reader's own research file), and not after anything else.
import { screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ChangedEvent, hotsauceSocket } from '../../api/ws'
import { mockApi, server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'

const changed = (path: string): ChangedEvent => ({
  type: 'changed',
  space: 'ada',
  headOid: 'abc',
  paths: [path],
})

let calls: Record<string, number> = {}
function count({ request }: { request: Request }) {
  if (request.method !== 'GET') return
  const path = new URL(request.url).pathname
  calls[path] = (calls[path] ?? 0) + 1
}

beforeEach(() => {
  calls = {}
  server.events.on('request:start', count)
})
afterEach(() => {
  server.events.removeListener('request:start', count)
})

/** Broadcasts until the socket has connected and delivered one event, then lets its reload pass. */
async function connectSocket() {
  const heard = vi.fn()
  const off = hotsauceSocket.onChanged(heard)
  await vi.waitFor(() => {
    mockApi().broadcast(changed('docs/unrelated.md'))
    expect(heard).toHaveBeenCalled()
  })
  off()
}

/** Longer than the pages' 500 ms debounce, so any reload they would send has gone out. */
const settle = () => new Promise((r) => setTimeout(r, 800))

async function afterChange(path: string, endpoint: string): Promise<number> {
  await settle()
  const before = calls[endpoint] ?? 0
  mockApi().broadcast(changed(path))
  await settle()
  return (calls[endpoint] ?? 0) - before
}

describe('People pages reload only after changes they show', () => {
  it('the list ignores a doc change and reloads once after a meeting or People change', async () => {
    hotsauceSocket.start()
    renderApp('/people')
    await screen.findAllByTestId('people-row')
    await connectSocket()

    expect(await afterChange('docs/x.md', '/api/people')).toBe(0)
    expect(await afterChange('meetings/2026/12/2026-12-26-standup.md', '/api/people')).toBe(1)
    expect(await afterChange('people/dana@acme.com.md', '/api/people')).toBe(1)
    expect(await afterChange('tasks/abc.md', '/api/people')).toBe(1)
    expect(await afterChange('.hearth/people-enrichment.json', '/api/people')).toBe(1)
  }, 15_000)

  it('a person page ignores a doc change and reloads once after a meeting change', async () => {
    hotsauceSocket.start()
    renderApp('/people/dana%40acme.com')
    await screen.findByTestId('person-page')
    await connectSocket()

    const endpoint = '/api/people/dana%40acme.com'
    expect(await afterChange('docs/x.md', endpoint)).toBe(0)
    expect(await afterChange('meetings/2026/12/2026-12-26-standup.md', endpoint)).toBe(1)
  }, 10_000)

  it('a company page ignores a doc change and reloads once after a People change', async () => {
    hotsauceSocket.start()
    renderApp('/people/company/acme.com')
    await screen.findByTestId('company-page')
    await connectSocket()

    const endpoint = '/api/companies/acme.com'
    expect(await afterChange('docs/x.md', endpoint)).toBe(0)
    expect(await afterChange('people/dana@acme.com.md', endpoint)).toBe(1)
  }, 10_000)
})
