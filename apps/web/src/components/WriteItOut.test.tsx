import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { server } from '../test/mockServer'
import { renderApp } from '../test/renderApp'
import { replyContext } from './comments/Conversation'
import { resetCommentMembers } from './comments/useComments'

// Write it out in my voice in the web app (docs/PLAN-write-it-out.md R7) against the MSW mock.

const Q4 = '/docs/team/docs/plans/q4-plan.md'

afterEach(() => {
  localStorage.clear()
  resetCommentMembers()
})

describe('Write it out', () => {
  it('R7: turns the points in the comment box into a reply, with Undo, and sends nothing', async () => {
    let sent = 0
    let asked: { points?: string; place?: string; context?: string } = {}
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/comments') sent++
    })
    server.use(
      http.post('/api/write-out', async ({ request }) => {
        asked = (await request.json()) as typeof asked
        return HttpResponse.json({ text: 'Thursday works for me, and I will bring the deck.' })
      }),
    )
    renderApp(Q4)
    const section = await screen.findByTestId('comments')
    const box = within(section).getByTestId('comment-input')
    expect(within(section).queryByTestId('write-out')).toBeNull()

    await userEvent.type(box, 'thurs works{Enter}bring deck')
    await userEvent.click(within(section).getByTestId('write-out'))
    await waitFor(() =>
      expect(box).toHaveValue('Thursday works for me, and I will bring the deck.'),
    )
    expect(asked).toMatchObject({ points: 'thurs works\nbring deck', place: 'comment' })
    expect(sent).toBe(0)

    await userEvent.click(within(section).getByTestId('write-out-undo'))
    expect(box).toHaveValue('thurs works\nbring deck')
    expect(within(section).getByTestId('write-out')).toBeInTheDocument()
    server.events.removeAllListeners()
  })

  it('R7: typing after a write-out drops Undo, so edits are never thrown away', async () => {
    renderApp(Q4)
    const section = await screen.findByTestId('comments')
    const box = within(section).getByTestId('comment-input')
    await userEvent.type(box, 'ok')
    await userEvent.click(within(section).getByTestId('write-out'))
    await within(section).findByTestId('write-out-undo')
    await userEvent.type(box, '!')
    expect(within(section).queryByTestId('write-out-undo')).toBeNull()
  })

  it('R7: shows no button when AI is off on the server', async () => {
    server.use(
      http.get('/api/health', () =>
        HttpResponse.json({
          ok: true,
          authMode: 'dev',
          setupRequired: false,
          productName: 'Hotsauce',
          orgName: 'Acme',
          features: { ai: false, transcription: true },
        }),
      ),
    )
    renderApp(Q4)
    const section = await screen.findByTestId('comments')
    await userEvent.type(within(section).getByTestId('comment-input'), 'ok')
    expect(within(section).queryByTestId('write-out')).toBeNull()
  })

  it('R7: a reply that arrives after the member typed on never replaces their text', async () => {
    let release: () => void = () => {}
    server.use(
      http.post('/api/write-out', async () => {
        await new Promise<void>((r) => {
          release = r
        })
        return HttpResponse.json({ text: 'A full reply.' })
      }),
    )
    renderApp(Q4)
    const section = await screen.findByTestId('comments')
    const box = within(section).getByTestId('comment-input')
    await userEvent.type(box, 'ok')
    await userEvent.click(within(section).getByTestId('write-out'))
    await userEvent.type(box, ' and more')
    release()
    expect(await within(section).findByTestId('write-out-error')).toHaveTextContent(
      'changed the text',
    )
    expect(box).toHaveValue('ok and more')
  })

  it('gives the AI the quote and the last few comments to reply to', () => {
    const c = (n: number) => ({ name: `P${n}`, author: `p${n}@x.test`, text: `said ${n}` }) as never
    const ctx = replyContext([c(1), c(2), c(3), c(4), c(5)], 'the budget line')
    expect(ctx).toContain('About this passage: the budget line')
    expect(ctx).not.toContain('said 1')
    expect(ctx).toContain('P5: said 5')
  })
})

describe('Write it out, on its own', () => {
  it('R7: a reply that arrives after the box closed changes nothing', async () => {
    const { render } = await import('@testing-library/react')
    const { RouterProvider, createMemoryRouter } = await import('react-router')
    const { WriteItOut } = await import('./WriteItOut')
    let answer: (() => void) | undefined
    server.use(
      http.post('/api/write-out', async () => {
        await new Promise<void>((done) => {
          answer = done
        })
        return HttpResponse.json({ text: 'Written out.' })
      }),
    )
    const written: string[] = []
    const router = createMemoryRouter([
      {
        id: 'root',
        path: '/',
        element: <WriteItOut text="ok" onText={(t) => written.push(t)} place="comment" />,
      },
    ])
    const view = render(<RouterProvider router={router} />)
    await userEvent.click(await screen.findByTestId('write-out'))
    await waitFor(() => expect(answer).toBeDefined())
    view.unmount()
    answer?.()
    await new Promise((r) => setTimeout(r, 50))
    expect(written).toEqual([])
  })
})
