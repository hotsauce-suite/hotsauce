import { expect, parseDocUrl, pressCommandK, test, typeAtEnd, uid, waitForSave } from './fixtures'

// Fast cross-browser smoke suite: runs on both desktop-chromium and desktop-webkit (Safari engine)
// in CI so WebKit-specific CSS, storage, keyboard, or CodeMirror regressions are caught early.

test('core workflow runs cleanly with zero uncaught errors (Today, Docs, Tasks, Cmd-K, Theme)', async ({
  page,
  api,
  waitForState,
}) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  // 1. Today loads with clock, greeting, and navigation.
  await page.goto('/today')
  await expect(page).toHaveURL(/\/today$/)
  await expect(page.getByTestId('today-time')).toHaveText(/\d{1,2}:\d{2}/)
  await expect(page.getByTestId('today-greeting')).toHaveText(/^Good /)

  // 2. Docs: create, type, commit to Git, and survive a full reload.
  const id = uid()
  const marker = `WebKit smoke ${id}`
  await page.goto('/docs')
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

  await page.reload()
  await expect(page.getByTestId('editor-content')).toContainText(marker)
  expect((await api.readFile(doc.space, doc.path))?.content).toContain(marker)

  // 3. Command-K search finds the new doc and opens it.
  await page.goto('/docs')
  await expect(page.getByTestId('sidebar')).toBeVisible()
  await pressCommandK(page)
  const result = page.getByTestId('search-result').filter({ hasText: marker })
  await expect(async () => {
    await page.getByTestId('cmdk-input').fill(marker)
    await expect(result.first()).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 8_000 })
  await result.first().click()
  await expect(page).toHaveURL(new RegExp(`${doc.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))

  // 4. Tasks: quick-add via keyboard shortcut and complete.
  const taskTitle = `Smoke task ${id}`
  await page.goto('/tasks/today')
  await expect(page.getByTestId('tasks-page')).toBeVisible()
  await page.keyboard.press('q')
  const quickInput = page.getByTestId('quick-add-input')
  await expect(quickInput).toBeFocused()
  await quickInput.fill(`${taskTitle} today`)
  await quickInput.press('Enter')
  const row = page.getByTestId('task-row').filter({ hasText: taskTitle })
  await expect(row).toBeVisible()
  await row.getByRole('checkbox').click()
  await expect(row).toHaveCount(0)

  // 5. Theme toggle persists across reload.
  await page.goto('/settings/appearance')
  const html = page.locator('html')
  await page.getByTestId('theme-picker').getByText('Dark', { exact: true }).click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.getByText('Match my device').click()
  await expect(html).not.toHaveAttribute('data-theme')

  expect(pageErrors).toEqual([])
})
