import { expect, test } from './meetings-fixtures'

test('import Google Contacts into People with label filter, Phone, About note, and fill-missing-only merge', async ({
  page,
  member,
}) => {
  void member

  // 1. Open People and launch the Google Contacts picker.
  await page.goto('/people')
  await page.getByTestId('people-google-contacts').click()
  await expect(page.getByTestId('google-contacts-picker')).toBeVisible()
  await expect(page.getByTestId('google-contacts-dialog')).toContainText('1 without email skipped')

  // 2. Filter by Investors label and import Elena Rostova.
  await page.getByTestId('google-contacts-label').selectOption('Investors')
  await expect(page.getByTestId('google-contacts-list')).toContainText('Elena Rostova')
  await expect(page.getByTestId('google-contacts-list')).not.toContainText('Marcus Vance')
  await page.getByRole('button', { name: /Elena Rostova/ }).click()
  await page.getByTestId('google-contacts-import-submit').click()
  await expect(page.getByTestId('google-contacts-dialog')).toBeHidden({ timeout: 15_000 })

  // 3. Verify Elena appears in People and her full profile (including Phone and About) was saved.
  await expect(page.getByTestId('people-list')).toContainText('Elena Rostova')
  await page.getByRole('link', { name: /Elena Rostova/ }).click()
  await expect(page).toHaveURL(/\/people\/elena%40northstar\.vc/)
  await expect(page.locator('main')).toContainText(
    'Partner · Northstar Ventures · San Francisco, CA',
  )
  await expect(page.locator('main')).toContainText('+1 415-555-0192')
  await expect(page.locator('main')).toContainText('Investors')
  await expect(page.locator('main')).toContainText('Met at SaaStr. Interested in Series A.')

  // 4. Add Marcus Vance manually with custom role "CTO" and blank phone, then import him from Google Contacts
  //    to verify saved fields are never overwritten while missing fields (phone, tag) are filled.
  await page.goto('/people')
  await page.getByRole('button', { name: 'Add contact' }).click()
  await page.getByLabel('Email').fill('marcus@acme.co')
  await page.getByLabel('Full name').fill('Marcus Vance')
  await page.getByLabel('Job title').fill('CTO')
  await page.getByRole('button', { name: 'Add to team' }).click()
  await expect(page).toHaveURL(/\/people\/marcus%40acme\.co/)

  await page.goto('/people')
  await page.getByTestId('people-google-contacts').click()
  await expect(page.getByTestId('google-contacts-list')).toContainText('Already in People')
  await page.getByRole('button', { name: /Marcus Vance/ }).click()
  await page.getByTestId('google-contacts-import-submit').click()
  await expect(page.getByTestId('google-contacts-dialog')).toBeHidden({ timeout: 15_000 })

  await page.goto('/people/marcus%40acme.co')
  await expect(page.locator('main')).toContainText('CTO')
  await expect(page.locator('main')).not.toContainText('VP Engineering')
  await expect(page.locator('main')).toContainText('Acme Corp')
  await expect(page.locator('main')).toContainText('+1 212-555-0148')
  await expect(page.locator('main')).toContainText('Customers')
})
