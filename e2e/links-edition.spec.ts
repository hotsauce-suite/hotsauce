import { expect, test, uid } from './fixtures'

// The Daily Edition (docs/PLAN-daily-edition.md R10): a member saves two pages, opens the
// Edition tab, makes it again to take them in, reads one, then archives the rest and undoes it.

test('the Daily Edition gathers unread saves and archives the rest', async ({ page }) => {
  const id = uid()
  await page.goto('/links')
  for (const name of ['tide-tables', 'moss-gardens']) {
    await page.getByTestId('links-paste').fill(`https://journal.test/${id}/${name}`)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(
      page.getByTestId('link-row').filter({ hasText: name.split('-')[0] as string }),
    ).toContainText('in a sentence')
  }

  await page.getByTestId('links-view-edition').click()
  await expect(page).toHaveURL(/view=edition/)
  await expect(page.getByTestId('edition-date')).toBeVisible()
  await page.getByTestId('edition-refresh').click()
  const tide = page.getByTestId('edition-item').filter({ hasText: 'Tide tables' })
  const moss = page.getByTestId('edition-item').filter({ hasText: 'Moss gardens' })
  await expect(tide).toContainText('Tide tables, in a sentence.')
  await expect(moss).toBeVisible()

  // Opening one keeps it out of Archive the rest.
  await tide.getByTestId('edition-read').click()
  await expect(page.getByTestId('link-reader-title')).toHaveText('Tide tables')
  await page.getByTestId('page-back').click()
  await page.getByTestId('links-view-edition').click()

  await page.getByTestId('edition-archive-rest').click()
  await expect(page.getByTestId('for-you-toast')).toContainText('Archived')
  await expect(moss).toContainText('Done')
  // Opened (and, being short, read to the end): left alone, not marked done.
  await expect(tide).not.toContainText('Done')
  await page.getByTestId('for-you-undo').click()
  await expect(moss).not.toHaveAttribute('data-finished', 'true')

  await page.getByTestId('edition-hour').selectOption('6')
  await page.reload()
  await expect(page.getByTestId('edition-hour')).toHaveValue('6')
})
