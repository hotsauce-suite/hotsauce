import { docText, docUrl, expect, isDocUrl, test, typeAtEnd, uid, waitForSave } from './fixtures'
import { startMicOnly, typeNotes } from './meetings-fixtures'

// docs/PLAN-double-bracket-links.md: the journeys, against the built server.

test('pick a link in a doc, follow it, and find it under Linked mentions', async ({
  page,
  api,
  user,
}) => {
  const id = uid()
  const plan = `docs/plan-${id}.md`
  const notes = `docs/notes-${id}.md`
  await api.writeFile(user.team, plan, `# Launch plan ${id}\n\nThe plan.\n`)
  await api.writeFile(user.team, notes, `# Notes ${id}\n\nFirst line.\n`)

  await page.goto(docUrl(user.team, notes))
  await docText(page).getByText('First line.').click()
  await typeAtEnd(page, `See [[launch plan ${id}`)
  const option = page
    .locator('.cm-tooltip-autocomplete li')
    .filter({ hasText: `Launch plan ${id}` })
  await expect(option).toBeVisible()
  const saved = waitForSave(page, `[[docs/plan-${id}|Launch plan ${id}]]`, 10_000)
  await option.click()
  await saved

  // Off the line being edited, the brackets go and a click opens it.
  await docText(page).getByText('First line.').click()
  const link = docText(page).locator('.cm-lp-link', { hasText: `Launch plan ${id}` })
  await link.click()
  await expect(page).toHaveURL(isDocUrl(user.team, plan))

  const mentions = page.getByTestId('mentions')
  await expect(mentions).toContainText('Linked mentions')
  await mentions.getByRole('link', { name: `Notes ${id}` }).click()
  await expect(page).toHaveURL(isDocUrl(user.team, notes))

  // It still opens after the plan moves.
  await api.move(user.team, plan, `docs/archive/plan-${id}.md`)
  await expect
    .poll(async () => (await api.readFile(user.team, notes))?.content)
    .toContain(`[[docs/archive/plan-${id}|Launch plan ${id}]]`)
})

test('a person’s link opens their People page', async ({ page, api, user }) => {
  const id = uid()
  const notes = `docs/notes-${id}.md`
  await api.writeFile(
    user.team,
    notes,
    `# Notes ${id}\n\nTop.\n\nAsk [[people/${user.email}|Me]].\n`,
  )
  await page.goto(docUrl(user.team, notes))
  await docText(page).locator('.cm-lp-link', { hasText: 'Me' }).click()
  await expect(page).toHaveURL(
    (url) => decodeURIComponent(url.pathname) === `/people/${user.email.toLowerCase()}`,
  )
})

test('a name with no page is faded, and a click makes the doc', async ({ page, api, user }) => {
  const id = uid()
  const notes = `docs/notes-${id}.md`
  await api.writeFile(user.team, notes, `# Notes ${id}\n\nTop.\n\nWrite up [[Fresh idea ${id}]].\n`)
  await page.goto(docUrl(user.team, notes))
  const link = docText(page).locator('.cm-lp-link-missing', { hasText: `Fresh idea ${id}` })
  await expect(link).toBeVisible()
  await link.click()
  await expect(page).toHaveURL((url) => url.pathname.includes(`fresh-idea-${id.toLowerCase()}`))
  await expect(docText(page)).toContainText(`Fresh idea ${id}`)
  await expect(page.getByTestId('mentions')).toContainText(`Notes ${id}`)
})

test('a link to a heading opens the page there, in the editor and reading', async ({
  page,
  api,
  user,
}) => {
  const id = uid()
  const plan = `docs/plan-${id}.md`
  const notes = `docs/notes-${id}.md`
  const filler = Array.from({ length: 80 }, (_, i) => `Line ${i} of the plan.\n`).join('\n')
  await api.writeFile(
    user.team,
    plan,
    `# Long plan ${id}\n\n${filler}\n## Next steps\n\nCall the port.\n\n## Later\n\n${filler}`,
  )
  await api.writeFile(user.team, notes, `# Notes ${id}\n\nTop.\n`)
  await page.goto(docUrl(user.team, notes))
  await docText(page).getByText('Top.').click()
  await typeAtEnd(page, `See [[Long plan ${id}#next`)
  const option = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'Next steps' })
  const saved = waitForSave(page, `[[Long plan ${id}#Next steps]]`, 10_000)
  await option.click()
  await saved
  await docText(page).getByText('Top.').click()

  // Resting on it shows that section.
  const link = docText(page).locator('.cm-lp-link', { hasText: 'Next steps' }).last()
  await link.hover()
  await expect(page.getByTestId('link-preview')).toContainText('Call the port.')
  await expect(page.getByTestId('link-preview')).not.toContainText('Line 3 of')

  await link.click()
  await expect(page).toHaveURL(isDocUrl(user.team, plan))
  await expect(page.getByTestId('link-preview')).toBeHidden()
  await expect(docText(page).getByText('Call the port.')).toBeInViewport()

  await page.goto(docUrl(user.team, notes))
  await page.getByTestId('reading-toggle').click()
  await page.getByTestId('reading-view').getByRole('link', { name: 'Next steps' }).click()
  await expect(page).toHaveURL(isDocUrl(user.team, plan))
  await expect(page.getByText('Call the port.')).toBeInViewport()
})

test('link from a task and a comment, and find both on the doc', async ({ page, api, user }) => {
  const id = uid()
  const plan = `docs/plan-${id}.md`
  await api.writeFile(user.team, plan, `# Dock plan ${id}\n\nText.\n`)
  await page.goto('/tasks/all')
  await page.getByTestId('quick-add-open').click()
  await page.getByTestId('space-team').click()
  await page.getByTestId('quick-add-input').pressSequentially(`Send [[dock plan ${id}`)
  await expect(page.getByTestId('link-option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  const row = page.getByTestId('task-row').filter({ hasText: `Send Dock plan ${id}` })
  await row.getByText(`Send Dock plan ${id}`).click()

  // The title reads as words with a link in it, and still edits as text.
  const detail = page.getByTestId('task-detail')
  await expect(detail.getByTestId('link-field-text')).toHaveText(`Send Dock plan ${id}`)
  await detail.getByTestId('comment-input').pressSequentially(`Ready: [[dock plan ${id}`)
  await page.getByTestId('link-option').click()
  await detail.getByTestId('comment-send').click()
  await expect(detail.getByTestId('comment-text')).toHaveText(`Ready: Dock plan ${id}`)

  await detail.getByTestId('link-field-text').getByRole('link').click()
  await expect(page).toHaveURL(isDocUrl(user.team, plan))
  const mentions = page.getByTestId('mentions')
  await expect(mentions).toContainText(`Send Dock plan ${id}`)
  await mentions.getByRole('link', { name: 'Comment' }).click()
  await expect(page.getByTestId('comment-text')).toHaveText(`Ready: Dock plan ${id}`)
})

test('a personal link asks before it goes to the team, and undo and clicks keep links whole', async ({
  page,
  api,
  user,
}) => {
  // Short, so all of the title shows in the task's panel.
  const id = uid().slice(-5)
  await api.writeFile(user.personal, `docs/diary-${id}.md`, `# Diary ${id}\n\nText.\n`)
  await page.goto('/tasks/all')
  await page.getByTestId('quick-add-open').click()
  await page.getByTestId('space-personal').click()
  const line = page.getByTestId('quick-add-input')
  await line.pressSequentially(`Read [[diary ${id}`)
  await expect(page.getByTestId('link-option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  const linked = `Read [[${user.personal}/docs/diary-${id}|Diary ${id}]]`
  await expect(line).toHaveValue(linked)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(line).not.toHaveValue(linked)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(line).toHaveValue(linked)
  await line.pressSequentially(' now')
  await page.getByTestId('space-team').click()
  await page.getByTestId('quick-add-submit').click()
  await page.getByTestId('link-personal').getByRole('button', { name: 'Cancel' }).click()
  await expect(line).toHaveValue(`${linked} now`)
  await page.getByTestId('quick-add-submit').click()
  await page.getByTestId('link-personal').getByRole('button', { name: 'Link it' }).click()

  // A click on the drawn words puts the cursor at those words.
  await page.getByTestId('task-row').getByText(`Read Diary ${id} now`).click()
  const detail = page.getByTestId('task-detail')
  await expect(detail.getByTestId('link-field-text').getByRole('link')).toBeVisible()
  const spot = await detail.getByTestId('link-field-text').evaluate((el) => {
    const range = document.createRange()
    const words = el.lastChild as Text
    const at = words.data.indexOf('now')
    range.setStart(words, at)
    range.setEnd(words, at + 1)
    const { left, top, height } = range.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return { x: left - box.left + 1, y: top - box.top + height / 2 }
  })
  // Not the mouse: the panel is still sliding in.
  await detail.getByTestId('detail-title').click({ position: spot })
  await page.keyboard.type('very ')
  await expect(detail.getByTestId('detail-title')).toHaveValue(`${linked} very now`)
})

test('an unlinked mention becomes a link', async ({ page, api, user }) => {
  const id = uid()
  const plan = `docs/plan-${id}.md`
  const notes = `docs/notes-${id}.md`
  await api.writeFile(user.team, plan, `# Harbor plan ${id}\n`)
  await api.writeFile(user.team, notes, `# Notes ${id}\n\nBring the Harbor plan ${id} along.\n`)
  await page.goto(docUrl(user.team, plan))
  const mentions = page.getByTestId('mentions')
  await mentions.getByText('Unlinked mentions').click()
  await mentions.getByRole('button', { name: 'Link' }).click()
  await expect(mentions).toContainText('Linked mentions')
  expect((await api.readFile(user.team, notes))?.content).toContain(
    `Bring the [[docs/plan-${id}|Harbor plan ${id}]] along.`,
  )
})

test('link to a doc from the notes of a live call, and recording goes on', async ({
  page,
  api,
  user,
}) => {
  const id = uid()
  await api.writeFile(user.team, `docs/plan-${id}.md`, `# Pricing plan ${id}\n`)
  await page.goto('/meetings/start')
  await startMicOnly(page)
  await typeNotes(page, `Discuss [[pricing plan ${id}`)
  const option = page
    .locator('.cm-tooltip-autocomplete li')
    .filter({ hasText: `Pricing plan ${id}` })
  await expect(option).toBeVisible()
  await option.click()
  await page.keyboard.press('Enter')
  const link = page.getByTestId('live-notepad').locator('.cm-lp-link', { hasText: 'Pricing plan' })
  await expect(link).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(isDocUrl(user.team, `docs/plan-${id}.md`))
  // The call goes on while reading it.
  await expect(page.getByTestId('rail-live-meeting')).toHaveAttribute('data-state', 'recording')
})

test('a page shown inside another, in the editor and reading', async ({ page, api, user }) => {
  const id = uid()
  const plan = `docs/plan-${id}.md`
  const notes = `docs/notes-${id}.md`
  await api.writeFile(
    user.team,
    plan,
    `# Shown plan ${id}\n\nThe opening.\n\n## Costs\n\nForty jars.\n\n## Later\n\nNot this.\n`,
  )
  await api.writeFile(user.team, notes, `# Notes ${id}\n\nTop.\n`)
  await page.goto(docUrl(user.team, notes))
  await docText(page).getByText('Top.').click()
  await typeAtEnd(page, `\n![[Shown plan ${id}#cos`)
  const saved = waitForSave(page, `![[Shown plan ${id}#Costs]]`, 10_000)
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'Costs' }).click()
  await saved
  await docText(page).getByText('Top.').click()

  const embed = docText(page).getByTestId('embed')
  await expect(embed).toContainText('Forty jars.')
  await expect(embed).not.toContainText('Not this.')
  await page.getByTestId('reading-toggle').click()
  const reading = page.getByTestId('reading-view').getByTestId('embed')
  await expect(reading).toContainText('Forty jars.')
  await reading.getByRole('link', { name: `Shown plan ${id}` }).click()
  await expect(page).toHaveURL(isDocUrl(user.team, plan))
  await expect(page.getByTestId('mentions')).toContainText(`Notes ${id}`)
})

test('the graph around a page opens the pages it links to', async ({ page, api, user }) => {
  const id = uid()
  const plan = `docs/plan-${id}.md`
  const notes = `docs/notes-${id}.md`
  await api.writeFile(user.team, plan, `# Plan ${id}\n\nThe plan.\n`)
  await api.writeFile(user.team, notes, `# Notes ${id}\n\nSee [[Plan ${id}]].\n`)
  await page.goto(docUrl(user.team, plan))
  await page.getByTestId('mentions-graph').click()
  await expect(page.getByTestId('graph-around')).toContainText(`Around Plan ${id}`)
  await expect(page.getByRole('img', { name: /^Graph of 2 pages and 1 link\b/ })).toBeVisible()

  // The other page is somewhere on the picture: look for it, then click it.
  const box = await page.getByTestId('graph').boundingBox()
  if (!box) throw new Error('no graph')
  const over = page.getByTestId('graph-over')
  const find = async () => {
    for (let y = box.height * 0.2; y < box.height * 0.8; y += 12) {
      for (let x = box.width * 0.3; x < box.width * 0.7; x += 12) {
        await page.mouse.move(box.x + x, box.y + y)
        if ((await over.count()) && (await over.innerText()).includes(`Notes ${id}`)) return true
      }
    }
    return false
  }
  expect(await find()).toBe(true)
  await page.mouse.down()
  await page.mouse.up()
  await expect(page).toHaveURL(isDocUrl(user.team, notes))

  // The whole graph, by name.
  await page.goto('/docs/graph')
  await page.getByTestId('graph-words').fill(`plan ${id}`)
  await page
    .getByTestId('graph-found')
    .getByRole('link', { name: `Plan ${id}` })
    .click()
  await expect(page).toHaveURL(isDocUrl(user.team, plan))
})
