import { HttpResponse, http } from 'msw'
import { expect, it } from 'vitest'
import { server } from '../test/mockServer'
import { askAssistant } from './assistant'
import { meetingsApi } from './meetings'

// docs/PLAN-ai-limit-message.md L3: an answer that fails while streaming says when the limit
// resets in the member's own time zone, like any other failed call.

const resetsAt = '2027-01-01T00:00:00.000Z'
const stream = () =>
  new HttpResponse(
    `event: error\ndata: ${JSON.stringify({
      type: 'error',
      message: 'AI spending limit reached. It resets Jan 1, 12:00 AM UTC',
      details: { reason: 'spending_limit', resetsAt },
    })}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  )
const local = new Date(resetsAt).toLocaleString(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const said = {
  type: 'error',
  message: expect.stringContaining(`AI spending limit reached. It resets ${local},`),
}

it('Ask', async () => {
  server.use(http.post('/api/assistant/conversations/:id/messages', stream))
  const events: unknown[] = []
  await askAssistant('c1', { text: 'hi' }, (e) => events.push(e))
  expect(events).toEqual([expect.objectContaining(said)])
})

it('Live assist', async () => {
  server.use(http.post('/api/meetings/sessions/:id/assist/stream', stream))
  const events: unknown[] = []
  await meetingsApi.assistStream(
    's1',
    { mode: 'custom', prompt: 'hi', recentTranscript: [] },
    (e) => events.push(e),
  )
  expect(events).toEqual([expect.objectContaining(said)])
})
