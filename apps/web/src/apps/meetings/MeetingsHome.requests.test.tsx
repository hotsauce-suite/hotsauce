// Meetings home has three readers of the full list (the page, its filters and the sidebar). They
// share one GET /api/meetings while it is in flight, so a visit or a `meetings/` change asks once.
import { screen, waitFor, within } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ChangedEvent, hotsauceSocket } from '../../api/ws'
import { setCopyOwner } from '../../lib/deviceCopy'
import { mockApi, server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'

const meetingsChanged: ChangedEvent = {
  type: 'changed',
  space: 'ada',
  headOid: 'abc',
  paths: ['meetings/2026/12/2026-12-26-standup.md'],
}

let listCalls = 0
function countListCalls({ request }: { request: Request }) {
  if (request.method === 'GET' && new URL(request.url).pathname === '/api/meetings') listCalls += 1
}

beforeEach(() => {
  listCalls = 0
  server.events.on('request:start', countListCalls)
})
afterEach(() => {
  server.events.removeListener('request:start', countListCalls)
})

/** Broadcasts until the socket has connected and delivered one event to the page. */
async function connectSocket() {
  const heard = vi.fn()
  const off = hotsauceSocket.onChanged(heard)
  await vi.waitFor(() => {
    mockApi().broadcast({ ...meetingsChanged, paths: ['docs/unrelated.md'] })
    expect(heard).toHaveBeenCalled()
  })
  off()
}

/** Lets any request the page would still send go out before counting. */
const settle = () => new Promise((r) => setTimeout(r, 100))

describe('Meetings home asks for the list once', () => {
  it('sends one GET /api/meetings on load and one after a meetings/ change', async () => {
    renderApp('/meetings')
    const list = await screen.findByTestId('meeting-list')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(3))
    // The sidebar's list is filled too, from the same answer.
    await settle()
    expect(listCalls).toBe(1)

    hotsauceSocket.start()
    await connectSocket()
    expect(listCalls).toBe(1)

    mockApi().broadcast(meetingsChanged)
    await waitFor(() => expect(listCalls).toBeGreaterThan(1))
    await settle()
    expect(listCalls).toBe(2)
    expect(within(screen.getByTestId('meeting-list')).getAllByTestId('meeting-item')).toHaveLength(
      3,
    )
  })

  it('asks afresh after a meetings/ change while a request is pending', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get('/api/meetings', async () => {
        await gate
        return HttpResponse.json([])
      }),
    )
    hotsauceSocket.start()
    renderApp('/meetings')
    await screen.findByTestId('meetings-scroll')
    await connectSocket()
    await settle()
    expect(listCalls).toBe(1)

    // The pending answer may predate the change, so the readers share a new request instead.
    mockApi().broadcast(meetingsChanged)
    await waitFor(() => expect(listCalls).toBe(2))
    await settle()
    expect(listCalls).toBe(2)

    release()
    expect(await screen.findByTestId('meetings-empty')).toBeInTheDocument()
  })

  it('asks afresh after a sign-in change while a request is pending', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get('/api/meetings', async () => {
        await gate
        return HttpResponse.json([])
      }),
    )
    renderApp('/meetings')
    await screen.findByTestId('meetings-scroll')
    await settle()
    expect(listCalls).toBe(1)

    // A sign-out (or another member) starts a new epoch: a page opened now never joins the
    // earlier member's pending request.
    setCopyOwner(null)
    renderApp('/meetings')
    await waitFor(() => expect(listCalls).toBe(2))
    await settle()
    expect(listCalls).toBe(2)

    release()
    await waitFor(() => expect(screen.getAllByTestId('meetings-empty')).toHaveLength(2))
  })
})
