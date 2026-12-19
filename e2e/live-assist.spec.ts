import { expect, meSegment, startMicOnly, test } from './meetings-fixtures'

test('Live assist streams answers during a recording and adds them to notes', async ({
  page,
  member: _member,
}) => {
  await page.goto('/meetings/start')
  await page.getByTestId('start-title').fill('Live assist E2E call')
  await startMicOnly(page)
  await expect(meSegment(page, 'me segment 1')).toBeVisible({ timeout: 5_000 })

  // Live assist starts off by default; one click opens the right-hand pane and starts listening.
  await expect(page.getByTestId('live-assist-pane')).toHaveCount(0)
  await page.getByTestId('live-assist-toggle').click()
  await expect(page.getByTestId('live-assist-pane')).toBeVisible()
  await expect(page.getByTestId('live-assist-listening')).toBeVisible()

  // Trigger a manual custom question and verify streamed answer card appears.
  await page.getByTestId('live-assist-input').fill('What should I say about the Q2 launch?')
  await page.getByTestId('live-assist-send').click()
  const card = page.getByTestId('live-assist-card').first()
  await expect(card).toBeVisible({ timeout: 10_000 })
  await expect(card.getByTestId('live-assist-add-notes')).toBeVisible({ timeout: 10_000 })

  // One-click Add to notes inserts the card into the live notepad.
  await card.getByTestId('live-assist-add-notes').click()
  await expect(card.getByTestId('live-assist-add-notes')).toContainText('Added to notes')
  await expect(page.getByTestId('live-notepad')).toContainText(
    'What should I say about the Q2 launch?',
  )

  // Trigger Answer last question and verify newest card stacks on top.
  await page.getByTestId('live-assist-answer-last').click()
  await expect(page.getByTestId('live-assist-card')).toHaveCount(2, { timeout: 10_000 })

  // Clean up by stopping the session.
  await page.getByTestId('stop').click()
  await page.waitForURL(/\/meetings\/[^/]+\/meetings\//, { timeout: 10_000 })
})
