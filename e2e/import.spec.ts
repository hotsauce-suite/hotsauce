import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, parseDocUrl, test, uid } from './fixtures'

const DOCX = path.join(import.meta.dirname, 'files', 'quarterly-plan.docx')

// Docs import: Markdown as written, Word and HTML converted, each a new doc named from its heading.

test('importing Word, Markdown and HTML files makes a doc of each', async ({ page, api, user }) => {
  const id = uid()
  await page.goto('/docs')
  await expect(page.getByTestId('import-docs')).toBeVisible()

  const md = `# Field notes ${id}\n\nKept *exactly* as written.\n`
  const html = `<h1>Web page ${id}</h1><p><span style="font-weight:700">Strong</span> words.</p>`
  await page.getByTestId('import-input').setInputFiles([
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from(md) },
    { name: 'page.html', mimeType: 'text/html', buffer: Buffer.from(html) },
    {
      name: 'quarterly-plan.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: readFileSync(DOCX),
    },
  ])

  // The last file imported opens.
  // The Word doc is named from its heading (another run may already hold quarterly-plan.md).
  await expect(page).toHaveURL(/\/docs\/quarterly-plan(-\d+)?\.md$/, { timeout: 15_000 })
  const wordPath = parseDocUrl(page.url()).path
  const editor = page.getByTestId('editor-content')
  await expect(editor).toContainText('Quarterly plan')
  await expect(editor.locator('.cm-lp-table-widget')).toContainText('Sam')
  // The Word file's picture was uploaded and shows.
  await expect(editor.locator('.cm-lp-image img')).toHaveJSProperty('complete', true)

  expect((await api.readFile(user.team, `docs/field-notes-${id}.md`))?.content).toContain(
    'Kept *exactly* as written.',
  )
  expect((await api.readFile(user.team, `docs/web-page-${id}.md`))?.content).toContain(
    '**Strong** words.',
  )
  const word = (await api.readFile(user.team, wordPath))?.content ?? ''
  expect(word).toMatch(/!\[[^\]]*\]\(\.\.\/[^)]+\.png\)/)
  expect(word).toContain('- First point')

  // A second import of the same file never overwrites the first.
  await page.getByTestId('import-input').setInputFiles(DOCX)
  await expect(page).toHaveURL(
    (url) =>
      /\/docs\/quarterly-plan-\d+\.md$/.test(url.pathname) && !url.pathname.endsWith(wordPath),
  )
  expect((await api.readFile(user.team, wordPath))?.content).toBe(word)
})

test('importing many files at once saves them together, never over a doc', async ({
  page,
  api,
  user,
}) => {
  const id = uid()
  await page.goto('/docs')
  const files = Array.from({ length: 30 }, (_, i) => ({
    name: `note-${i}.md`,
    mimeType: 'text/markdown',
    // Two files share a heading: the second gets the next free name.
    buffer: Buffer.from(`# Batch ${id} ${i === 29 ? 0 : i}\n\nNumber ${i}\n`),
  }))
  const creates: string[] = []
  page.on('request', (req) => {
    const { pathname } = new URL(req.url())
    if (/\/api\/spaces\/[^/]+\/(file|import)$/.test(pathname) && req.method() !== 'GET') {
      creates.push(`${req.method()} ${pathname.slice(pathname.lastIndexOf('/'))}`)
    }
  })
  await page.getByTestId('import-input').setInputFiles(files)
  await expect(page.getByText('Imported 30 docs.')).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(new RegExp(`/docs/batch-${id}-0-2\\.md$`))
  expect(creates).toEqual(['POST /import'])
  expect((await api.readFile(user.team, `docs/batch-${id}-0.md`))?.content).toContain('Number 0')
  expect((await api.readFile(user.team, `docs/batch-${id}-0-2.md`))?.content).toContain('Number 29')
})

test('a file Docs can’t read is refused with a message', async ({ page }) => {
  await page.goto('/docs')
  await page.getByTestId('import-input').setInputFiles({
    name: 'deck.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF'),
  })
  await expect(page.getByText('deck.pdf isn’t a file Docs can import')).toBeVisible()
})

// PowerPoint (docs/PLAN-pptx-import.md): the deck becomes a slides doc that Present shows.
test('importing a PowerPoint file makes a slides doc that presents', async ({ page }) => {
  await page.goto('/docs')
  await page
    .getByTestId('import-input')
    .setInputFiles(
      path.join(import.meta.dirname, '..', 'crates', 'office', 'fixtures', 'sample.pptx'),
    )

  await expect(page).toHaveURL(/\/docs\/launch-plan(-\d+)?\.md$/, { timeout: 15_000 })
  await expect(
    page.getByText(
      'Imported 4 slides. Press Present to show them. Left out 1 slide hidden in PowerPoint.',
    ),
  ).toBeVisible()
  const editor = page.getByTestId('editor-content')
  await expect(editor).toContainText('Welcome everyone.')
  await expect(editor.locator('.cm-lp-image img')).toHaveJSProperty('complete', true)

  await page.getByTestId('present').click()
  const slide = page.getByTestId('slide')
  await expect(slide).toContainText('Launch plan')
  await expect(page.getByTestId('slide-show')).not.toContainText('Welcome everyone')
  await page.keyboard.press('ArrowRight')
  await expect(slide).toContainText('Ten design partners')
  await page.keyboard.press('ArrowRight')
  await expect(slide.locator('img')).toHaveJSProperty('complete', true)
  await expect(slide).toContainText('120')
  await page.keyboard.press('End')
  await expect(slide).toContainText('Signups by month')
})

test('importing an RTF file and downloading a slides doc as PowerPoint works', async ({ page }) => {
  const id = uid()
  await page.goto('/docs')
  const rtf = `{\\rtf1\\ansi\\pard\\outlinelevel0 Launch Brief ${id}\\par\\pard Ship {\\b fast} to every team.\\par}`
  await page.getByTestId('import-input').setInputFiles({
    name: 'brief.rtf',
    mimeType: 'application/rtf',
    buffer: Buffer.from(rtf),
  })
  await expect(page).toHaveURL(new RegExp(`/docs/launch-brief-${id}(-\\d+)?\\.md$`), {
    timeout: 15_000,
  })
  await expect(page.getByTestId('editor-content')).toContainText('Ship fast to every team.')

  // Download as PowerPoint produces a real .pptx ZIP archive.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('share-menu').click()
      await page.getByTestId('download-pptx').click()
    })(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.pptx$/i)
  const filePath = await download.path()
  if (!filePath) throw new Error('expected downloaded pptx path')
  const bytes = readFileSync(filePath)
  expect(bytes.length).toBeGreaterThan(1000)
  expect(bytes[0]).toBe(0x50) // 'P'
  expect(bytes[1]).toBe(0x4b) // 'K'
})
