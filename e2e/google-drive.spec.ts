import { expect, test } from './meetings-fixtures'

test('import files from Google Drive in Files, Sign, Send, and Tables', async ({
  page,
  member,
}) => {
  void member

  // 1. Files: browse a folder in Google Drive, import a PDF, and verify it appears in Files.
  await page.goto('/files')
  await page.getByTestId('files-google-drive').click()
  await expect(page.getByTestId('google-drive-browser')).toBeVisible()

  // Navigate into Client Docs folder and select MSA Agreement.pdf.
  await page.getByRole('button', { name: 'Client Docs' }).click()
  await page.getByRole('button', { name: /MSA Agreement\.pdf/ }).click()
  await page.getByTestId('google-drive-import-submit').click()
  await expect(page.getByTestId('google-drive-dialog')).toBeHidden({ timeout: 15_000 })
  await expect(page.getByTestId('files-list')).toContainText('MSA Agreement.pdf')

  // Verify Shared with me, Shared drives, and search inside the Drive browser.
  await page.getByTestId('files-google-drive').click()
  await page.getByRole('tab', { name: 'Shared with me' }).click()
  await expect(page.getByTestId('google-drive-list')).toContainText('Design Review Deck.pdf')

  await page.getByRole('tab', { name: 'Shared drives' }).click()
  await page.getByRole('button', { name: 'Company Shared Drive' }).click()
  await expect(page.getByTestId('google-drive-list')).toContainText('Employee Handbook.pdf')

  await page.getByTestId('google-drive-search').fill('Partnership')
  await expect(page.getByTestId('google-drive-list')).toContainText('Partnership Proposal')
  await page.getByRole('button', { name: /Partnership Proposal/ }).click()
  await page.getByLabel(/Import Google Docs, Sheets/).check()
  await page.getByTestId('google-drive-import-submit').click()
  await expect(page.getByTestId('google-drive-dialog')).toBeHidden({ timeout: 15_000 })
  await expect(page.getByTestId('files-list')).toContainText('Partnership Proposal.pdf')

  // 2. Sign: create a new envelope directly from Google Drive.
  await page.goto('/sign')
  await page.getByTestId('sign-new-envelope').click()
  await page.getByTestId('sign-tab-google-drive').click()
  await expect(page.getByTestId('google-drive-browser')).toBeVisible()
  await page.getByRole('button', { name: /Vendor NDA\.pdf/ }).click()
  await page.getByTestId('google-drive-import-submit').click()
  await expect(page).toHaveURL(/\/sign\/[^/]+\/[0-9A-Z]{26}$/, { timeout: 15_000 })

  // 3. Send: create a tracked deck directly from a Google Slides file in Google Drive.
  await page.goto('/send')
  await page.getByTestId('send-new-deck').click()
  await page.getByTestId('send-tab-google-drive').click()
  await expect(page.getByTestId('google-drive-browser')).toBeVisible()
  await page.getByRole('button', { name: /Q4 Investor Deck/ }).click()
  await page.getByTestId('google-drive-import-submit').click()
  await expect(page).toHaveURL(/\/send\/[^/]+\/[0-9A-Z]{26}$/, { timeout: 15_000 })
  await expect(page.getByRole('heading', { name: 'Q4 Investor Deck' })).toBeVisible()

  // 4. Tables: import a Google Sheet from Google Drive.
  await page.goto('/tables')
  await page.getByTestId('import-table-drive-button').click()
  // If multiple spaces exist, pick Personal from the dropdown; otherwise dialog opens directly.
  const personalMenuItem = page.getByRole('menuitem', { name: /Personal/i })
  if (await personalMenuItem.isVisible().catch(() => false)) {
    await personalMenuItem.click()
  }
  await expect(page.getByTestId('google-drive-browser')).toBeVisible()
  await page.getByRole('button', { name: /2026 Budget Forecast/ }).click()
  await page.getByTestId('google-drive-import-submit').click()
  await expect(page).toHaveURL(/\/tables\/[^/]+\//, { timeout: 15_000 })
})
