import { docUrl, expect, test, uid } from './fixtures'

test('offline spellcheck and grammar: fix typo, add word to word list, switch dialect, and toggle off', async ({
  page,
  user,
  api,
}) => {
  const id = uid()
  const path = `docs/proofing-${id}.md`
  // Spellcheck ignores alphanumeric tokens containing digits (like B2B/Q4), so use letters only.
  const letters = id
    .replace(/[^a-z]/g, 'x')
    .slice(0, 5)
    .padEnd(5, 'q')
  const customWord = `Zylophox${letters}`

  await api.writeFile(
    user.personal,
    path,
    `# Proofing Test\n\nThis documnt mentions ${customWord} and colour plus a apple with \`blargle_var\`.\n`,
  )

  await page.goto(docUrl(user.personal, path))
  await expect(page.getByTestId('editor-content')).toBeVisible()

  // Wait for offline WASM proofing underlines to appear.
  const spellingTypo = page.locator('[data-proof-kind="spelling"][data-proof-word="documnt"]')
  await expect(spellingTypo).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('editor-content')).toHaveAttribute('spellcheck', 'false')
  await expect(page.locator('[data-proof-kind="spelling"][data-proof-word="colour"]')).toBeVisible()
  const grammarMark = page.locator('[data-proof-kind="grammar"][data-proof-word="a"]')
  await expect(grammarMark).toBeVisible()
  // Inline code must never be flagged.
  await expect(page.locator('[data-proof-word="blargle_var"]')).toHaveCount(0)

  // Click typo -> apply suggestion "document".
  await spellingTypo.click()
  const popover = page.getByTestId('proof-popover')
  await expect(popover).toBeVisible()
  await popover
    .getByTestId('proof-suggestion')
    .filter({ hasText: /^document$/ })
    .click()
  await expect(popover).toBeHidden()
  await expect(page.getByTestId('editor-content')).toContainText('This document mentions')

  // Click grammar issue -> Ignore removes it.
  await grammarMark.click()
  await expect(popover).toBeVisible()
  await popover.getByTestId('proof-ignore').click()
  await expect(grammarMark).toHaveCount(0)

  // Click custom word -> Add to word list -> underline disappears immediately.
  const customMark = page.locator(`[data-proof-kind="spelling"][data-proof-word="${customWord}"]`)
  await expect(customMark).toBeVisible()
  await customMark.click()
  await expect(popover).toBeVisible()
  await popover.getByTestId('proof-add-word').click()
  await expect(customMark).toHaveCount(0)

  // Open Properties panel -> switch dialect to English (UK) -> "colour" is no longer flagged.
  await page.getByTestId('properties-toggle').click()
  await expect(page.getByTestId('proof-settings')).toBeVisible()
  await page.getByTestId('proof-lang').selectOption('en-GB')
  await expect(page.locator('[data-proof-kind="spelling"][data-proof-word="colour"]')).toHaveCount(
    0,
    { timeout: 10_000 },
  )

  // Turn off spellcheck & grammar -> all underlines clear immediately.
  await page.getByTestId('proof-toggle').uncheck()
  await expect(page.locator('[data-proof-kind]')).toHaveCount(0)
  await expect(page.getByTestId('editor-content')).toHaveAttribute('spellcheck', 'true')
})
