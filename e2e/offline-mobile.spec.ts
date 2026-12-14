import type { Page } from '@playwright/test'
import { docText, docUrl, expect, test, uid } from './fixtures'

// docs/PLAN-offline.md, step B (B11): on a phone, what was read opens again with no signal.
// Runs in the mobile-chromium project (Pixel 7).

async function offlineReady(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), undefined, {
    timeout: 30_000,
  })
}

test('tasks, notes and a doc read on the phone open again offline, labelled as a copy (B2, B3, B7, B9, B11)', async ({
  page,
  context,
  api,
  user,
}) => {
  const word = `plane${uid()}`.replace(/[^a-z0-9]/gi, '')
  const task = `Pack the charger ${word}`
  const note = `Gate 12 ${word}`
  const file = `docs/trip-${uid()}.md`
  await api.post('/api/tasks', { title: task })
  await api.post('/api/notes', { title: note, body: 'Boarding at 9.' })
  await api.writeFile(user.team, file, `# Trip\n\nSeat 14C ${word}.\n`)

  // Read each once while online.
  await page.goto('/tasks')
  await expect(page.getByText(task)).toBeVisible()
  await offlineReady(page)
  await page.goto('/notes')
  await expect(page.getByText(note)).toBeVisible()
  await page.goto(docUrl(user.team, file))
  await expect(docText(page)).toContainText('Seat 14C')
  // Let the device finish keeping the last answers.
  await page.waitForTimeout(500)

  await context.setOffline(true)
  await page.goto('/tasks')
  await expect(page.getByTestId('offline-bar')).toBeVisible()
  await expect(page.getByText(task)).toBeVisible()
  await expect(page.getByTestId('offline-copy-time')).toContainText(
    'Showing what’s on this device, as of',
  )
  await expect(page.getByTestId('offline-empty')).toHaveCount(0)

  // A fresh start with no signal: the app opens as this member, and Notes from the device.
  await page.goto('/notes')
  await page.reload()
  await expect(page.getByTestId('offline-bar')).toBeVisible()
  await expect(page.getByText(note)).toBeVisible()

  await page.goto(docUrl(user.team, file))
  await expect(docText(page)).toContainText('Seat 14C')
  await page.screenshot({ path: 'test-results/offline-mobile-doc.png' })

  // Back online: the copy line goes and the live answer takes over.
  await context.setOffline(false)
  await expect(page.getByTestId('offline-bar')).toBeHidden({ timeout: 20_000 })
  await expect(page.getByTestId('offline-copy-time')).toHaveCount(0)
})
