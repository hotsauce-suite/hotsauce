import { docText, docUrl, expandTreeTo, isDocUrl, treeItem, uid } from './fixtures'
import { expect, test } from './meetings-fixtures'

// docs/PLAN-ui-guide.md G15: the most-asked tasks, done the way docs/ui-guide/ tells a member to,
// step by step, by the names the guide gives. If a step here changes, the guide changes with it.

test('Docs: rename, restore an older version, then delete, as the guide says', async ({
  page,
  member,
}) => {
  const id = uid()
  const file = `docs/guide-${id}.md`
  await member.api.writeFile(member.personal, file, `# Guide ${id}\n\nFirst words.\n`)
  await member.api.writeFile(member.personal, file, `# Guide ${id}\n\nSecond words.\n`)
  await page.goto(docUrl(member.personal, file))
  await expect(docText(page)).toContainText('Second words.')

  // docs.md "Get back an older version": Open the doc → History → pick a version → Restore.
  await page.getByRole('button', { name: 'History' }).click()
  await page.getByTestId('history-item').nth(1).click()
  await page.getByRole('button', { name: 'Restore' }).click()
  await expect
    .poll(async () => (await member.api.readFile(member.personal, file))?.content)
    .toContain('First words.')

  // docs.md "Rename a doc": right-click the doc in the sidebar → Rename → type → Enter.
  await expandTreeTo(page, file)
  await treeItem(page, file).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const renamed = `docs/guide-renamed-${id}.md`
  await page.getByRole('textbox', { name: /^Rename / }).fill(`guide-renamed-${id}`)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(isDocUrl(member.personal, renamed))

  // docs.md "Delete a doc": right-click → Delete → Move to trash.
  await treeItem(page, renamed).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click()
  await expect.poll(async () => member.api.readFile(member.personal, renamed)).toBeNull()
})

test('Notes: delete a note, then find it in Trash and restore it', async ({ page, member }) => {
  const id = uid()
  const res = await member.request.post('/api/notes', {
    data: { title: `Groceries ${id}`, body: 'x' },
  })
  expect(res.status()).toBe(201)
  await page.goto('/notes')
  const card = page.getByTestId('note-card').filter({ hasText: `Groceries ${id}` })

  // notes.md "Delete a note": Open the note → More → Delete note.
  await card.getByTestId('note-card-open').click()
  await page.getByTestId('note-editor').getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Delete note' }).click()
  await expect(card).toHaveCount(0)

  // overview.md "Where did my deleted note go?" / notes.md: Trash → hover the note → Restore.
  await page.getByRole('link', { name: 'Trash' }).click()
  await expect(page).toHaveURL(/\/notes\/trash$/)
  await card.hover()
  await card.getByRole('button', { name: 'Restore' }).click()
  await expect(card).toHaveCount(0)
  await page.getByRole('link', { name: 'Notes', exact: true }).click()
  await expect(card).toBeVisible()
})

test('Tasks: delete a task from More', async ({ page, member }) => {
  const id = uid()
  const res = await member.request.post('/api/tasks/quick', {
    data: { text: `Call the plumber ${id}`, tz: 'UTC' },
  })
  expect(res.status()).toBe(201)
  await page.goto('/tasks')
  const row = page.getByTestId('task-row').filter({ hasText: `Call the plumber ${id}` })

  // tasks.md "Delete a task": Open the task → More → Delete task → Delete.
  await row.getByTestId('task-open').click()
  await page.getByTestId('task-detail').getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Delete task' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(row).toHaveCount(0)
})
