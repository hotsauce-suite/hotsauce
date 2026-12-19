import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { extractText } from './extract.js'

const temps: string[] = []

afterEach(async () => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function tempFile(
  name: string,
  bytes: Uint8Array | string,
): Promise<{ file: string; size: number }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hs-extract-'))
  temps.push(dir)
  const file = path.join(dir, name)
  const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes)
  await writeFile(file, buf)
  return { file, size: buf.length }
}

describe('extractText', () => {
  it('extracts plain text and skips unsupported binary MIME types', async () => {
    const txt = await tempFile('notes.txt', 'Hello   \n\n\nworld')
    expect(await extractText(txt.file, 'notes.txt', 'text/plain', txt.size)).toEqual({
      status: 'extracted',
      text: 'Hello\n\nworld',
    })
    const bin = await tempFile('clip.mp4', 'not-text')
    expect(await extractText(bin.file, 'clip.mp4', 'video/mp4', bin.size)).toEqual({
      status: 'none',
    })
  })

  it('extracts DOCX paragraphs and returns failed on malformed PDFs without throwing', async () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>Quarterly &amp; Plan</w:t></w:r></w:p></w:body></w:document>'
    const zipped = zipSync({ 'word/document.xml': new TextEncoder().encode(xml) })
    const docx = await tempFile('plan.docx', zipped)
    expect(
      await extractText(
        docx.file,
        'plan.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        docx.size,
      ),
    ).toEqual({
      status: 'extracted',
      text: 'Quarterly & Plan',
    })

    const badPdf = await tempFile('broken.pdf', 'not a real pdf')
    expect(await extractText(badPdf.file, 'broken.pdf', 'application/pdf', badPdf.size)).toEqual({
      status: 'failed',
    })
  })

  it('extracts searchable text from RTF and OpenDocument spreadsheets and handles corrupt files safely', async () => {
    const rtf = await tempFile(
      'memo.rtf',
      '{\\rtf1\\ansi\\pard\\outlinelevel0 Launch Memo\\par\\pard Ship {\\b everywhere}.\\par}',
    )
    expect(await extractText(rtf.file, 'memo.rtf', 'application/rtf', rtf.size)).toEqual({
      status: 'extracted',
      text: 'Launch Memo\n\nShip everywhere.',
    })

    const fods = await tempFile(
      'budget.fods',
      '<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:body><office:spreadsheet><table:table table:name="Q1"><table:table-row><table:table-cell office:value-type="string"><text:p>Revenue</text:p></table:table-cell><table:table-cell table:formula="of:=[Second.A1]" office:value-type="float" office:value="42000"><text:p>$42,000</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document>',
    )
    expect(
      await extractText(fods.file, 'budget.fods', 'application/octet-stream', fods.size),
    ).toEqual({
      status: 'extracted',
      text: 'Revenue $42,000',
    })

    const brokenDoc = await tempFile('corrupt.doc', 'not an ole2 file')
    expect(
      await extractText(brokenDoc.file, 'corrupt.doc', 'application/msword', brokenDoc.size),
    ).toEqual({ status: 'none' })
  })
})
