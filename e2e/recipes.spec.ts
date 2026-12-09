import { expect, test, uid } from './fixtures'

// Recipes (docs/PLAN-recipes.md R15) against the real server: a starter runs in Ask from the
// chips, and a recipe saved for the whole team shows on a meeting note's ask bar.

test('a recipe chip runs in Ask; a saved team recipe shows on Meetings home and runs from /', async ({
  page,
}) => {
  const name = `Wins ${uid()}`
  await page.goto('/meetings')
  const bar = page.getByTestId('recipe-ask-bar')
  await bar.getByRole('button', { name: 'My open to-dos' }).click()
  const panel = page.getByTestId('assistant-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByText(/^List my open tasks/)).toBeVisible()
  await expect(panel.getByTestId('assistant-answer').last()).not.toBeEmpty()

  // Save the question as a team recipe.
  await panel.getByTestId('save-as-recipe').first().click()
  await panel.getByTestId('recipe-name').fill(name)
  await panel.getByRole('radio', { name: 'Whole team' }).check()
  await panel.getByTestId('recipe-save').click()
  await expect(panel.getByTestId('recipes-view')).toContainText(name)

  // It's a chip on Meetings home, and "/" finds it in Ask's box.
  await page.keyboard.press('ControlOrMeta+j')
  await expect(panel).toBeHidden()
  await page.reload()
  await expect(bar.getByRole('button', { name })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+j')
  await panel.getByRole('button', { name: 'New conversation' }).click()
  await panel.getByTestId('assistant-input').fill(`/${name.split(' ')[1]}`)
  await expect(panel.getByTestId('recipe-slash-item')).toHaveText(`/${name}`)
  await panel.getByTestId('assistant-input').press('Enter')
  await expect(panel.getByTestId('assistant-messages')).toContainText('List my open tasks')
})
