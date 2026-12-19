import { uid } from './fixtures'
import {
  expect,
  meSegment,
  parseMeetingUrl,
  startMicOnly,
  test,
  transcriptPath,
} from './meetings-fixtures'

test('Continue recording appends under a Resumed divider on the same meeting note', async ({
  page,
  member,
}) => {
  const title = `Continue check ${uid()}`
  await page.goto('/meetings/start')
  await page.getByTestId('start-title').fill(title)
  await startMicOnly(page)
  await expect(meSegment(page, 'me segment 1')).toBeVisible({ timeout: 5_000 })

  await page.getByTestId('stop').click()
  await page.waitForURL((url) => url.pathname.endsWith('.md'), { timeout: 10_000 })
  const note = parseMeetingUrl(page.url())

  // Wait for auto-enhance to finish so Continue recording is enabled.
  const continueBtn = page.getByTestId('continue-recording')
  await expect(continueBtn).toBeEnabled({ timeout: 15_000 })
  await continueBtn.click()

  await page.waitForURL((url) => url.pathname === '/meetings/start', { timeout: 10_000 })
  await expect(page.getByTestId('resume-meeting-title')).toHaveText(title)
  await expect(page.getByTestId('start-template')).toHaveCount(0)

  await startMicOnly(page)
  await expect(meSegment(page, 'me segment 1')).toBeVisible({ timeout: 5_000 })
  await page.getByTestId('stop').click()

  // Returns to the exact same meeting note URL with a Resumed divider in the transcript.
  await page.waitForURL((url) => url.pathname.endsWith(note.path), { timeout: 10_000 })
  await expect(page.getByTestId('transcript-resumed')).toBeVisible({ timeout: 10_000 })

  const transcript = await member.api.readFile(note.space, transcriptPath(note.path))
  expect(transcript?.content).toContain('--- Resumed ---')
})
