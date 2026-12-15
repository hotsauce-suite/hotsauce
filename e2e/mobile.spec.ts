import type { Page } from '@playwright/test'
import { docUrl, expect, test, typeAtEnd, uid, waitForSave } from './fixtures'

// Runs only in the mobile-chromium project (Pixel 7 viewport, touch).

test('a phone can open a doc, type, and commit', async ({ page, api, user, waitForState }) => {
  const id = uid()
  const file = `docs/e2e-mobile-${id}.md`
  const text = `Typed on a phone ${id}`
  await api.writeFile(user.team, file, `# Mobile ${id}\n\nWritten on the go.\n`)

  await page.goto(docUrl(user.team, file))
  await expect(page.getByTestId('editor')).toBeVisible()
  const editor = page.getByTestId('editor-content')
  await expect(editor).toContainText('Written on the go.')

  await editor.tap()
  // A busy runner can spend several seconds behind another team-space write.
  // Keep checking the actual save response and committed state.
  const saved = waitForSave(page, text, 10_000)
  await typeAtEnd(page, text)
  expect((await saved).ok()).toBe(true)
  await waitForState('save-state', 'committed', { timeout: 10_000 })

  expect((await api.readFile(user.team, file))?.content).toContain(text)
})

test('a phone switches apps from the bottom tab bar, and nothing scrolls sideways', async ({
  page,
}) => {
  await page.goto('/docs')
  const bar = page.getByTestId('app-rail')
  await expect(bar).toBeVisible()
  // Flush with the bottom of the screen, once its slide-in has finished.
  const viewport = page.viewportSize()
  await expect
    .poll(async () => {
      const box = await bar.boundingBox()
      return box && Math.round(box.y + box.height)
    })
    .toBe(viewport?.height)
  // The phone bar keeps its 20px icons; only the desktop rail's grew (Morgan, Nov 13).
  const icon = await bar.getByTestId('app-switch-docs').locator('svg').first().boundingBox()
  expect(icon?.width).toBeCloseTo(20, 1)

  await bar.getByTestId('app-switch-meetings').tap()
  await expect(page).toHaveURL(/\/meetings$/)
  await expect(page.getByTestId('meetings-home')).toBeVisible()
  await expect(bar.getByTestId('app-switch-meetings')).toHaveAttribute('aria-current', 'page')

  const widths = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="app-rail"] > div') as HTMLElement
    return {
      page: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      bar: bar.scrollWidth,
      barBox: bar.clientWidth,
    }
  })
  expect(widths.page).toBeLessThanOrEqual(widths.viewport)
  expect(widths.bar).toBeLessThanOrEqual(widths.barBox)

  // The app's own sidebar is still in the drawer.
  await page.getByRole('button', { name: 'Open sidebar' }).first().tap()
  await expect(page.getByTestId('sidebar-app-name')).toHaveText('Meetings')
})

test('a phone reaches every app from the Apps sheet', async ({ page }) => {
  await page.goto('/today')
  const bar = page.getByTestId('app-rail')
  await expect(bar.getByRole('link')).toHaveCount(4)
  // Five even tabs, each at least a thumb wide.
  const widths = await bar
    .locator('a, button')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))
  expect(widths).toHaveLength(5)
  for (const width of widths) expect(width).toBeGreaterThanOrEqual(56)

  await bar.getByTestId('apps-menu').tap()
  const sheet = page.getByRole('dialog', { name: 'All apps' })
  await expect(sheet).toBeVisible()
  await sheet.getByTestId('apps-sheet-files').tap()
  await expect(page).toHaveURL(/\/files/)
  await expect(sheet).toHaveCount(0)
  await expect(bar.getByTestId('apps-menu')).toHaveClass(/text-ember/)

  // A tap outside closes it without going anywhere.
  await bar.getByTestId('apps-menu').tap()
  await expect(sheet).toBeVisible()
  await page.mouse.click(200, 60)
  await expect(sheet).toHaveCount(0)
  await expect(page).toHaveURL(/\/files/)
})

test('a phone chooses the apps on its tab bar, and they stay after a reload', async ({ page }) => {
  // The member is shared by every spec in this run: start from the defaults and put them back.
  const defaults = ['today', 'docs', 'tasks', 'meetings']
  await page.request.put('/api/phone-pins', { data: { pins: defaults } })
  try {
    await choose(page)
  } finally {
    await page.request.put('/api/phone-pins', { data: { pins: defaults } })
  }
})

async function choose(page: Page) {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('/today')
  const bar = page.getByTestId('app-rail')
  await bar.getByTestId('apps-menu').tap()
  const sheet = page.getByRole('dialog', { name: 'All apps' })
  await sheet.getByTestId('apps-sheet-edit').tap()
  await sheet.getByTestId('apps-sheet-toggle-clips').tap()
  await expect(sheet.getByTestId('apps-sheet-help')).toContainText('holds 5 apps')
  await expect(sheet.getByTestId('apps-sheet-toggle-notes')).toBeDisabled()
  await sheet.getByTestId('apps-sheet-remove-docs').tap()
  await sheet.getByTestId('apps-sheet-edit').tap()
  await page.mouse.click(200, 60)
  await expect(sheet).toHaveCount(0)

  const tabs = () =>
    bar.locator('a, button').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
  const chosen = [
    'app-switch-today',
    'app-switch-tasks',
    'app-switch-meetings',
    'app-switch-clips',
    'apps-menu',
  ]
  await expect.poll(tabs).toEqual(chosen)
  await page.reload()
  await expect.poll(tabs).toEqual(chosen)

  // Five apps and Apps fit a 375px iPhone: six even tabs, every label whole.
  await bar.getByTestId('apps-menu').tap()
  await sheet.getByTestId('apps-sheet-edit').tap()
  await sheet.getByTestId('apps-sheet-toggle-briefcast').tap()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await tabs()).length).toBe(6)
  const fit = await bar.locator('a, button').evaluateAll((els) =>
    els.map((el) => {
      const label = el.querySelector('span:last-child') as HTMLElement
      return {
        width: el.getBoundingClientRect().width,
        clipped: label.scrollWidth > label.clientWidth,
      }
    }),
  )
  for (const tab of fit) {
    expect(tab.width).toBeGreaterThanOrEqual(56)
    expect(tab.clipped).toBe(false)
  }
}

test('iPhone 14 layout keeps Today edit bar, Meetings Start, tables, and touch inputs clean', async ({
  page,
  api,
  user,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })

  // Today edit bar wraps cleanly so Cancel and Done stay inside 390px.
  await page.goto('/today')
  await page.getByTestId('today-edit').tap()
  await expect(page.getByTestId('today-edit-bar')).toBeVisible()
  const editBoxes = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    const cancel = document.querySelector('[data-testid="today-cancel"]')?.getBoundingClientRect()
    const done = document.querySelector('[data-testid="today-done"]')?.getBoundingClientRect()
    return {
      vw,
      pageOverflow: document.documentElement.scrollWidth > vw,
      cancelFits: Boolean(cancel && cancel.left >= 0 && cancel.right <= vw),
      doneFits: Boolean(done && done.left >= 0 && done.right <= vw),
    }
  })
  expect(editBoxes.pageOverflow).toBe(false)
  expect(editBoxes.cancelFits).toBe(true)
  expect(editBoxes.doneFits).toBe(true)
  await page.getByTestId('today-cancel').tap()

  // On /meetings/start, the floating Ask button sits above the sticky Start recording button.
  await page.goto('/meetings/start')
  const startButton = page.getByRole('button', { name: 'Start recording' })
  await expect(startButton).toBeVisible()
  const askButton = page.getByTestId('assistant-open')
  await expect(askButton).toBeVisible()
  const fabBox = await askButton.boundingBox()
  const startBox = await startButton.boundingBox()
  if (!fabBox || !startBox) throw new Error('expected Ask and Start recording buttons')
  expect(fabBox.y + fabBox.height).toBeLessThanOrEqual(startBox.y)

  // Editable inputs on a coarse-pointer phone stay >= 16px so iOS Safari never auto-zooms.
  await page.goto('/settings')
  const searchInput = page.getByRole('searchbox')
  await expect(searchInput).toBeVisible()
  const fontSize = await searchInput.evaluate((el) =>
    Number.parseFloat(getComputedStyle(el).fontSize),
  )
  expect(fontSize).toBeGreaterThanOrEqual(16)

  // Wide Markdown tables scroll inside their own widget without widening the document or breaking headers.
  const id = uid()
  const file = `docs/e2e-ios-table-${id}.md`
  await api.writeFile(
    user.team,
    file,
    [
      `# Table ${id}`,
      '',
      'A paragraph that should wrap cleanly inside an iPhone 14 viewport.',
      '',
      '| Milestone | Owner | Status | Target Date | Notes |',
      '| --- | --- | --- | --- | --- |',
      '| iOS Safari zoom fix | Rajiv | In review | Dec 18 | Keep inputs at least 16px |',
    ].join('\n'),
  )
  await page.goto(docUrl(user.team, file))
  const tableWidget = page.locator('.cm-lp-table-widget').first()
  await expect(tableWidget).toBeVisible()
  const tableMetrics = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    const widget = document.querySelector('.cm-lp-table-widget') as HTMLElement
    const content = document.querySelector('.hotsauce-editor .cm-content') as HTMLElement
    const headers = [...widget.querySelectorAll('th')].map((th) => getComputedStyle(th).whiteSpace)
    return {
      vw,
      pageScrollW: document.documentElement.scrollWidth,
      contentW: Math.round(content.getBoundingClientRect().width),
      widgetClientW: widget.clientWidth,
      widgetScrollW: widget.scrollWidth,
      headers,
    }
  })
  expect(tableMetrics.pageScrollW).toBeLessThanOrEqual(tableMetrics.vw)
  expect(tableMetrics.contentW).toBeLessThanOrEqual(tableMetrics.vw)
  expect(tableMetrics.widgetClientW).toBeLessThanOrEqual(tableMetrics.vw)
  expect(tableMetrics.widgetScrollW).toBeGreaterThan(tableMetrics.widgetClientW)
  for (const ws of tableMetrics.headers) expect(ws).toBe('nowrap')
})
