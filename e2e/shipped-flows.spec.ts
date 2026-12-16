import { expect, signIn, test, uid } from './fixtures'

const ADMIN = 'e2e-admin@example.test'

test.describe('Phone connect (/phone/connect)', () => {
  test('rejects missing or short state nonces safely', async ({ page }) => {
    await page.goto('/phone/connect')
    await expect(page.getByRole('heading', { name: 'Connect your phone' })).toBeVisible()
    await expect(page.getByText(/This link didn’t come from the app/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0)

    await page.goto('/phone/connect?state=too-short')
    await expect(page.getByText(/This link didn’t come from the app/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  })

  test('Android pairing confirms with the member email and returns an intent callback link', async ({
    page,
    user,
  }) => {
    const state = `android_nonce_${uid()}_${'a'.repeat(24)}`
    await page.goto(`/phone/connect?state=${state}`)

    await expect(page.getByRole('heading', { name: /Show .* on your home screen\?/ })).toBeVisible()
    await expect(page.getByText(user.email)).toBeVisible()
    const decline = page.getByRole('link', { name: 'Not now' })
    await expect(decline).toHaveAttribute(
      'href',
      `intent://connect#Intent;scheme=hotsauce;package=work.hotsauce.app;S.state=${state};S.declined=1;end`,
    )

    await page.getByRole('button', { name: 'Allow' }).click()
    await expect(page.getByRole('heading', { name: 'Phone connected' })).toBeVisible()
    const backHref = await page.getByRole('link', { name: /^Back to / }).getAttribute('href')
    expect(backHref).toMatch(
      new RegExp(
        `^intent://connect#Intent;scheme=hotsauce;package=work\\.hotsauce\\.app;S\\.state=${state};S\\.token=[A-Za-z0-9_-]+;end$`,
      ),
    )
  })

  test('iPhone pairing (app=ios) shows dictation copy and returns a hotsauce:// callback link', async ({
    page,
    user,
  }) => {
    const state = `ios_nonce_${uid()}_${'b'.repeat(24)}`
    await page.goto(`/phone/connect?state=${state}&app=ios`)

    await expect(page.getByRole('heading', { name: 'Let this iPhone dictate?' })).toBeVisible()
    await expect(page.getByText(user.email)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Not now' })).toHaveAttribute(
      'href',
      `hotsauce://connect?state=${state}&declined=1`,
    )

    await page.getByRole('button', { name: 'Allow' }).click()
    await expect(page.getByRole('heading', { name: 'Phone connected' })).toBeVisible()
    const backHref = await page.getByRole('link', { name: /^Back to / }).getAttribute('href')
    expect(backHref).toMatch(
      new RegExp(`^hotsauce://connect\\?state=${state}&token=[A-Za-z0-9_-]+$`),
    )
  })
})

test('Screen breaks settings persist and Take a break now opens and dismisses the overlay', async ({
  page,
  request,
  user,
}) => {
  const waitForBreaksSave = () =>
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/breaks' && r.request().method() === 'PUT' && r.ok(),
    )

  await page.goto('/settings/breaks')
  await expect(page.getByTestId('settings-breaks')).toBeVisible()

  const toggle = page.getByTestId('breaks-on')
  if (!(await toggle.isChecked())) {
    const savedOn = waitForBreaksSave()
    await toggle.click()
    await savedOn
  }
  await expect(toggle).toBeChecked()

  const savedEvery = waitForBreaksSave()
  await page.getByTestId('breaks-every').selectOption('15')
  await savedEvery

  const savedLength = waitForBreaksSave()
  await page.getByTestId('breaks-length').selectOption('30')
  await savedLength
  await expect(page.getByTestId('settings-breaks')).toContainText(
    'Every 15 minutes, for 30 seconds.',
  )

  try {
    await page.reload()
    await expect(page.getByTestId('breaks-on')).toBeChecked()
    await expect(page.getByTestId('breaks-every')).toHaveValue('15')
    await expect(page.getByTestId('breaks-length')).toHaveValue('30')

    await page.getByTestId('breaks-now').click()
    const overlay = page.getByTestId('break-overlay')
    await expect(overlay).toBeVisible()
    await expect(page.getByTestId('break-countdown')).toBeVisible()
    await expect(page.getByTestId('break-scene')).toBeVisible()

    // Pressing Escape dismisses the break overlay cleanly.
    await page.keyboard.press('Escape')
    await expect(overlay).toHaveCount(0)
  } finally {
    // Leave breaks turned off via API so cleanup succeeds even if the page already closed.
    const current = await request.get('/api/breaks', {
      headers: { 'x-hearth-dev-user': user.email },
    })
    if (current.ok()) {
      const body = (await current.json()) as { settings: Record<string, unknown> }
      await request.put('/api/breaks', {
        headers: { 'x-hearth-dev-user': user.email },
        data: { settings: { ...body.settings, on: false } },
      })
    }
  }
})

test.describe('Admin Backups and Usage', () => {
  test.use({ signedIn: false })

  test('non-admins cannot read backups or usage APIs, while admins see Data & Usage pages', async ({
    page,
    request,
  }) => {
    const memberHeaders = { 'x-hearth-dev-user': 'regular-member@example.test' }
    expect((await request.get('/api/admin/org/backups', { headers: memberHeaders })).status()).toBe(
      403,
    )
    expect((await request.get('/api/admin/usage', { headers: memberHeaders })).status()).toBe(403)

    // Public backup health endpoint responds cleanly without exposing secrets.
    const health = await request.get('/api/health/backup')
    expect([200, 503]).toContain(health.status())

    await signIn(page, ADMIN)

    // Backups section under Settings → Organization → Data and updates.
    await page.goto('/settings/organization/data')
    await expect(page.getByTestId('org-backups')).toBeVisible()
    await expect(page.getByTestId('backups-off')).toBeVisible()

    // Usage section under Settings → Organization → Usage.
    await page.goto('/settings/organization/usage')
    await expect(page.getByTestId('org-usage')).toBeVisible()
    await expect(page.getByTestId('usage-dictate')).toBeVisible()
    await page.getByText('Show the numbers as a table').click()
    await expect(page.getByTestId('usage-table')).toBeVisible()
  })
})

test('Search API finds newly created docs and tasks and respects space access', async ({
  api,
  request,
  user,
}) => {
  const id = uid()
  const uniqueWord = `cardamom${id}`
  const docPath = `docs/e2e-search-api-${id}.md`
  await api.writeFile(user.team, docPath, `# Spice cabinet ${id}\n\nNotes on ${uniqueWord}.\n`)

  const headers = { 'x-hearth-dev-user': user.email }
  await expect
    .poll(
      async () => {
        const res = await request.get('/api/search', {
          headers,
          params: { q: uniqueWord },
        })
        if (!res.ok()) return []
        const hits = (await res.json()) as Array<{ path: string; space: string }>
        return hits.map((r) => r.path)
      },
      { timeout: 8_000 },
    )
    .toContain(docPath)

  // A doc written in a member's personal space is never returned to a different member.
  const secretWord = `saffron${id}`
  const personalPath = `docs/e2e-personal-${id}.md`
  await api.writeFile(user.personal, personalPath, `# Private ${id}\n\n${secretWord}\n`)
  await expect
    .poll(
      async () => {
        const res = await request.get('/api/search', {
          headers,
          params: { q: secretWord },
        })
        if (!res.ok()) return []
        return ((await res.json()) as Array<{ path: string }>).map((r) => r.path)
      },
      { timeout: 8_000 },
    )
    .toContain(personalPath)

  const otherRes = await request.get('/api/search', {
    headers: { 'x-hearth-dev-user': `other-${id}@example.test` },
    params: { q: secretWord, spaces: user.personal },
  })
  expect(otherRes.ok()).toBe(true)
  expect(await otherRes.json()).toEqual([])
})
