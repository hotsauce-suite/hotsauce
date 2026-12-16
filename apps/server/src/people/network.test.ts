import { expect, it, vi } from 'vitest'
import { HotsauceError } from '../errors.js'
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
it('treats a forbidden grant as needing Gmail reconnect', async () => {
  const fake = vi.fn()
  expect(
    await sentContacts(
      member,
      async () => {
        throw new HotsauceError('forbidden', 'Reconnect Google')
      },
      fake,
    ),
  ).toMatchObject({ connect: true, contacts: [] })
  expect(fake).not.toHaveBeenCalled()
})
it('limits sent mail to direct 1-on-1 recipients (excluding Cc), deduplicates and omits aliases', async () => {
  const rows = [
    { to: 'Dana <Dana@partner.com>' },
    { to: 'dana@partner.com' },
    { to: 'also@example.com' },
    { to: 'd@x.com, a@x.com' },
    { to: 'group@partner.com', cc: 'boss@partner.com' },
    // Bcc'd mail is not a one-to-one conversation, and Bcc'd people never become contacts.
    { to: 'open@partner.com', bcc: 'hidden@partner.com' },
  ]
  const urls: string[] = []
  const result = await sentContacts(member, grant, async (url) => {
    const u = new URL(String(url))
    urls.push(u.href)
    if (u.searchParams.has('labelIds'))
      return Response.json({ messages: rows.map((_, i) => ({ id: String(i) })) })
    const i = Number(u.pathname.split('/').pop())
    const row = rows[i]
    return Response.json({
      internalDate: String(1000 + i),
      snippet: 'private',
      payload: {
        headers: [
          { name: 'To', value: row?.to ?? '' },
          ...(row?.cc ? [{ name: 'Cc', value: row.cc }] : []),
          ...(row?.bcc ? [{ name: 'Bcc', value: row.bcc }] : []),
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
        u.includes(
          'format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Bcc&fields=internalDate,payload(headers)',
        ),
      ),
  ).toBe(true)
  expect(result.contacts).toEqual([
    { email: 'dana@partner.com', name: 'Dana', sent: 2, lastSent: new Date(1001).toISOString() },
  ])
})
it('returns connect:true and aborts remaining batches on 401/403 scope revocation', async () => {
  let calls = 0
  const messages = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}` }))
  const result = await sentContacts(member, grant, async (url) => {
    calls++
    const u = new URL(String(url))
    if (u.searchParams.has('labelIds')) return Response.json({ messages })
    return new Response('Insufficient Permission', { status: 403 })
  })
  expect(result).toMatchObject({ connect: true, contacts: [] })
  // List call + at most first batch of 8; never fires batches 2 and 3.
  expect(calls).toBeLessThanOrEqual(9)
})
it.each([
  ['403 rateLimitExceeded', 403, 'rateLimitExceeded'],
  ['403 userRateLimitExceeded', 403, 'userRateLimitExceeded'],
  ['429', 429, 'RESOURCE_EXHAUSTED'],
])('says try later, not reconnect, when Gmail is busy (%s)', async (_, status, reason) => {
  const result = sentContacts(member, grant, async () =>
    Response.json({ error: { errors: [{ reason }] } }, { status }),
  )
  await expect(result).rejects.toMatchObject({ code: 'rate_limited' })
  await expect(result).rejects.toThrow(/try again/i)
})
it('throws host_error when Gmail API is disabled (accessNotConfigured)', async () => {
  await expect(
    sentContacts(member, grant, async () => {
      return new Response(
        JSON.stringify({ error: { errors: [{ reason: 'accessNotConfigured' }] } }),
        {
          status: 403,
        },
      )
    }),
  ).rejects.toMatchObject({ code: 'host_error' })
})
it('uses only the question for AI, falls back on bad output, and caps fallback words to 8', async () => {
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
  expect((await interpret('   ')).filters.words).toEqual([])
  expect(
    (await interpret('one two three four five six seven eight nine ten')).filters.words,
  ).toEqual(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'])
  expect(factsFromAbout('Role: Lead\nRole: CEO').role).toBeUndefined()
})
