import { signIn, uid } from './fixtures'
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

test('dismissing the Today review banner sticks across devices and Settings links to it until Jan 31', async ({
  page,
  member,
  browser,
}) => {
  // Set system time inside the January 16–31 window so the test passes on any calendar day.
  await page.clock.setSystemTime(new Date(2027, 0, 20, 12, 0, 0))
  await page.goto('/today')
  const banner = page.getByTestId('recap-banner')
  await expect(banner).toBeVisible()
  await expect(page.getByTestId('recap-banner-open')).toHaveAttribute(
    'href',
    '/meetings/recap?year=2026',
  )

  const dismissed = page.waitForResponse(
    (res) => res.url().includes('/api/me/recap-banner/dismiss') && res.ok(),
  )
  await page.getByTestId('recap-banner-close').click()
  await expect(banner).toBeHidden()
  await dismissed

  // Open on a completely fresh browser context (simulating a second device) for the same account.
  const secondDevice = await browser.newContext()
  try {
    const secondPage = await secondDevice.newPage()
    await secondPage.clock.setSystemTime(new Date(2027, 0, 20, 12, 0, 0))
    await signIn(secondPage, member.email)
    await secondPage.goto('/today')
    await expect(secondPage.getByTestId('today')).toBeVisible()
    await expect(secondPage.getByTestId('today-tasks')).toBeVisible()
    await expect(secondPage.getByTestId('recap-banner')).toBeHidden()

    // Settings still offers access to 2026 in review through January 31.
    await secondPage.goto('/settings')
    const settingsLink = secondPage.getByTestId('settings-year-in-review')
    await expect(settingsLink).toBeVisible()
    await expect(settingsLink).toHaveText(/2026 in review/)
    await settingsLink.click()
    await expect(secondPage).toHaveURL(/\/meetings\/recap\?year=2026/)

    // After January 31 (February 1), the Settings link is gone too.
    const febPage = await secondDevice.newPage()
    await febPage.clock.setSystemTime(new Date(2027, 1, 1, 12, 0, 0))
    await febPage.goto('/settings')
    await expect(febPage.getByTestId('settings-help')).toBeVisible()
    await expect(febPage.getByTestId('settings-year-in-review')).toBeHidden()
    await febPage.close()
  } finally {
    await secondDevice.close()
  }
})
