import { uid } from './fixtures'
import { expect, test } from './meetings-fixtures'

/** Builds a minimal 16 kHz mono 16-bit PCM WAV buffer of the given duration. */
function makeWav16kMono(seconds = 2): Buffer {
  const pcmBytes = seconds * 32_000
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcmBytes, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16_000, 24)
  header.writeUInt32LE(32_000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcmBytes, 40)
  return Buffer.concat([header, Buffer.alloc(pcmBytes, 0x04)])
}

test('uploads an audio recording from Meetings into a diarized, enhanced meeting note', async ({
  page,
  member: _member,
}) => {
  const id = uid()
  const title = `Uploaded Call ${id}`
  const wav = makeWav16kMono(2)

  await page.goto('/meetings')
  await page.getByTestId('upload-recording').click()
  const dialog = page.getByTestId('upload-recording-dialog')
  await expect(dialog).toBeVisible()

  await dialog.getByTestId('upload-recording-input').setInputFiles({
    name: `call_${id}.wav`,
    mimeType: 'audio/wav',
    buffer: wav,
  })
  await dialog.getByTestId('upload-recording-title').fill(title)
  await dialog.getByTestId('upload-recording-submit').click()

  await expect(page.getByTestId('editor-content')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('transcript-panel')).toContainText('Speaker 1')
  await expect(page.getByTestId('transcript-panel')).toContainText('Speaker 2')
  await expect(page).toHaveURL(new RegExp(`/meetings/[^/]+/meetings/.*uploaded-call-${id}\\.md$`))
})

test('transcribes an audio file from Files as a meeting note while leaving the original file untouched', async ({
  page,
  member: _member,
}) => {
  const id = uid()
  const filename = `Interview_${id}.wav`
  const wav = makeWav16kMono(2)

  await page.goto('/files')
  await page.getByTestId('files-input').setInputFiles({
    name: filename,
    mimeType: 'audio/wav',
    buffer: wav,
  })
  await expect(page.getByText(filename)).toBeVisible({ timeout: 15_000 })

  await page.getByRole('button', { name: `More for ${filename}` }).click()
  await page.getByTestId('files-transcribe-meeting').click()

  await expect(page.getByTestId('editor-content')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('transcript-panel')).toContainText('Speaker 1')
  await expect(page).toHaveURL(new RegExp(`/meetings/team/meetings/.*interview-${id}\\.md$`))

  // Return to Files and confirm the original file is still there untouched.
  await page.goto('/files')
  await expect(page.getByText(filename)).toBeVisible()
})
