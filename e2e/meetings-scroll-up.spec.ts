import { uid } from './fixtures'
import { expect, test } from './meetings-fixtures'

test('lands on Coming up, scrolls up through chunked past notes, and jumps back to Today', async ({
  page,
  member,
}) => {
  const tag = uid()
  const now = Date.now()
  // Seed 25 saved meetings (1 = oldest, 25 = most recent, 1 hour apart in the recent past).
  await Promise.all(
    Array.from({ length: 25 }, (_, idx) => {
      const num = idx + 1
      const iso = new Date(now - (26 - num) * 3_600_000).toISOString()
      const slug = String(num).padStart(2, '0')
      return member.api.writeFile(
        member.personal,
        `meetings/2026/12/scroll-${tag}-${slug}.md`,
        `---\ntype: meeting\ntitle: Sync ${tag} item ${num}\ndate: ${iso}\n---\n# Sync ${tag} item ${num}\n\nNotes.\n`,
      )
    }),
  )

  await page.goto('/meetings')

  const scroller = page.getByTestId('meetings-scroll')
  const items = page.getByTestId('meeting-item')
  await expect(items).toHaveCount(20)

  // Initial load lands on Coming up with past meetings scrolled above the fold.
  await expect(page.getByRole('heading', { name: 'Coming up' })).toBeInViewport()
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)

  // Chronological order: #6 at top of the 20-item window, #25 right above Coming up.
  const firstTitles = await items.evaluateAll((els) =>
    els.map((el) => el.querySelector('.font-medium')?.textContent ?? ''),
  )
  expect(firstTitles[0]).toBe(`Sync ${tag} item 6`)
  expect(firstTitles[19]).toBe(`Sync ${tag} item 25`)

  // Scroll up to the top of past meetings -> Load older meetings and Today jump pill appear.
  await scroller.evaluate((el) => {
    el.scrollTop = 0
  })
  const loadOlder = page.getByTestId('load-older-meetings')
  await expect(loadOlder).toBeInViewport()
  const jumpToday = page.getByTestId('jump-to-today')
  await expect(jumpToday).toBeVisible()
  await expect(jumpToday).toContainText('Today')

  // Loading older meetings prepends #1..#5 and compensates scrollTop so the view does not jump.
  await loadOlder.click()
  await expect(items).toHaveCount(25)
  await expect(loadOlder).toHaveCount(0)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await expect(items.first()).toContainText(`Sync ${tag} item 1`)
  await expect(items.last()).toContainText(`Sync ${tag} item 25`)

  // Clicking Today brings Coming up right back into the viewport and clears the jump pill.
  await jumpToday.click()
  await expect(page.getByRole('heading', { name: 'Coming up' })).toBeInViewport()
  await expect(jumpToday).toHaveCount(0)

  // Search finds a meeting and clearing search re-anchors back to Coming up in a real browser.
  const search = page.getByTestId('meetings-search')
  await search.fill(`Sync ${tag} item 1`)
  await expect(items.filter({ hasText: `Sync ${tag} item 1` }).first()).toBeVisible()
  await search.fill('')
  await expect(page.getByRole('heading', { name: 'Coming up' })).toBeInViewport()
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)
})
