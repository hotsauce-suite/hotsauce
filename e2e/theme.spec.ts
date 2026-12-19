import { expect, test } from './fixtures'

test('a member picks light or dark in Settings, and it sticks across reloads', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/settings/appearance')
  const html = page.locator('html')
  await expect(page.getByTestId('theme-system')).toBeChecked()
  await expect(html).not.toHaveAttribute('data-theme')

  await page.getByTestId('theme-picker').getByText('Dark', { exact: true }).click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const dark = await paper()

  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByTestId('theme-dark')).toBeChecked()

  await page.getByTestId('theme-picker').getByText('Light', { exact: true }).click()
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await paper()).not.toBe(dark)

  // System follows the device's light/dark setting again.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.getByTestId('theme-picker').getByText('System', { exact: true }).click()
  await expect(html).not.toHaveAttribute('data-theme')
  expect(await paper()).toBe(dark)
})

test('Settings in the account menu shows a gear', async ({ page }) => {
  await page.goto('/docs')
  await page.getByTestId('account-menu').click()
  const path = await page.getByTestId('menu-settings').locator('path').getAttribute('d')
  expect(path).toMatch(/^M6\.74 3\.32/)
})
