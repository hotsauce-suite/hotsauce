import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { server } from '../../test/mockServer'
import AssistantPanel from './AssistantPanel'

/** An answer that streams one tool line, then nothing more until the request is aborted. */
function serveHangingAnswer() {
  server.use(
    http.get('*/api/assistant', () => HttpResponse.json({ name: 'Ask Acme', configured: true })),
    http.post('*/api/assistant/conversations/:id/messages', ({ request }) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const event = {
            type: 'tool',
            id: 't1',
            name: 'search',
            input: { query: 'x' },
            kind: 'read',
          }
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
          request.signal.addEventListener('abort', () => controller.error(new Error('aborted')))
        },
      })
      return new HttpResponse(stream, { headers: { 'content-type': 'text/event-stream' } })
    }),
  )
}

function renderPanel() {
  render(
    <MemoryRouter>
      <AssistantPanel open page={null} onClose={() => {}} />
    </MemoryRouter>,
  )
}

describe('the assistant panel', () => {
  it('starts a clean conversation when New is pressed mid-answer', async () => {
    serveHangingAnswer()
    renderPanel()
    await userEvent.type(screen.getByTestId('assistant-input'), 'Where is the plan?{Enter}')
    expect(await screen.findByTestId('assistant-tool')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }))
    await waitFor(() => expect(screen.queryByTestId('assistant-tool')).not.toBeInTheDocument())
    expect(screen.queryByText('Where is the plan?')).not.toBeInTheDocument()
    expect(screen.queryByText('Stopped.')).not.toBeInTheDocument()
  })

  it('folds completed lookups and keeps guest links visible', async () => {
    const events = ['list_events', 'get_event'].flatMap((name) => [
      { type: 'tool', name, id: name, kind: 'read', input: {} },
      { type: 'tool_result', id: name, isError: false },
    ])
    const stream = [
      ...events,
      { type: 'text', delta: '[LinkedIn](https://www.linkedin.com/in/pat)' },
      { type: 'done' },
    ]
      .map((e) => `data: ${JSON.stringify(e)}\n\n`)
      .join('')
    server.use(
      http.get('*/api/assistant', () => HttpResponse.json({ name: 'Ask Acme', configured: true })),
      http.post(
        '*/api/assistant/conversations/:id/messages',
        () => new HttpResponse(stream, { headers: { 'content-type': 'text/event-stream' } }),
      ),
    )
    renderPanel()
    await userEvent.type(screen.getByTestId('assistant-input'), 'prep me{Enter}')
    expect(await screen.findByRole('link', { name: 'LinkedIn' })).toHaveAttribute(
      'href',
      'https://www.linkedin.com/in/pat',
    )
    const toggle = screen.getByText('2 lookups')
    expect(toggle.closest('details')).not.toHaveAttribute('open')
    await userEvent.click(toggle)
    expect(toggle.closest('details')).toHaveAttribute('open')
  })

  it('says so when the answer is cut off', async () => {
    server.use(
      http.get('*/api/assistant', () => HttpResponse.json({ name: 'Ask Acme', configured: true })),
      http.post(
        '*/api/assistant/conversations/:id/messages',
        () =>
          new HttpResponse('data: {"type":"text","delta":"Half an ans"}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          }),
      ),
    )
    renderPanel()
    await userEvent.type(screen.getByTestId('assistant-input'), 'hello{Enter}')
    expect(await screen.findByText(/Half an ans/)).toBeInTheDocument()
    expect(await screen.findByText(/The answer was cut off/)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByTestId('assistant-messages')).toHaveAttribute('aria-busy', 'false'),
    )
  })
})

/** Answers every question with its own words, and keeps what was asked. */
function serveEcho(asked: string[]) {
  server.use(
    http.get('*/api/assistant', () => HttpResponse.json({ name: 'Ask Acme', configured: true })),
    http.post('*/api/assistant/conversations/:id/messages', async ({ request }) => {
      const body = (await request.json()) as { text: string }
      asked.push(body.text)
      return new HttpResponse(
        `data: ${JSON.stringify({ type: 'text', delta: `Answered: ${body.text}` })}\n\ndata: {"type":"done"}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }),
  )
}

describe('recipes in the assistant panel (PLAN-recipes)', () => {
  it('R7: shows the recipes as chips; one runs its question, a blank fills the box', async () => {
    const asked: string[] = []
    serveEcho(asked)
    renderPanel()
    const chips = await screen.findAllByTestId('recipe-chip')
    expect(chips.map((c) => c.textContent)).toEqual([
      'My open to-dos',
      'Prep my day',
      'Who’s waiting on me?',
      'Draft a follow-up email',
      'What did we decide about…',
    ])
    await userEvent.click(screen.getByRole('button', { name: 'What did we decide about…' }))
    expect(screen.getByTestId('assistant-input')).toHaveValue('What did we decide about ')
    expect(asked).toEqual([])

    await userEvent.clear(screen.getByTestId('assistant-input'))
    await userEvent.click(screen.getByRole('button', { name: 'My open to-dos' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0]).toMatch(/^List my open tasks/)
  })

  it('R8: / lists recipes, narrows as you type, Enter runs one, Escape closes', async () => {
    const asked: string[] = []
    serveEcho(asked)
    renderPanel()
    await screen.findAllByTestId('recipe-chip')
    const box = screen.getByTestId('assistant-input')
    await userEvent.type(box, '/')
    expect(screen.getAllByTestId('recipe-slash-item')).toHaveLength(5)
    await userEvent.type(box, 'pr')
    expect(screen.getAllByTestId('recipe-slash-item').map((i) => i.textContent)).toEqual([
      '/Prep my day',
    ])
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('recipe-slash')).not.toBeInTheDocument()
    await userEvent.clear(box)
    await userEvent.type(box, '/dr{Enter}')
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0]).toMatch(/^Draft a short follow-up email/)
    expect(box).toHaveValue('')
  })

  it('R9: saves a question as a recipe, then edits and removes it', async () => {
    serveEcho([])
    renderPanel()
    await userEvent.type(screen.getByTestId('assistant-input'), 'Who owes me a reply?{Enter}')
    await screen.findByText('Answered: Who owes me a reply?')
    await userEvent.click(screen.getByTestId('save-as-recipe'))
    expect(screen.getByTestId('recipe-prompt')).toHaveValue('Who owes me a reply?')
    await userEvent.type(screen.getByTestId('recipe-name'), 'Owed replies')
    await userEvent.click(screen.getByTestId('recipe-meeting'))
    await userEvent.click(screen.getByRole('radio', { name: 'Whole team' }))
    await userEvent.click(screen.getByTestId('recipe-save'))
    const row = await screen.findByText('Owed replies')
    expect(row.closest('li')).toHaveTextContent('Whole team · meeting notes')

    await userEvent.click(screen.getByRole('button', { name: 'Edit “Owed replies”' }))
    await userEvent.clear(screen.getByTestId('recipe-name'))
    await userEvent.type(screen.getByTestId('recipe-name'), 'Replies I’m owed')
    await userEvent.click(screen.getByTestId('recipe-save'))
    expect(await screen.findByText('Replies I’m owed')).toBeInTheDocument()

    // A team recipe goes for everyone, so its Remove asks once more.
    await userEvent.click(screen.getByRole('button', { name: 'Remove “Replies I’m owed”' }))
    expect(screen.getByText('Replies I’m owed')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('recipe-remove-confirm'))
    await waitFor(() => expect(screen.queryByText('Replies I’m owed')).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'Remove “Prep my day”' }))
    await waitFor(() => expect(screen.queryByText('Prep my day')).not.toBeInTheDocument())
  })
  it('keeps a past conversation listed and says so when deleting it fails', async () => {
    const at = '2026-12-01T10:00:00Z'
    server.use(
      http.get('*/api/assistant', () => HttpResponse.json({ name: 'Ask Acme', configured: true })),
      http.get('*/api/assistant/conversations', () =>
        HttpResponse.json({
          conversations: [{ id: 'c1', title: 'Budget', createdAt: at, updatedAt: at }],
        }),
      ),
      http.delete('*/api/assistant/conversations/:id', () =>
        HttpResponse.json(
          { error: { code: 'internal', message: 'Couldn’t delete it' } },
          { status: 500 },
        ),
      ),
    )
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: 'Past conversations' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete “Budget”' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t delete it')
    expect(screen.getByRole('button', { name: 'Delete “Budget”' })).toBeInTheDocument()
  })
})
