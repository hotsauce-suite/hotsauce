import { docUrl, expect, openApp, test, uid } from './fixtures'

// The app rail (ARCHITECTURE §6 shell): switch apps in one click, land where you left each,
// Settings, Acme Chat in a new tab, the account menu's Sign out, and the pinned apps with the
// launcher that holds every app (docs/PLAN-pinned-rail.md).

test('switches apps from the rail and returns to where each was', async ({ page, api, user }) => {
  const id = uid()
  const file = `docs/e2e-rail-${id}.md`
  await api.writeFile(user.team, file, `# Rail ${id}\n\nWhere I left off.\n`)

  await page.goto(docUrl(user.team, file))
  await expect(page.getByTestId('editor-content')).toContainText('Where I left off.')
  const rail = page.getByTestId('app-rail')
  await expect(rail.getByTestId('app-switch-docs')).toHaveAttribute('aria-current', 'page')

  await rail.getByTestId('app-switch-meetings').click()
  await expect(page).toHaveURL(/\/meetings$/)
  await expect(page.getByTestId('meetings-home')).toBeVisible()
  await expect(rail.getByTestId('app-switch-meetings')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('sidebar-app-name')).toHaveText('Meetings')

  // Back goes to the doc; the rail follows.
  await page.goBack()
  await expect(page.getByTestId('editor-content')).toContainText('Where I left off.')
  await expect(rail.getByTestId('app-switch-docs')).toHaveAttribute('aria-current', 'page')

  // Dictate isn't pinned: it opens from the launcher and shows below the pins while open.
  await openApp(page, 'dictate')
  await expect(page).toHaveURL(/\/dictate$/)
  await expect(rail.getByTestId('app-switch-dictate')).toHaveAttribute('aria-current', 'page')
  // Settings opens from the account menu; on its pages the account button is the one lit.
  await rail.getByTestId('account-menu').click()
  await page.getByTestId('menu-settings').click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(rail.getByTestId('account-menu')).toHaveAttribute('data-current', '')
  await expect(rail.locator('[aria-current="page"]')).toHaveCount(0)

  // Docs lands on the doc it was showing, not on Settings.
  await rail.getByTestId('app-switch-docs').click()
  await expect(page).toHaveURL((url) => url.pathname === docUrl(user.team, file))
  await expect(page.getByTestId('editor-content')).toContainText('Where I left off.')
})

test('opens Acme Chat in a new tab', async ({ page, context }) => {
  await context.route('https://chat.example.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Acme Chat</title>' }),
  )
  await page.goto('/docs')
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByTestId('app-link-chat').click(),
  ])
  await expect(popup).toHaveURL(/^https:\/\/chat\.example\.test\/?$/)
  // The app's tab stays where it was.
  await expect(page).toHaveURL(/\/docs$/)
})

test('Cmd-K jumps to an app by name', async ({ page }) => {
  await page.goto('/docs')
  await expect(page.getByTestId('app-rail')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('cmdk-input').fill('go to dictate')
  await page.getByTestId('cmdk-app-dictate').click()
  await expect(page).toHaveURL(/\/dictate$/)
})

test('the account menu shows the email and opens Settings, where Sign out is', async ({
  page,
  user,
}) => {
  await page.goto('/docs')
  await page.getByTestId('account-menu').click()
  await expect(page.getByTestId('account-email')).toHaveText(user.email)
  await expect(page.getByTestId('sign-out')).toHaveCount(0)
  await page.getByTestId('menu-settings').click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.getByTestId('settings-email')).toHaveText(user.email)
  await page.getByTestId('settings-sign-out').click()
  await expect(page).toHaveURL(/\/sign-in/)
  await expect(page.getByTestId('app-rail')).toHaveCount(0)
})

test('pins an app from the launcher, and the rail keeps it after a reload', async ({ page }) => {
  await page.goto('/docs')
  const rail = page.getByTestId('app-rail')
  await expect(rail.getByTestId('app-switch-tasks')).toBeVisible()
  await expect(rail.getByTestId('app-switch-notes')).toHaveCount(0)

  await page.getByTestId('launcher-button').click()
  const launcher = page.getByTestId('launcher')
  await launcher.getByTestId('launcher-edit').click()
  await launcher.getByTestId('launcher-toggle-notes').click()
  await launcher.getByTestId('launcher-unpin-tasks').click()
  await expect(rail.getByTestId('app-switch-notes')).toBeVisible()
  await expect(rail.getByTestId('app-switch-tasks')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(launcher).toHaveCount(0)

  await page.reload()
  await expect(rail.getByTestId('app-switch-notes')).toBeVisible()
  await expect(rail.getByTestId('app-switch-tasks')).toHaveCount(0)
  // Put the defaults back for the other tests that share this member.
  await page.getByTestId('launcher-button').click()
  await launcher.getByTestId('launcher-edit').click()
  await launcher.getByTestId('launcher-unpin-notes').click()
  await launcher.getByTestId('launcher-toggle-tasks').click()
  await expect(rail.getByTestId('app-switch-tasks')).toBeVisible()
})

test('the desktop rail icons are a quarter bigger than the phone bar, and every label fits', async ({
  page,
}) => {
  await page.goto('/docs')
  const rail = page.getByTestId('app-rail')
  await expect(rail).toBeVisible()
  const railBox = await rail.boundingBox()
  const icon = await rail.getByTestId('app-switch-docs').locator('svg').first().boundingBox()
  // 20px on the phone bar; 25px on the desktop rail (Morgan, Nov 13: halfway back from 30px).
  expect(icon?.width).toBeCloseTo(25, 1)
  expect(Math.round(railBox?.width ?? 0)).toBe(60)
  // No label is cut off: each one's text fits inside its item.
  const clipped = await rail
    .locator('a span.truncate')
    .evaluateAll((spans) =>
      spans.filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent),
    )
  expect(clipped).toEqual([])
})

test('a short window fades the rail out at the bottom until it is scrolled to the end', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 380 })
  await page.goto('/docs')
  const list = page.getByTestId('rail-apps')
  await expect(list).toHaveAttribute('data-more', 'true')
  await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await expect(list).not.toHaveAttribute('data-more')
  await page.setViewportSize({ width: 1280, height: 2000 })
  await list.evaluate((el) => el.scrollTo({ top: 0 }))
  await expect(list).not.toHaveAttribute('data-more')
})

test('every app can be pinned: the rail scrolls to the last one and the page never does', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/docs')
  const list = page.getByTestId('rail-apps')
  await expect(list.getByTestId('app-switch-tasks')).toBeVisible()
  const defaults = (await (await page.request.get('/api/pins')).json()) as { pins: string[] | null }
  try {
    await page.getByTestId('launcher-button').click()
    const launcher = page.getByTestId('launcher')
    await launcher.getByTestId('launcher-edit').click()
    const unpinned = launcher.locator('[data-testid^="launcher-toggle-"][aria-pressed="false"]')
    const ids: string[] = []
    while ((await unpinned.count()) > 0) {
      const first = unpinned.first()
      ids.push(((await first.getAttribute('data-testid')) ?? '').replace('launcher-toggle-', ''))
      await first.click()
    }
    expect(ids.length).toBeGreaterThan(2)
    await page.keyboard.press('Escape')

    const last = list.locator('a').last()
    await expect(last).toHaveAttribute('data-testid', `app-switch-${ids.at(-1)}`)
    // More pins than fit: the rail's list scrolls, the window doesn't.
    await expect(list).toHaveAttribute('data-more', 'true')
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await expect(list).not.toHaveAttribute('data-more')
    const pageScrolls = await page.evaluate(
      () => document.documentElement.scrollHeight > window.innerHeight,
    )
    expect(pageScrolls).toBe(false)
    // The launcher and the account button stay put below the list.
    await expect(page.getByTestId('launcher-button')).toBeInViewport()
    await expect(page.getByTestId('account-menu')).toBeInViewport()
  } finally {
    // Put this member's pins back, pass or fail, for the other tests that share them.
    await page.request.put('/api/pins', {
      data: { pins: defaults.pins ?? ['today', 'docs', 'tasks', 'meetings', 'chat'] },
    })
  }
})

// docs/PLAN-rail-account-menu.md R1 to R4, R7: the logo widens the rail and it stays wide; the
// gear, the music note and Feedback are gone from it; the account menu changes the theme.
test('the logo widens the rail, and the account menu switches the theme', async ({ page }) => {
  await page.goto('/docs')
  const rail = page.getByTestId('app-rail')
  for (const gone of ['settings-link', 'music-button', 'feedback-link']) {
    await expect(rail.getByTestId(gone)).toHaveCount(0)
  }
  const narrow = (await rail.boundingBox())?.width ?? 0
  await rail.getByTestId('rail-toggle').click()
  await expect(rail).toHaveAttribute('data-wide', '')
  await expect.poll(async () => (await rail.boundingBox())?.width ?? 0).toBeGreaterThan(narrow * 2)
  // The name sits beside the icon, on one line.
  const docs = rail.getByTestId('app-switch-docs')
  const icon = await docs.locator('svg').first().boundingBox()
  const name = await docs.getByText('Docs', { exact: true }).boundingBox()
  expect(name && icon && name.x > icon.x + icon.width).toBe(true)
  // The page beside the rail still fits: nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )

  await page.reload()
  await expect(page.getByTestId('app-rail')).toHaveAttribute('data-wide', '')

  // Resting on an entry says what it is.
  await page.getByTestId('app-switch-tasks').hover()
  await expect(page.getByTestId('rail-tip')).toContainText('To-dos for you and the team.')
  await page.mouse.move(600, 300)
  await expect(page.getByTestId('rail-tip')).toHaveCount(0)

  const html = page.locator('html')
  await page.getByTestId('account-menu').click()
  await page.getByTestId('menu-theme-dark').click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.getByTestId('menu-theme-light').click()
  await expect(html).toHaveAttribute('data-theme', 'light')
  await page.getByTestId('menu-theme-system').click()
  await expect(html).not.toHaveAttribute('data-theme')
  // Help and feedback folds open under itself (docs/PLAN-account-menu-simpler.md S4).
  await expect(page.getByTestId('menu-tour')).toHaveCount(0)
  await page.getByTestId('menu-help-group').click()
  await expect(page.getByTestId('menu-tour')).toBeVisible()
  await expect(page.getByTestId('menu-breaks')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('app-rail').getByTestId('rail-mascot')).toBeVisible()

  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('app-rail')).not.toHaveAttribute('data-wide', '')
})
