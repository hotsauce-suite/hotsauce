import { uid } from './fixtures'
import { expect, startMicOnly, test } from './meetings-fixtures'

test('left rail live meeting button always returns to the active recording', async ({
  page,
  member: _member,
}) => {
  const title = `Rail return ${uid()}`
  await page.goto('/meetings/start')
  await page.getByTestId('start-title').fill(title)
  const id = await startMicOnly(page)
  const liveUrl = new RegExp(`/meetings/live/${id}$`)

  const liveButton = page.getByTestId('rail-live-meeting')
  await expect(liveButton).toBeVisible()
  await expect(liveButton).toHaveAttribute('data-state', 'recording')
  await expect(liveButton).toHaveAttribute('aria-current', 'page')

  // Leave for Docs, then jump straight back in one click.
  await page.getByTestId('app-switch-docs').click()
  await page.waitForURL(/\/docs(\/|$)/)
  await expect(liveButton).toBeVisible()
  await expect(liveButton).not.toHaveAttribute('aria-current', 'page')
  await liveButton.click()
  await page.waitForURL(liveUrl)
  await expect(liveButton).toHaveAttribute('aria-current', 'page')

  // Navigate to Meetings home and widen the rail: the title shows and one click returns.
  await page.getByTestId('app-switch-meetings').click()
  await page.waitForURL(/\/meetings$/)
  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('app-rail')).toHaveAttribute('data-wide', '')
  await expect(liveButton).toContainText(title)
  await liveButton.click()
  await page.waitForURL(liveUrl)

  // Stopping removes the live meeting button from the rail.
  await page.getByTestId('stop').click()
  await page.waitForURL((url) => url.pathname.endsWith('.md'), { timeout: 10_000 })
  await expect(liveButton).toHaveCount(0)
})
