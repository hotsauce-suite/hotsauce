import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'
import type { ChatRoom } from '../../api/forms'
import { chatRoomsRead, resetChatRoomsRead } from '../../lib/chatReading'
import { server } from '../../test/mockServer'
import { ChatRoomsSection } from './ChatRoomsSection'

// Settings → chat rooms: reading a room for context (docs/PLAN-chat-context.md R1, R7).

function serve(
  start: ChatRoom[],
  opts?: { onUrl?: (id: string, url: string) => Response | ChatRoom },
) {
  let rooms = start
  const patches: Array<{ id: string; read?: boolean; url?: string }> = []
  server.use(
    http.get('*/api/chat-rooms', () => HttpResponse.json({ rooms, canManage: true })),
    http.patch('*/api/chat-rooms/:id', async ({ params, request }) => {
      const body = (await request.json()) as { read?: boolean; url?: string }
      const id = String(params.id)
      patches.push({ id, ...body })
      if (body.url !== undefined && opts?.onUrl) {
        const res = opts.onUrl(id, body.url)
        if (res instanceof Response) return res
        rooms = rooms.map((r) => (r.id === id ? res : r))
        return HttpResponse.json(res)
      }
      rooms = rooms.map((r): ChatRoom => {
        if (r.id !== id) return r
        const { copy: _copy, ...rest } = r
        const nextUrl = body.url
        const readable =
          nextUrl !== undefined
            ? /\/rooms\/[^/]+\/[^/]+\/slack\/?$/.test(nextUrl)
            : (rest.readable ?? false)
        const read = body.read ?? Boolean(rest.read && readable)
        const last4 = nextUrl !== undefined ? nextUrl.slice(-4) : (rest.last4 ?? '')
        const copy = {
          messages: 120,
          readAt: new Date().toISOString(),
          error: null,
          complete: true,
        }
        return read ? { ...rest, last4, readable, read, copy } : { ...rest, last4, readable, read }
      })
      return HttpResponse.json(rooms.find((r) => r.id === id))
    }),
  )
  return patches
}

describe('ChatRoomsSection', () => {
  it('switches a bot room to read and shows how much is copied', async () => {
    const patches = serve([
      { id: 'a', name: 'General', last4: 'lack', readable: true, read: false },
      { id: 'b', name: 'Slack alerts', last4: 'xyz1', readable: false, read: false },
    ])
    render(<ChatRoomsSection />)
    const rows = await screen.findAllByTestId('chat-room')
    expect(within(rows[1]!).queryByTestId('chat-room-read')).toBeNull()
    await userEvent.click(
      within(rows[0]!).getByRole('switch', { name: 'Read General for context' }),
    )
    expect(patches).toEqual([{ id: 'a', read: true }])
    await waitFor(() =>
      expect(screen.getByTestId('chat-room-copy')).toHaveTextContent(
        '120 messages copied, read just now',
      ),
    )
  })

  it('tells ⌘K when the first room is read, so chat is searched without a reload', async () => {
    resetChatRoomsRead()
    serve([{ id: 'a', name: 'General', last4: 'lack', readable: true, read: false }])
    render(<ChatRoomsSection />)
    const row = await screen.findByTestId('chat-room')
    await waitFor(() => expect(chatRoomsRead(true)).toBe(false))
    await userEvent.click(within(row).getByRole('switch', { name: 'Read General for context' }))
    await waitFor(() => expect(chatRoomsRead(false)).toBe(true))
    resetChatRoomsRead()
  })

  it('says why a read room failed and keeps what was copied', async () => {
    serve([
      {
        id: 'a',
        name: 'General',
        last4: 'lack',
        readable: true,
        read: true,
        copy: { messages: 3, readAt: null, error: 'The chat refused the bot.', complete: true },
      },
    ])
    render(<ChatRoomsSection />)
    expect(await screen.findByTestId('chat-room-copy')).toHaveTextContent(
      'The chat refused the bot. 3 messages copied earlier are kept.',
    )
  })

  it('shows a first copy in progress', async () => {
    serve([{ id: 'a', name: 'General', last4: 'lack', readable: true, read: true }])
    render(<ChatRoomsSection />)
    expect(await screen.findByTestId('chat-room-copy')).toHaveTextContent('Copying the room…')
  })

  it('updates a room’s webhook link in place and clears a stale read error', async () => {
    const patches = serve([
      {
        id: 'a',
        name: 'General',
        last4: 'lack',
        readable: true,
        read: true,
        copy: { messages: 3, readAt: null, error: 'The chat refused the bot.', complete: true },
      },
    ])
    render(<ChatRoomsSection />)
    const row = await screen.findByTestId('chat-room')
    await userEvent.click(within(row).getByRole('button', { name: /Update link/i }))
    const input = within(row).getByTestId('chat-room-edit-url')
    await userEvent.type(input, 'https://chat.example.test/rooms/general/newkey/slack')
    await userEvent.click(within(row).getByRole('button', { name: 'Save link' }))

    expect(patches).toEqual([
      { id: 'a', url: 'https://chat.example.test/rooms/general/newkey/slack' },
    ])
    await waitFor(() => expect(within(row).queryByTestId('chat-room-edit-url')).toBeNull())
    expect(await screen.findByRole('status')).toHaveTextContent(/Link updated/)
    await waitFor(() =>
      expect(screen.getByTestId('chat-room-copy')).toHaveTextContent(
        '120 messages copied, read just now',
      ),
    )
  })

  it('shows an error and keeps the pasted link when saving a replacement fails', async () => {
    serve([{ id: 'a', name: 'Ops', last4: 'old1', readable: false, read: false }], {
      onUrl: () =>
        HttpResponse.json(
          { error: { code: 'bad_request', message: 'The webhook link must start with https://' } },
          { status: 400 },
        ),
    })
    render(<ChatRoomsSection />)
    const row = await screen.findByTestId('chat-room')
    await userEvent.click(within(row).getByRole('button', { name: /Update link/i }))
    const input = within(row).getByTestId('chat-room-edit-url')
    await userEvent.type(input, 'http://bad.example.test/hook')
    await userEvent.click(within(row).getByRole('button', { name: 'Save link' }))

    expect(await within(row).findByRole('alert')).toHaveTextContent(
      'The webhook link must start with https://',
    )
    expect(input).toHaveValue('http://bad.example.test/hook')
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })

  it('closes the inline link form on Cancel or Escape without saving', async () => {
    const patches = serve([{ id: 'a', name: 'Ops', last4: 'old1', readable: false, read: false }])
    render(<ChatRoomsSection />)
    const row = await screen.findByTestId('chat-room')

    await userEvent.click(within(row).getByRole('button', { name: /Update link/i }))
    const input = within(row).getByTestId('chat-room-edit-url')
    expect(input).toHaveFocus()
    await userEvent.click(within(row).getByRole('button', { name: 'Cancel' }))
    expect(within(row).queryByTestId('chat-room-edit-url')).toBeNull()
    await waitFor(() =>
      expect(within(row).getByRole('button', { name: /Update link/i })).toHaveFocus(),
    )

    await userEvent.click(within(row).getByRole('button', { name: /Update link/i }))
    await userEvent.keyboard('{Escape}')
    expect(within(row).queryByTestId('chat-room-edit-url')).toBeNull()
    await waitFor(() =>
      expect(within(row).getByRole('button', { name: /Update link/i })).toHaveFocus(),
    )
    expect(patches).toEqual([])
  })

  it('turns off ⌘K chat search immediately when the last read room switches to a Slack link', async () => {
    resetChatRoomsRead()
    serve([{ id: 'a', name: 'General', last4: 'lack', readable: true, read: true }])
    render(<ChatRoomsSection />)
    const row = await screen.findByTestId('chat-room')
    await waitFor(() => expect(chatRoomsRead(false)).toBe(true))

    await userEvent.click(within(row).getByRole('button', { name: /Update link/i }))
    await userEvent.type(
      within(row).getByTestId('chat-room-edit-url'),
      'https://hooks.slack.example.test/services/T/B/xyz9',
    )
    await userEvent.click(within(row).getByRole('button', { name: 'Save link' }))

    await waitFor(() => expect(chatRoomsRead(true)).toBe(false))
    expect(within(row).queryByTestId('chat-room-read')).toBeNull()
    expect(within(row).getByText('…xyz9')).toBeInTheDocument()
    resetChatRoomsRead()
  })

  it('locks other room controls while a link check is in flight', async () => {
    let release!: () => void
    const pending = new Promise<void>((r) => {
      release = r
    })
    server.use(
      http.get('*/api/chat-rooms', () =>
        HttpResponse.json({
          rooms: [
            { id: 'a', name: 'General', last4: 'lack', readable: true, read: true },
            { id: 'b', name: 'Ops', last4: 'old1', readable: false, read: false },
          ],
          canManage: true,
        }),
      ),
      http.patch('*/api/chat-rooms/:id', async () => {
        await pending
        return HttpResponse.json({
          id: 'a',
          name: 'General',
          last4: 'lack',
          readable: true,
          read: true,
        })
      }),
    )
    render(<ChatRoomsSection />)
    const rows = await screen.findAllByTestId('chat-room')
    await userEvent.click(within(rows[0]!).getByRole('button', { name: /Update link/i }))
    await userEvent.type(
      within(rows[0]!).getByTestId('chat-room-edit-url'),
      'https://chat.example.test/rooms/general/newkey/slack',
    )
    await userEvent.click(within(rows[0]!).getByRole('button', { name: 'Save link' }))

    expect(within(rows[0]!).getByRole('button', { name: 'Checking…' })).toBeDisabled()
    expect(within(rows[0]!).getByTestId('chat-room-edit-url')).toBeDisabled()
    expect(
      within(rows[0]!).getByRole('switch', { name: 'Read General for context' }),
    ).toBeDisabled()
    expect(within(rows[0]!).getByRole('button', { name: 'Remove General' })).toBeDisabled()
    expect(within(rows[1]!).getByRole('button', { name: /Update link/i })).toBeDisabled()

    release()
    await waitFor(() => expect(within(rows[0]!).queryByTestId('chat-room-edit-url')).toBeNull())
  })

  it('closes the inline edit form when removing that room and locks controls while saving Read for context', async () => {
    let releaseRead!: () => void
    const pendingRead = new Promise<void>((r) => {
      releaseRead = r
    })
    let rooms: ChatRoom[] = [
      { id: 'a', name: 'General', last4: 'lack', readable: true, read: false },
    ]
    server.use(
      http.get('*/api/chat-rooms', () => HttpResponse.json({ rooms, canManage: true })),
      http.patch('*/api/chat-rooms/:id', async ({ request }) => {
        const body = (await request.json()) as { read?: boolean }
        await pendingRead
        rooms = rooms.map((r) => ({ ...r, read: body.read ?? r.read ?? false }))
        return HttpResponse.json(rooms[0])
      }),
      http.delete('*/api/chat-rooms/:id', ({ params }) => {
        rooms = rooms.filter((r) => r.id !== String(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    )
    render(<ChatRoomsSection />)
    const row = await screen.findByTestId('chat-room')

    // Open the edit form, then toggle Read for context: all controls on the room lock until saved.
    await userEvent.click(within(row).getByRole('button', { name: /Update link/i }))
    expect(within(row).getByTestId('chat-room-edit-url')).toBeInTheDocument()
    await userEvent.click(within(row).getByRole('switch', { name: 'Read General for context' }))

    expect(within(row).getByRole('button', { name: /Update link/i })).toBeDisabled()
    expect(within(row).getByRole('button', { name: 'Remove General' })).toBeDisabled()
    expect(within(row).getByTestId('chat-room-edit-url')).toBeDisabled()

    releaseRead()
    await waitFor(() =>
      expect(within(row).getByRole('button', { name: 'Remove General' })).toBeEnabled(),
    )

    // Removing the room while its edit form is open removes the row cleanly without leaving stale state.
    await userEvent.click(within(row).getByRole('button', { name: 'Remove General' }))
    await waitFor(() => expect(screen.queryByTestId('chat-room')).toBeNull())
  })
})
