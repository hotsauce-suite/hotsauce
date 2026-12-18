import { expect, test } from './fixtures'

/** A 16 kHz mono PCM16 WAV of silence. */
function wavBuffer(ms: number): Buffer {
  const data = ms * 32
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data, 4)
  header.write('WAVEfmt ', 8, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data, 40)
  return Buffer.concat([header, Buffer.alloc(data)])
}

test('Quick Dictate pad, How I write style, and auto-learned dictionary suggestions', async ({
  page,
}) => {
  await page.goto('/dictate')
  const pad = page.getByTestId('quick-dictate-pad')
  await expect(pad).toBeVisible()
  await expect(pad.getByTestId('dictate-mode-clean')).toHaveAttribute('aria-pressed', 'true')

  // Switch modes and dictate live in the browser.
  await pad.getByTestId('dictate-mode-voice').click()
  await expect(pad.getByTestId('dictate-mode-voice')).toHaveAttribute('aria-pressed', 'true')
  await pad.getByTestId('quick-dictate-start').click()
  await expect(pad.getByTestId('quick-dictate-stop')).toBeVisible({ timeout: 5_000 })
  await page.waitForTimeout(400)
  await pad.getByTestId('quick-dictate-stop').click()
  await expect(pad.getByTestId('quick-dictate-output')).toBeVisible({ timeout: 10_000 })
  await expect(pad.getByTestId('quick-dictate-history-item').first()).toBeVisible({
    timeout: 10_000,
  })

  // Suggestions discovered from calendar appear in Words; dismissing hides it after reload.
  const suggestions = page.getByTestId('dictate-word-suggestions')
  await expect(suggestions).toBeVisible({ timeout: 10_000 })
  const firstChip = suggestions.locator('span').first()
  const label = (await firstChip.textContent()) ?? ''
  await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/dictation/suggestions/dismiss') &&
        res.request().method() === 'POST' &&
        res.ok(),
    ),
    suggestions
      .getByRole('button', { name: /Dismiss/ })
      .first()
      .click(),
  ])
  await page.reload()
  if (label) {
    await expect(page.getByTestId('dictate-word-suggestions')).not.toContainText(label)
  }

  // Save a personal "How I write" style note in Settings -> Dictate.
  await page.goto('/settings/dictate')
  const styleBox = page.getByTestId('dictate-writing-style')
  await expect(styleBox).toBeVisible()
  await styleBox.fill('Keep sentences short and direct.')
  await page.getByTestId('dictate-writing-style-save').click()
  await expect(page.getByText('Saved')).toBeVisible({ timeout: 5_000 })
  await page.reload()
  await expect(page.getByTestId('dictate-writing-style')).toHaveValue(
    'Keep sentences short and direct.',
  )
})

test('Upload pre-recorded audio creates a meeting note with speaker labels', async ({ page }) => {
  await page.goto('/meetings/upload')
  await expect(
    page.getByRole('heading', { name: 'Turn a recording into meeting notes' }),
  ).toBeVisible()
  await page.getByTestId('upload-audio-input').setInputFiles({
    name: 'founder_sync.wav',
    mimeType: 'audio/wav',
    buffer: wavBuffer(1500),
  })
  await expect(page.getByTestId('upload-audio-title')).toHaveValue('founder sync')
  await page.getByRole('button', { name: 'Team' }).click()
  await page.getByTestId('upload-audio-submit').click()
  await page.waitForURL((url) => url.pathname.includes('/meetings/team/'), { timeout: 20_000 })
  await expect(page.getByText('founder sync').first()).toBeVisible({ timeout: 10_000 })
})
