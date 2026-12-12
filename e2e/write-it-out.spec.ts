import { docUrl, expect, test, uid } from './fixtures'

// Write it out in my voice (docs/PLAN-write-it-out.md R7): a member jots points in a doc's comment
// box, gets a full reply in the box from the (fake) AI, can Undo back to the points, and nothing
// is posted until they press Comment.

test('jotted points become a reply in the comment box, with Undo, and nothing is sent', async ({
  page,
  api,
  user,
}) => {
  const id = uid()
  const file = `e2e/write-out-${id}.md`
  await api.writeFile(user.team, file, `# Write out ${id}\n\nWhen can we meet?\n`)
  await page.goto(docUrl(user.team, file))
  await expect(page.getByTestId('editor-content')).toContainText('When can we meet?')

  const box = page.getByTestId('comment-input')
  await box.fill('thurs works\nbring the deck')
  await page.getByTestId('write-out').click()
  await expect(box).toHaveValue('Written out: Thurs works. Bring the deck.')
  await expect(page.getByTestId('comment')).toHaveCount(0)

  await page.getByTestId('write-out-undo').click()
  await expect(box).toHaveValue('thurs works\nbring the deck')

  await page.getByTestId('write-out').click()
  await expect(box).toHaveValue('Written out: Thurs works. Bring the deck.')
  await page.getByTestId('comment-send').click()
  await expect(page.getByTestId('comment')).toHaveCount(1)
  await expect(page.getByTestId('comment').first()).toContainText('Bring the deck.')
})
