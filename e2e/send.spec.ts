import { uid } from './fixtures'
import { expect, test } from './meetings-fixtures'

// Send, Slice 1 (docs/PLAN-send.md R1–R7): upload a PDF in Send, create a passcode-gated link,
// view it signed out at /d/<token>, verify slide navigation & dwell tracking, and turn off the link.

/** Builds a valid multi-page PDF with one line of text per page. */
function multiPagePdf(pageTexts: string[]): Buffer {
  const objs: string[] = []
  // 1: Catalog, 2: Pages, 3: Font, then pairs of (Page, Content)
  const pageIds = pageTexts.map((_, i) => 4 + i * 2)
  objs.push('<< /Type /Catalog /Pages 2 0 R >>')
  objs.push(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageTexts.length} >>`,
  )
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let i = 0; i < pageTexts.length; i++) {
    const contentId = 5 + i * 2
    const stream = `BT /F1 24 Tf 72 420 Td (${pageTexts[i]}) Tj ET`
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
    )
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out)
}

test('upload a PDF deck, gate with email + passcode, track slide views, and turn off link', async ({
  page,
  browser,
  member,
}) => {
  void member
  const id = uid()
  const title = `Series A Deck ${id}`

  // 1. Open Send and upload a 2-page PDF.
  await page.goto('/send')
  await page.getByTestId('send-new-deck').click()
  await page.getByTestId('send-new-title').fill(title)
  await page.getByTestId('send-upload-input').setInputFiles([
    {
      name: `series-a-${id}.pdf`,
      mimeType: 'application/pdf',
      buffer: multiPagePdf(['Slide 1 Vision', 'Slide 2 Financials']),
    },
  ])
  await page.getByTestId('send-upload-submit').click()
  await expect(page).toHaveURL(/\/send\/[^/]+\/[0-9A-Z]{26}$/, { timeout: 15_000 })
  await expect(page.getByRole('heading', { name: title })).toBeVisible()

  // 2. Create a named link for Sequoia with email required, passcode set, and download off.
  await page.getByTestId('send-new-link').click()
  await page.getByTestId('send-link-name').fill('Sequoia Capital')
  await page.getByTestId('send-link-passcode').fill('sauce-42')
  await page.getByTestId('send-link-save').click()

  const sequoiaRow = page.getByTestId('send-link-row').filter({ hasText: 'Sequoia Capital' })
  await expect(sequoiaRow).toBeVisible()
  const href = await sequoiaRow.getByTestId('send-open-link').getAttribute('href')
  expect(href).toMatch(/^\/d\/[A-Za-z0-9_-]+$/)
  const publicUrl = new URL(href!, page.url()).toString()

  // 3. Open the link in a fresh signed-out browser context (simulating an outside investor).
  const viewerCtx = await browser.newContext()
  const viewer = await viewerCtx.newPage()
  try {
    await viewer.goto(publicUrl)
    await expect(viewer.getByTestId('send-gate')).toBeVisible()
    await expect(viewer.getByRole('heading', { name: title })).toBeVisible()

    // Wrong passcode is refused.
    await viewer.getByTestId('send-gate-email').fill('sarah@sequoia.example')
    await viewer.getByTestId('send-gate-passcode').fill('wrong-code')
    await viewer.getByTestId('send-gate-submit').click()
    await expect(viewer.getByTestId('send-gate-error')).toContainText('passcode')

    // Correct passcode opens the slide viewer; Download is hidden.
    await viewer.getByTestId('send-gate-passcode').fill('sauce-42')
    await viewer.getByTestId('send-gate-submit').click()
    await expect(viewer.getByTestId('send-viewer')).toBeVisible({ timeout: 15_000 })
    await expect(viewer.getByTestId('send-viewer-canvas')).toBeVisible({ timeout: 15_000 })
    await expect(viewer.getByTestId('send-viewer-download')).toHaveCount(0)
    await expect(viewer.getByTestId('send-page-indicator')).toHaveText('1 / 2')

    // Stay briefly on slide 1, then advance to slide 2.
    await viewer.waitForTimeout(400)
    await viewer.getByTestId('send-next-page').click()
    await expect(viewer.getByTestId('send-page-indicator')).toHaveText('2 / 2')
    await viewer.waitForTimeout(400)
  } finally {
    await viewerCtx.close()
  }

  // 4. Refresh deck analytics and verify visitor + page completion appear.
  await page.getByTestId('send-refresh').click()
  const visitRow = page.getByTestId('send-visit-row').filter({ hasText: 'sarah@sequoia.example' })
  await expect(visitRow).toBeVisible({ timeout: 10_000 })
  await expect(visitRow).toContainText('Sequoia Capital')
  await expect(visitRow).toContainText('2/2 (100%)')

  // Clicking the visit row filters the Time per page chart to that reader.
  await visitRow.click()
  await expect(page.getByTestId('send-clear-visitor')).toBeVisible()
  await page.getByTestId('send-clear-visitor').click()
  await expect(page.getByTestId('send-clear-visitor')).toHaveCount(0)

  // 5. Turning the link off immediately blocks outside access.
  await sequoiaRow.getByTestId('send-toggle-link').click()
  await expect(sequoiaRow).toContainText('Off')

  const afterCtx = await browser.newContext()
  const afterPage = await afterCtx.newPage()
  try {
    await afterPage.goto(publicUrl)
    await expect(
      afterPage.getByRole('heading', { name: 'This link is no longer active' }),
    ).toBeVisible()
  } finally {
    await afterCtx.close()
  }
})

test('share a PDF with tracking directly from Files', async ({ page, member }) => {
  const id = uid()
  const name = `proposal-${id}.pdf`
  await page.goto(`/files?space=${encodeURIComponent(member.personal)}`)
  await page
    .getByTestId('files-input')
    .setInputFiles([
      { name, mimeType: 'application/pdf', buffer: multiPagePdf(['Proposal Page 1']) },
    ])
  const fileRow = page.getByTestId('files-row').filter({ hasText: name })
  await expect(fileRow).toBeVisible({ timeout: 15_000 })

  await fileRow.getByTestId('files-open').click()
  await page.getByTestId('file-share-with-tracking').click()
  await expect(page).toHaveURL(/\/send\/[^/]+\/[0-9A-Z]{26}$/, { timeout: 15_000 })
  await expect(page.getByRole('heading', { name: `proposal-${id}` })).toBeVisible()
})
