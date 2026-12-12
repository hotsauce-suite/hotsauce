// Write it out in my voice (docs/PLAN-write-it-out.md) for the demo and tests: the points become
// short sentences in a friendly voice. The real server asks the AI with the member's own style.

import { delay, HttpResponse, http } from 'msw'

export function writeOutDemo(points: string, place: string): string {
  const said = points
    .split(/\r?\n|;/)
    .map((line) => line.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean)
    .map(
      (line) => `${line[0]?.toUpperCase() ?? ''}${line.slice(1)}${/[.!?]$/.test(line) ? '' : '.'}`,
    )
  if (place === 'checkin') return `Here's where I am. ${said.join(' ')}`
  if (place === 'email') return `Hi,\n\n${said.join(' ')}\n\nThanks,`
  return `Thanks! ${said.join(' ')} Shout if that doesn't work.`
}

export function writeOutHandlers(opts: { latencyMs?: number } = {}) {
  return [
    http.post('/api/write-out', async ({ request }) => {
      const body = (await request.json()) as { points?: string; place?: string }
      if (opts.latencyMs) await delay(opts.latencyMs)
      const points = (body.points ?? '').trim()
      if (!points) {
        return HttpResponse.json(
          { error: { code: 'bad_request', message: 'Jot down a few points first' } },
          { status: 400 },
        )
      }
      return HttpResponse.json({ text: writeOutDemo(points, body.place ?? 'comment') })
    }),
  ]
}
