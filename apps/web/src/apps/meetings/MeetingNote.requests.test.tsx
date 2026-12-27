// Opening a meeting note reads the template list and the audio pointer. The list is shared by
// every screen that shows it and loads once (again only when a template changes), and the
// note's header and transcript share one read of the pointer.
import { act, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { meetingsApi } from '../../api/meetings'
import { type ChangedEvent, hotsauceSocket } from '../../api/ws'
import { PANES_QUERY } from '../../hooks/useMediaQuery'
import { mockApi, server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'

const AUDIO_POINTER = '.hearth/meetings/audio/'

let templateCalls = 0
let pointerReads: string[] = []
function count({ request }: { request: Request }) {
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.pathname === '/api/meetings/templates') templateCalls += 1
  const path = url.searchParams.get('path') ?? ''
  if (url.pathname.endsWith('/file') && path.startsWith(AUDIO_POINTER)) pointerReads.push(path)
}

const original = window.matchMedia
beforeEach(() => {
  router = null
  templateCalls = 0
  pointerReads = []
  server.events.on('request:start', count)
  // Wide enough for the transcript to sit beside the note.
  window.matchMedia = (query: string) =>
    ({
      matches: query === PANES_QUERY,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList
})
afterEach(() => {
  server.events.removeListener('request:start', count)
  window.matchMedia = original
})

async function notePath(title: string): Promise<string> {
  const list = await meetingsApi.list({ space: 'ada' })
  const note = list.find((m) => m.title === title)
  if (!note) throw new Error(`seed is missing ${title}`)
  return note.path
}

/** Lets any request the page would still send go out before counting. */
const settle = () => new Promise((r) => setTimeout(r, 150))

let router: ReturnType<typeof renderApp>['router'] | null = null

/** Opens the note: the app's first page, or a move to it inside the app already open. */
async function open(path: string) {
  const to = `/meetings/ada/${path}`
  if (router) await act(() => router?.navigate(to))
  else router = renderApp(to).router
  await screen.findByTestId('enhance-template')
  await screen.findByTestId('transcript-panel')
  await vi.waitFor(() => expect(templateCalls).toBeGreaterThan(0))
  await settle()
}

/** Broadcasts until the socket has connected and delivered one event to the page. */
async function connectSocket() {
  const heard = vi.fn()
  const off = hotsauceSocket.onChanged(heard)
  await vi.waitFor(() => {
    mockApi().broadcast({ ...templateChanged, paths: ['docs/unrelated.md'] })
    expect(heard).toHaveBeenCalled()
  })
  off()
}

const templateChanged: ChangedEvent = {
  type: 'changed',
  space: 'team',
  headOid: 'abc',
  paths: ['.hearth/meetings/templates/board-review.md'],
}

describe('Opening meeting notes', () => {
  it('loads the templates once and reads each note’s audio pointer once', async () => {
    const a = await notePath('Acme kickoff')
    const b = await notePath('Priya 1:1')

    await open(a)
    expect(templateCalls).toBe(1)
    expect(pointerReads).toHaveLength(1)

    await open(b)
    expect(templateCalls).toBe(1)
    expect(pointerReads).toHaveLength(2)
    expect(new Set(pointerReads).size).toBe(2)
  })

  it('loads the templates again when a template file changes, and not for other changes', async () => {
    hotsauceSocket.start()
    await open(await notePath('Acme kickoff'))
    await connectSocket()
    await settle()
    expect(templateCalls).toBe(1)

    mockApi().broadcast(templateChanged)
    await vi.waitFor(() => expect(templateCalls).toBe(2))

    // Changed while no screen shows the list: the next one asks again.
    await act(() => router?.navigate('/meetings'))
    await screen.findByTestId('meetings-scroll')
    await settle()
    mockApi().broadcast(templateChanged)
    await settle()
    expect(templateCalls).toBe(2)
    await open(await notePath('Priya 1:1'))
    expect(templateCalls).toBe(3)
  })
})
