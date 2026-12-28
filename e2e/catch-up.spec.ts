import { docUrl, expect, HotsauceApi, test, uid } from './fixtures'

// Catch me up (docs/PLAN-catch-up.md R7, R8): a member opens a team doc, a teammate changes it,
// and the next open says who changed it, with the gist and the changes; a long conversation starts
// with its summary and marks what is new.

test('a doc says what a teammate changed since your last visit', async ({
  page,
  api,
  user,
  playwright,
  baseURL,
}) => {
  const id = uid()
  const file = `e2e/catch-up-${id}.md`
  await api.writeFile(user.team, file, `# Catch up ${id}\n\nThe budget is flat.\n`)

  await page.goto(docUrl(user.team, file))
  await expect(page.getByTestId('editor-content')).toContainText('The budget is flat')
  await expect(page.getByTestId('catch-up')).toHaveCount(0)
  // The visit is recorded once the doc has loaded (in memory at once; written to
  // `.hearth/visits.json` with the other pending visits about once a minute).
  await expect
    .poll(async () => {
      const res = await page.request.get('/api/catch-up', {
        params: { space: user.team, path: file },
      })
      return ((await res.json()) as { visitedAt: string | null }).visitedAt
    })
    .not.toBeNull()

  const request = await playwright.request.newContext({
    ...(baseURL ? { baseURL } : {}),
    extraHTTPHeaders: { 'x-hearth-dev-user': `e2e-mate-${id}@example.test` },
  })
  const mate = new HotsauceApi(request, `e2e-mate-${id}@example.test`)
  await mate.me()
  await mate.writeFile(
    user.team,
    file,
    `# Catch up ${id}\n\nThe budget grows in Q2.\n\nA new risks section.\n`,
  )
  for (let i = 1; i <= 9; i++) {
    await request.post('/api/comments', {
      data: { space: user.team, path: file, text: `Point ${i} ${id}` },
    })
  }
  await request.dispose()

  await page.goto('/docs')
  await page.goto(docUrl(user.team, file))
  const strip = page.getByTestId('catch-up')
  await expect(strip).toContainText('Changed since your last visit')
  await expect(strip).toContainText('1 edit')
  await expect(page.getByTestId('catch-up-gist')).toContainText('Fake gist')
  await page.getByTestId('catch-up-see').click()
  const changes = page.getByTestId('catch-up-changes')
  await expect(changes).toContainText('A new risks section.')
  await page.keyboard.press('Escape')
  await expect(changes).toHaveCount(0)

  await expect(page.getByTestId('comments-summary')).toContainText('Summary of 9 comments')
  await expect(page.getByTestId('comments-new')).toContainText('New since your last visit')

  await page.getByTestId('catch-up-hide').click()
  await expect(strip).toHaveCount(0)
  // Nothing new on the next open.
  await page.reload()
  await expect(page.getByTestId('editor-content')).toContainText('The budget grows')
  await expect(page.getByTestId('catch-up')).toHaveCount(0)
})
