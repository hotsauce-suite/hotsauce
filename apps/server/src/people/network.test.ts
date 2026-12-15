import { expect, it, vi } from 'vitest'
import { factsFromAbout, interpret, sentContacts } from './network.js'

const member = {
  email: 'me@example.com',
  emails: ['me@example.com', 'also@example.com'],
  userId: '1',
  handle: 'me',
  isAdmin: false,
  name: 'Me',
}
const grant = async () => ({
  token: 'test-only',
  scopes: ['https://www.googleapis.com/auth/gmail.metadata'],
})
it('requires metadata consent before sending any request', async () => {
  const fake = vi.fn()
  expect(
    await sentContacts(
      member,
      async () => ({ token: 'fake', scopes: ['calendar.readonly'] }),
      fake,
    ),
  ).toMatchObject({ connect: true })
  expect(fake).not.toHaveBeenCalled()
})
it('limits sent mail to direct recipients and dates, deduplicates and omits aliases', async () => {
  const headers = [
    'Dana <Dana@partner.com>',
    'dana@partner.com',
    'also@example.com',
    'd@x.com, a@x.com',
  ]
  const urls: string[] = []
  const result = await sentContacts(member, grant, async (url) => {
    const u = new URL(String(url))
    urls.push(u.href)
    if (u.searchParams.has('labelIds'))
      return Response.json({ messages: headers.map((_, i) => ({ id: String(i) })) })
    const i = Number(u.pathname.split('/').pop())
    return Response.json({
      internalDate: String(1000 + i),
      snippet: 'private',
      payload: {
        headers: [
          { name: 'To', value: headers[i] },
          { name: 'Subject', value: 'private' },
        ],
      },
    })
  })
  expect(urls[0]).toContain('labelIds=SENT')
  expect(
    urls
      .slice(1)
      .every((u) =>
        u.includes('format=metadata&metadataHeaders=To&fields=internalDate,payload(headers)'),
      ),
  ).toBe(true)
  expect(result.contacts).toEqual([
    { email: 'dana@partner.com', name: 'Dana', sent: 2, lastSent: new Date(1001).toISOString() },
  ])
})
it('uses only the question for AI and falls back on bad output', async () => {
  const question = 'Which founders have I met twice?'
  const filters = {
    words: ['founder'],
    minMeetings: 2,
    activity: 'any',
    audience: 'any',
    introduction: false,
  }
  const complete = vi
    .fn()
    .mockResolvedValueOnce({ text: JSON.stringify(filters) })
    .mockResolvedValueOnce({ text: 'invalid' })
  const ai = { model: 'test', llm: { complete } }
  expect(await interpret(question, ai)).toEqual({ filters, ai: true })
  expect(complete.mock.calls[0]?.[0].messages).toEqual([{ role: 'user', content: question }])
  expect((await interpret('Dana', ai)).ai).toBe(false)
  expect(factsFromAbout('Role: Lead\nRole: CEO').role).toBeUndefined()
})
