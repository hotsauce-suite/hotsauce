import { uid } from './fixtures'
import { expect, test } from './meetings-fixtures'

// Year in review (docs/PLAN-year-in-review.md): the member's year from their own notes, the quote
// picked from what they said, Another, Save as image, and the team tab.
test('shows the member’s year, shuffles the quote and saves a card as an image', async ({
  page,
  member,
}) => {
  // Twelve commits and a reindex before the page opens: more than the default budget on a busy runner.
  test.setTimeout(90_000)
  const id = uid()
  // A year no other test writes meetings in, so the numbers are this test's alone.
  const year = 2019
  for (let i = 0; i < 6; i++) {
    const slug = `2019-0${i + 1}-10-review-${i}-${id}`
    await member.api.writeFile(
      member.personal,
      `meetings/2019/0${i + 1}/${slug}.md`,
      [
        '---',
        'type: meeting',
        `title: Review ${i}`,
        `date: 2019-0${i + 1}-10T15:00:00Z`,
        `duration_min: ${30 + i}`,
        'attendees:',
        '  - Dana Lee <dana@acme.example>',
        `transcript: ${slug}.transcript.md`,
        '---',
        `# Review ${i}`,
        '',
      ].join('\n'),
    )
    await member.api.writeFile(
      member.personal,
      `meetings/2019/0${i + 1}/${slug}.transcript.md`,
      `# Review ${i}: transcript\n\n[00:00:01] **Me:** In review ${i} we agreed to ship the smaller version first.\n`,
    )
  }
  // The index takes the commits just after they land.
  await expect
    .poll(async () => {
      const res = await member.request.get(`/api/recap?year=${year}&tz=UTC`)
      return ((await res.json()) as { meetings: { meetings: number } }).meetings.meetings
    })
    .toBe(6)

  await page.goto(`/meetings/recap?year=${year}`)
  await expect(page.getByTestId('recap-meetings')).toContainText('6')
  await expect(page.getByTestId('recap-top-people')).toContainText('Dana Lee')
  await expect(page.getByTestId('recap-title')).toHaveText('Chief of Fake Meetings')
  const quote = page.getByTestId('recap-quote-text')
  await expect(quote).toContainText('we agreed to ship the smaller version first')
  const first = await quote.textContent()
  await page.getByTestId('recap-shuffle').click()
  await expect(quote).not.toHaveText(first ?? '')

  const download = page.waitForEvent('download')
  await page.getByTestId('recap-meetings-save').click()
  expect((await download).suggestedFilename()).toBe(`year-in-review-${year}-meetings.png`)

  await page.getByTestId('recap-tab-team').click()
  await expect(page.getByTestId('recap-team-cover')).toContainText(`${year} in`, {
    timeout: 15_000,
  })
  await expect(page.getByTestId('recap-team-meetings')).toBeVisible()
})
