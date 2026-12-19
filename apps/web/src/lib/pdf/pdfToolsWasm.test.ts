import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PDFDocument, PDFName, PDFRef, StandardFonts } from 'pdf-lib'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  inspectPdf,
  loadPdfToolsWasm,
  PdfPasswordRequiredError,
  PdfWrongPasswordError,
  protectPdf,
  unlockPdf,
  updatePdfMetadata,
} from './pdfToolsWasm'

const HERE = import.meta.dirname
const WASM_PATH = path.join(HERE, 'pdf-tools.wasm')
const MANIFEST_PATH = path.join(HERE, 'pdf-tools.wasm.json')
const CARGO_PATH = path.resolve(HERE, '../../../../../crates/pdf-tools/Cargo.toml')

async function makeSamplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle('Quarterly Budget')
  doc.setAuthor('Morgan')
  doc.setProducer('Acme Editor')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  doc.addPage([612, 792]).drawText('Confidential numbers', { x: 72, y: 700, size: 18, font })
  return doc.save()
}

beforeAll(async () => {
  await loadPdfToolsWasm(readFileSync(WASM_PATH))
})

describe('pdf-tools.wasm', () => {
  it('matches its manifest checksum and Cargo.toml craft-libs revision', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
      craftLibsRev: string
      sha256: string
    }
    const actualSha = createHash('sha256').update(readFileSync(WASM_PATH)).digest('hex')
    expect(actualSha).toBe(manifest.sha256)
    const cargo = readFileSync(CARGO_PATH, 'utf8')
    const revMatch = /rev\s*=\s*"([0-9a-f]+)"/.exec(cargo)
    expect(revMatch?.[1]).toBe(manifest.craftLibsRev)
  })

  it('inspects metadata, encrypts with AES-256, validates passwords, and unlocks cleanly', async () => {
    const sample = await makeSamplePdf()
    const info = await inspectPdf(sample)
    expect(info.encrypted).toBe(false)
    expect(info.metadata.title).toBe('Quarterly Budget')
    expect(info.metadata.author).toBe('Morgan')

    const locked = await protectPdf(sample, { userPassword: 'secret-sauce' })
    await expect(inspectPdf(locked)).rejects.toThrow(PdfPasswordRequiredError)
    await expect(inspectPdf(locked, 'wrong')).rejects.toThrow(PdfWrongPasswordError)

    const lockedInfo = await inspectPdf(locked, 'secret-sauce')
    expect(lockedInfo.encrypted).toBe(true)
    expect(lockedInfo.metadata.title).toBe('Quarterly Budget')

    const unlocked = await unlockPdf(locked, 'secret-sauce')
    const after = await inspectPdf(unlocked)
    expect(after.encrypted).toBe(false)
    expect(after.metadata.title).toBe('Quarterly Budget')
  })

  it('detects and removes image metadata even when an object number has been reused', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const page = doc.addPage()
    const xmp = doc.context.register(
      doc.context.stream('<author>Image author marker</author>', {
        Type: 'Metadata',
        Subtype: 'XML',
      }),
    )
    const image = PDFRef.of(doc.context.nextRef().objectNumber, 2)
    doc.context.assign(
      image,
      doc.context.stream(Uint8Array.of(128), {
        Type: 'XObject',
        Subtype: 'Image',
        ColorSpace: 'DeviceGray',
        Width: 1,
        Height: 1,
        BitsPerComponent: 8,
        Metadata: xmp,
      }),
    )
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im: image } }))
    const input = await doc.save({ useObjectStreams: false })
    expect(await inspectPdf(input)).toMatchObject({ hasInfo: false, hasXmp: true })
    const stripped = await updatePdfMetadata(input, { stripAll: true })
    expect((await inspectPdf(stripped)).hasXmp).toBe(false)
    expect(Buffer.from(stripped).toString('latin1')).not.toContain('Image author marker')
    const reopened = await PDFDocument.load(stripped, { updateMetadata: false })
    const objects = reopened.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'))
    expect(objects?.toString()).toContain('/Im')
  })

  it('edits and strips all metadata cleanly', async () => {
    const sample = await makeSamplePdf()
    const updated = await updatePdfMetadata(sample, {
      metadata: {
        title: 'Public Summary',
        author: 'Hotsauce Team',
        subject: 'Q4',
        keywords: 'summary, public',
        creator: '',
        producer: '',
      },
    })
    const info = await inspectPdf(updated)
    expect(info.metadata.title).toBe('Public Summary')
    expect(info.metadata.author).toBe('Hotsauce Team')
    expect(info.metadata.subject).toBe('Q4')
    expect(info.metadata.keywords).toBe('summary, public')
    expect(info.metadata.producer).toBe('')

    const stripped = await updatePdfMetadata(updated, { stripAll: true })
    const clean = await inspectPdf(stripped)
    expect(clean.hasXmp).toBe(false)
    expect(clean.metadata.title).toBe('')
    expect(clean.metadata.author).toBe('')
    expect(clean.metadata.subject).toBe('')
  })
})
