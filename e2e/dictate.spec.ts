import { expect, openApp, test } from './fixtures'

/** A 16 kHz mono PCM16 WAV of silence. */
function wav(ms: number): Buffer {
  const data = ms * 32
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data, 4)
  header.write('WAVEfmt ', 8, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data, 40)
  return Buffer.concat([header, Buffer.alloc(data)])
}

test('Dictate: connect this Mac, dictate with its token, words, disconnect', async ({
  page: connectTab,
  playwright,
  baseURL,
}) => {
  await connectTab.goto('/docs')
  await openApp(connectTab, 'dictate')
  await expect(connectTab).toHaveURL(/\/dictate$/)
  await expect(
    connectTab.getByRole('heading', { name: 'Talk anywhere you can type.' }),
  ).toBeVisible()
  await expect(connectTab.getByTestId('dictate-words-team')).toContainText('Hotsauce')

  await connectTab.getByTestId('dictate-connect').click()
  const code = (await connectTab.getByTestId('dictate-connect-code').textContent()) ?? ''
  const link = new URL(code)
  expect(link.protocol).toBe('hearth-dictate:')
  expect(link.searchParams.get('server')).toBe(new URL(baseURL ?? '').origin)
  const token = link.searchParams.get('token') ?? ''
  expect(token).toMatch(/^hdt_/)
  await expect(connectTab.getByTestId('dictate-devices')).toContainText('Mac connected')

  // Connecting hands the link to the Mac app, and newer Chrome holds that tab behind its own
  // prompt to open the app, which a test can't answer (a reload doesn't clear it). Carry on in a
  // new tab, signed in the same way: what a person has once they answer the prompt.
  const page = await connectTab.context().newPage()
  await connectTab.close()
  await page.goto('/dictate')
  const mine = page.getByTestId('dictate-words-mine')
  const word = `Zorblax${Date.now()}`
  await page.getByRole('textbox', { name: 'Add to my words' }).fill(word)
  await mine.getByRole('button', { name: 'Add' }).click()
  await expect(mine).toContainText(word)
  await page.reload()
  await expect(mine).toContainText(word)

  // The Mac app's side: only the token, no session.
  const mac = await playwright.request.newContext({
    ...(baseURL ? { baseURL } : {}),
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  })
  const dictated = await mac.post('/api/dictation/transcribe?mode=clean&app_name=Slack', {
    headers: { 'content-type': 'audio/wav' },
    data: wav(1200),
  })
  expect(dictated.status()).toBe(200)
  expect(await dictated.json()).toMatchObject({ cleaned: true, durationMs: 1200 })
  const words = await (await mac.get('/api/dictation/words')).json()
  expect(words.mine[0]).toBe(word)
  expect((await mac.get('/api/me')).status()).toBe(401)

  await page.reload()
  await expect(page.getByTestId('dictate-devices')).toContainText('Last used')
  await page.getByRole('button', { name: /Disconnect Mac connected/ }).click()
  await expect(page.getByTestId('dictate-no-devices')).toBeVisible()
  const after = await mac.post('/api/dictation/transcribe', {
    headers: { 'content-type': 'audio/wav' },
    data: wav(500),
  })
  expect(after.status()).toBe(401)
  await mac.dispose()
})

test('Dictate on a computer: the Mac page links to recording a voice note here', async ({
  page,
}) => {
  await page.goto('/dictate')
  await expect(page.getByRole('heading', { name: 'Talk anywhere you can type.' })).toBeVisible()
  await page.getByTestId('dictate-voice-link').click()
  await expect(page).toHaveURL(/\/dictate\/voice$/)
  await page.getByTestId('voice-record').click()
  await expect(page.getByTestId('voice-recording')).toHaveAttribute('data-state', 'recording', {
    timeout: 5_000,
  })
  await page.getByTestId('voice-stop').click()
  await page.waitForURL((url) => url.pathname.includes('-voice-note.md'), { timeout: 10_000 })
  await expect(page.getByTestId('voice-note-actions')).toBeVisible({ timeout: 10_000 })
  // The home-screen start URL goes to Today on a computer.
  await page.goto('/?launch=home')
  await expect(page).toHaveURL(/\/today$/)
})

test('the Mac app: Today links to its download in Settings', async ({ page }) => {
  // A server built without the Mac app (only the Docker image copies it in).
  await page.route('**/downloads/Hotsauce.dmg', (route) => route.fulfill({ status: 404 }))
  await page.goto('/today')
  const card = page.getByTestId('today-mac-app')
  // Nothing to download, so Today doesn't offer it.
  await expect(page.getByTestId('today-tasks')).toBeVisible()
  await expect(card).toHaveCount(0)

  // Settings points to the source instead of a download that isn't there.
  await page.goto('/dictate')
  await page.getByTestId('dictate-get-app-link').click()
  await expect(page).toHaveURL(/\/settings\/apps#mac-app$/)
  await expect(page.getByRole('heading', { name: 'Mac app' })).toBeInViewport()
  // The Mac app's card is on Settings' Apps page, with the web app and the extension.
  await expect(page.getByTestId('settings-install').getByTestId('mac-app')).toBeVisible()
  await expect(page.getByTestId('settings-install').getByTestId('settings-extension')).toBeVisible()
  await expect(page.getByTestId('mac-app-build-from-source')).toBeVisible()
  await expect(page.getByTestId('mac-app-download')).toHaveCount(0)
})

test('the Mac app: with a build, Today offers it until closed', async ({ page, user }) => {
  // For a member who has hidden Getting started, which offers the Mac app itself while it shows
  // (docs/PLAN-getting-started.md T5).
  const hidden = await page.request.put('/api/today/layout', {
    headers: { 'x-hearth-dev-user': user.email },
    data: {
      layout: {
        schema: 1,
        columns: [
          [
            { id: 'meetings', kind: 'meetings' },
            { id: 'tasks', kind: 'tasks' },
          ],
          [{ id: 'docs', kind: 'docs' }],
        ],
      },
    },
  })
  expect(hidden.status(), await hidden.text()).toBe(200)
  // Stands in for the Docker image's copy of the app.
  await page.route('**/downloads/Hotsauce.dmg', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-apple-diskimage', body: '' }),
  )
  await page.goto('/today')
  const card = page.getByTestId('today-mac-app')
  await expect(card).toBeVisible()
  await card.getByTestId('today-mac-app-link').click()
  await expect(page).toHaveURL(/\/settings\/apps#mac-app$/)
  await expect(page.getByTestId('mac-app-download')).toHaveAttribute(
    'href',
    '/downloads/Hotsauce.dmg',
  )
  await expect(page.getByTestId('mac-app-install-steps')).toBeVisible()
  await expect(page.getByTestId('mac-app-install-steps')).toContainText('Open Anyway')

  await page.goto('/today')
  await page.getByTestId('today-mac-app-dismiss').click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('today-tasks')).toBeVisible()
  await expect(card).toHaveCount(0)
})

test('Dictate: a word keeps its “also heard as” spellings', async ({ page }) => {
  await page.goto('/dictate')
  const mine = page.getByTestId('dictate-words-mine')
  // Enter does nothing until the list has loaded (the Add button is disabled), and the box is
  // already typeable, so a slow load used to swallow the word.
  await expect(mine.getByRole('list').first()).toBeVisible()
  await mine.getByRole('textbox').fill('Rajiv')
  await mine.getByRole('textbox').press('Enter')
  await mine.getByRole('button', { name: 'Rajiv: also heard as' }).click()
  const editor = mine.getByTestId('dictate-heard-as-mine')
  await editor.getByRole('textbox').fill('Rajeev')
  await editor.getByRole('textbox').press('Enter')
  await expect(mine).toContainText('← Rajeev')
  await page.screenshot({ path: 'test-results/dictate-heard-as.png' })

  await page.reload()
  await expect(page.getByTestId('dictate-words-mine')).toContainText('← Rajeev')
})

test('Dictate: attach a voice note to a calendar meeting', async ({ page }) => {
  await page.goto('/dictate/voice')
  await page.getByTestId('voice-record').click()
  await expect(page.getByTestId('voice-recording')).toHaveAttribute('data-state', 'recording', {
    timeout: 5_000,
  })
  await page.getByTestId('voice-stop').click()
  await page.waitForURL((url) => /-voice-note(-\d+)?\.md$/.test(url.pathname), { timeout: 10_000 })
  await expect(page.getByTestId('attach-to-meeting')).toBeVisible({ timeout: 15_000 })

  await page.getByTestId('attach-to-meeting').click()
  const dialog = page.getByTestId('attach-meeting-dialog')
  await expect(dialog).toBeVisible()
  const acme = dialog.getByTestId('attach-meeting-option').filter({ hasText: 'Acme sync' }).first()
  await expect(acme).toBeVisible({ timeout: 10_000 })
  await acme.click()

  await expect(dialog).toBeHidden({ timeout: 10_000 })
  await expect(page.getByTestId('attach-to-meeting')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('enhance-template')).toHaveValue('general', { timeout: 15_000 })
  await expect(page.getByTestId('meeting-attendee').filter({ hasText: 'Dana Lee' })).toBeVisible({
    timeout: 15_000,
  })

  await page.reload()
  await expect(page.getByTestId('enhance-template')).toHaveValue('general')
  await expect(page.getByTestId('attach-to-meeting')).toHaveCount(0)
  await expect(page.getByTestId('meeting-attendee').filter({ hasText: 'Dana Lee' })).toBeVisible()
})

test('Dictate snippets: add, edit, persist, and expand via /api/dictation/clean', async ({
  page,
  user,
}) => {
  await page.goto('/dictate')
  const mine = page.getByTestId('dictate-snippets-mine')
  await expect(mine).toBeVisible()

  const trigger = `my booking link ${Date.now()}`
  const expansion = 'https://hotsauce.work/book/test'
  const editedExpansion = 'https://hotsauce.work/book/updated'
  await mine.getByLabel('Trigger phrase for My snippets').fill(trigger)
  await mine.getByLabel('Replacement text for My snippets').fill(expansion)
  await mine.getByRole('button', { name: 'Add snippet' }).click()
  // A <textarea> carries its value as text, so the section "contains" the typed text before the
  // save lands. Wait for the saved row (and the emptied form), not just the text.
  const row = mine.getByRole('listitem').filter({ hasText: `“${trigger}”` })
  await expect(row).toContainText(expansion)
  await expect(mine.getByLabel('Replacement text for My snippets')).toHaveValue('')

  await mine.getByRole('button', { name: `Edit snippet ${trigger}` }).click()
  await mine.getByLabel('Edit replacement text').fill(editedExpansion)
  await mine.getByRole('button', { name: 'Save' }).click()
  // Saved: the edit form closes and the row shows the new text. Reloading before then would
  // cancel the save in flight.
  await expect(mine.getByLabel('Edit replacement text')).toHaveCount(0)
  await expect(row).toContainText(editedExpansion)

  await page.reload()
  await expect(mine).toContainText(`“${trigger}”`)
  await expect(mine).toContainText(editedExpansion)

  // Clean endpoint expands the snippet inline and drops a stray trailing period on the URL.
  const res = await page.request.post('/api/dictation/clean', {
    headers: { 'x-hearth-dev-user': user.email },
    data: { text: `Grab time at ${trigger}.`, mode: 'literal' },
  })
  expect(res.status()).toBe(200)
  expect(await res.json()).toMatchObject({ text: `Grab time at ${editedExpansion}` })

  // Remove the snippet cleanly.
  await mine.getByRole('button', { name: `Remove snippet ${trigger}` }).click()
  await expect(mine).not.toContainText(`“${trigger}”`)
})
