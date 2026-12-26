import type { Request } from '@playwright/test'
import { expect, parseDocUrl, pressCommandK, test, typeAtEnd, uid, waitForSave } from './fixtures'

// Fast cross-browser smoke suite: runs on both desktop-chromium and desktop-webkit (Safari engine)
// in CI so WebKit-specific CSS, storage, keyboard, or CodeMirror regressions are caught early.

test('core workflow runs cleanly with zero uncaught errors (Today, Docs, Tasks, Cmd-K, Theme)', async ({
  page,
  api,
  waitForState,
}) => {
  test.setTimeout(60_000)
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // Safari reports an API request cut off by a reload or navigation as an uncaught error ("Fetch
  // API cannot load … due to access control checks"), although the page handles its failure.
  // So the test lets the page's own requests finish before it navigates; any other error still fails it.
  const inFlight = new Set<Request>()
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) inFlight.add(r)
  })
  page.on('requestfinished', (r) => inFlight.delete(r))
  page.on('requestfailed', (r) => inFlight.delete(r))
  const settle = () => expect.poll(() => inFlight.size, { timeout: 10_000 }).toBe(0)

  // 1. Sign-in lands on Today with clock, greeting, and navigation.
  await expect(page).toHaveURL(/\/today$/)
  await expect(page.getByTestId('today-time')).toHaveText(/\d{1,2}:\d{2}/)
  await expect(page.getByTestId('today-greeting')).toHaveText(/^Good /)

  // 2. Docs: navigate via the app rail, create, type, commit to Git, and survive a full reload.
  const id = uid()
  const marker = `WebKit smoke ${id}`
  await page.getByTestId('app-switch-docs').click()
  await page.getByTestId('new-doc').click()
  await expect(page).toHaveURL((url) => /^\/docs\/[^/]+\/.+\.md$/.test(url.pathname))
  const doc = parseDocUrl(page.url())

  const editor = page.getByTestId('editor-content')
  await expect(editor).toBeVisible()
  await editor.click()
  const saved = waitForSave(page, marker, 8_000)
  await typeAtEnd(page, marker)
  expect((await saved).ok()).toBe(true)
  await waitForState('save-state', 'committed', { timeout: 5_000 })

  await settle()
  await page.reload()
  await expect(page.getByTestId('editor-content')).toContainText(marker)
  expect((await api.readFile(doc.space, doc.path))?.content).toContain(marker)

  // 3. Command-K search finds the new doc and opens it.
  await page.getByTestId('app-switch-docs').click()
  await expect(page.getByTestId('sidebar')).toBeVisible()
  await pressCommandK(page)
  const result = page.getByTestId('search-result').filter({ hasText: marker })
  await expect(async () => {
    await page.getByTestId('cmdk-input').fill(marker)
    await expect(result.first()).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 8_000 })
  await result.first().click()
  await expect(page).toHaveURL(new RegExp(`${doc.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))

  // 4. Tasks: open via the app rail, quick-add a task, and complete it.
  const taskTitle = `Smoke task ${id}`
  await page.getByTestId('app-switch-tasks').click()
  await expect(page.getByTestId('tasks-page')).toBeVisible()
  await page.getByTestId('quick-add-open').click()
  const quickInput = page.getByTestId('quick-add-input')
  await expect(quickInput).toBeVisible()
  await quickInput.fill(`${taskTitle} today`)
  await quickInput.press('Enter')
  const row = page.getByTestId('task-row').filter({ hasText: taskTitle })
  await expect(row).toBeVisible()
  const completed = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      /\/api\/tasks\/.+\/complete$/.test(new URL(r.url()).pathname) &&
      r.ok(),
  )
  await row.getByRole('checkbox').click()
  await expect(row).toHaveCount(0)
  await completed

  // 5. Theme toggle persists across reload.
  await settle()
  await page.goto('/settings/appearance')
  const html = page.locator('html')
  await page.getByTestId('theme-picker').getByText('Dark', { exact: true }).click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await settle()
  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.getByTestId('theme-picker').getByText('System', { exact: true }).click()
  await expect(html).not.toHaveAttribute('data-theme')

  expect(pageErrors).toEqual([])
})
