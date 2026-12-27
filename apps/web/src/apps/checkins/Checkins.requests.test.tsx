// The check-ins list and a check-in's page reload after a change under `checkins/`, and not after a
// change anywhere else (a doc, a meeting note).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ChangedEvent, hotsauceSocket } from '../../api/ws'
import { mockApi, server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'

const changed = (path: string): ChangedEvent => ({
  type: 'changed',
  space: 'team',
  headOid: 'abc',
  paths: [path],
})

let listCalls = 0
let pageCalls = 0
function count({ request }: { request: Request }) {
  if (request.method !== 'GET') return
  const path = new URL(request.url).pathname
  if (path === '/api/checkins') listCalls += 1
  else if (/^\/api\/checkins\/[0-9A-Z]{26}$/.test(path)) pageCalls += 1
}

beforeEach(() => {
  listCalls = 0
  pageCalls = 0
  server.events.on('request:start', count)
})
afterEach(() => {
  server.events.removeListener('request:start', count)
})

/** Broadcasts until the socket has connected and delivered one event. */
async function connectSocket() {
  const heard = vi.fn()
  const off = hotsauceSocket.onChanged(heard)
  await vi.waitFor(() => {
    mockApi().broadcast(changed('docs/unrelated.md'))
    expect(heard).toHaveBeenCalled()
  })
  off()
}

/** Lets any reload the page would send go out before counting. */
const settle = () => new Promise((r) => setTimeout(r, 150))

describe('Check-ins reload only after check-in changes', () => {
  it('the list ignores a doc change and reloads after a checkins/ change', async () => {
    hotsauceSocket.start()
    renderApp('/checkins')
    await screen.findByTestId('checkins-list')
    await connectSocket()
    await settle()

    const before = listCalls
    mockApi().broadcast(changed('docs/x.md'))
    mockApi().broadcast(changed('meetings/2026/12/standup.md'))
    await settle()
    expect(listCalls).toBe(before)

    mockApi().broadcast(changed('checkins/01JX0000000000000000000000/2026-12-21/a.md'))
    await waitFor(() => expect(listCalls).toBe(before + 1))
  })

  it('a check-in’s page ignores a doc change and reloads after a checkins/ change', async () => {
    hotsauceSocket.start()
    renderApp('/checkins')
    const list = await screen.findByTestId('checkins-list')
    await userEvent.click(await within(list).findByText('What will you get done this week?'))
    await screen.findByTestId('checkin-answer-box')
    await connectSocket()
    await settle()

    const before = pageCalls
    mockApi().broadcast(changed('docs/x.md'))
    await settle()
    expect(pageCalls).toBe(before)

    mockApi().broadcast(changed('checkins/01JX0000000000000000000000.md'))
    await waitFor(() => expect(pageCalls).toBe(before + 1))
  })
})
