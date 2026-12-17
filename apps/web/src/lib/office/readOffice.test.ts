import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { convertFile } from '../importDoc'
import manifest from './office.wasm.json'
import { loadOffice, readPptx } from './readOffice'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const wasm = readFileSync(here('./office.wasm'))
const sample = readFileSync(here('../../../../../crates/office/fixtures/sample.pptx'))

loadOffice(wasm)

describe('the office reader', () => {
  it('is the module built from the pinned source', async () => {
    const { createHash } = await import('node:crypto')
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(manifest.sha256)
    const cargo = readFileSync(here('../../../../../crates/office/Cargo.toml'), 'utf8')
    expect(
      cargo.match(/rev = "([0-9a-f]+)"/g)?.every((m) => m.includes(manifest.craftLibsRev)),
    ).toBe(true)
  })

  it('reads a PowerPoint file', async () => {
    const deck = await readPptx(
      sample.buffer.slice(sample.byteOffset, sample.byteOffset + sample.byteLength),
    )
    expect(deck.slides.map((s) => s.title.map((r) => r.text).join(''))).toEqual([
      'Launch plan',
      'Goals',
      'Numbers',
      'Growth',
    ])
    expect(deck.hidden).toBe(1)
    expect(deck.media).toHaveLength(1)
  })

  it('says a file that isn’t PowerPoint isn’t one', async () => {
    await expect(readPptx(new TextEncoder().encode('hello').buffer)).rejects.toThrow(
      'isn’t a PowerPoint file',
    )
  })
})

describe('importing a PowerPoint file', () => {
  it('makes a slides doc with notes, a picture, and a note to present it', async () => {
    const doc = await convertFile(new File([sample], 'Launch.pptx'))
    expect(doc.stem).toBe('launch-plan')
    expect(doc.markdown).toMatchInlineSnapshot(`
      "# Launch plan

      Q1 review

      Notes:

      Welcome everyone.

      Keep this short.

      ---

      ## Goals

      - Ship the beta
        - Ten design partners
      - **Bold** and *italic*
      - [Read the plan](https://example.com/plan)

      Notes:

      Mention the waitlist.

      ---

      ## Numbers

      ![Red square](hotsauce-import-image-0)

      | Quarter | Users |
      | --- | --- |
      | Q1 | 120 |

      ---

      ## Growth

      **Signups by month**

      |  | Signups |
      | --- | --- |
      | Jan | 10 |
      | Feb | 25 |
      "
    `)
    expect(doc.images).toHaveLength(1)
    expect(doc.images[0]?.type).toBe('image/png')
    expect(doc.message).toBe(
      'Imported 4 slides. Press Present to show them. Left out 1 slide hidden in PowerPoint.',
    )
  })

  it('says which slides it couldn’t read, and imports the rest', async () => {
    const damaged = readFileSync(here('../../../../../crates/office/fixtures/damaged.pptx'))
    const doc = await convertFile(new File([damaged], 'Launch.pptx'))
    expect(doc.message).toBe(
      'Imported 3 slides. Press Present to show them. Left out 1 slide hidden in PowerPoint. Couldn’t read 1 slide.',
    )
  })

  it('reports invalid .ppt bytes as not a PowerPoint file', async () => {
    await expect(convertFile(new File(['x'], 'old.ppt'))).rejects.toThrow('isn’t a PowerPoint file')
  })

  it('imports an RTF file with headings and bold/italic formatting', async () => {
    const rtf =
      '{\\rtf1\\ansi\\pard\\outlinelevel0 Roadmap\\par\\pard Ship {\\b fast} and {\\i clean}.\\par}'
    const doc = await convertFile(new File([rtf], 'roadmap.rtf'))
    expect(doc.stem).toBe('roadmap')
    expect(doc.markdown).toContain('# Roadmap')
    expect(doc.markdown).toContain('Ship **fast** and *clean*.')
  })
})

describe('exporting slides as PowerPoint (.pptx)', () => {
  it('builds a valid .pptx with brand colours and speaker notes that reads back cleanly', async () => {
    const { buildPptxRequest } = await import('../download/toPptx')
    const { writePptx } = await import('./readOffice')
    const markdown =
      '# Q4 Launch\n\nTeam review\n\nNotes: Kick off with the timeline.\n\n---\n\n## Goals\n\n- Ship **fast**\n- Keep it *simple*\n\n| Metric | Target |\n| --- | --- |\n| Teams | 250 |\n\nNotes: Call out the target.\n'
    const inputs = {
      brand: {
        orgName: 'Acme',
        primary: '#c63d19',
        displayFont: 'Fraunces',
        uiFont: 'Inter',
        logo: null,
      },
      fonts: { display: {}, ui: {} },
      images: new Map(),
      tasks: new Map(),
    }
    const req = buildPptxRequest(markdown, 'Q4 Launch', inputs, (h) => h)
    const pptxBytes = await writePptx(req)
    expect(pptxBytes[0]).toBe(0x50) // 'P'
    expect(pptxBytes[1]).toBe(0x4b) // 'K'

    const deck = await readPptx(
      pptxBytes.buffer.slice(pptxBytes.byteOffset, pptxBytes.byteOffset + pptxBytes.byteLength),
    )
    expect(deck.slides).toHaveLength(2)
    expect(deck.slides[0]?.title.map((r) => r.text).join('')).toBe('Q4 Launch')
    expect(deck.slides[0]?.notes[0]?.runs.map((r) => r.text).join('')).toBe(
      'Kick off with the timeline.',
    )
    expect(deck.slides[1]?.title.map((r) => r.text).join('')).toBe('Goals')
    expect(deck.slides[1]?.notes[0]?.runs.map((r) => r.text).join('')).toBe('Call out the target.')
  })
})

describe('spreadsheet CSV helper', () => {
  it('quotes cells and preserves base file name', async () => {
    const { sheetToCsvFile } = await import('./sheet')
    const file = sheetToCsvFile(
      {
        name: 'Budget',
        sheetCount: 1,
        rows: [
          ['Item', 'Notes', 'Total'],
          ['Cloud, Inc.', 'Said "hi"', '=B2*2'],
        ],
      },
      'Q1 Budget.ods',
    )
    expect(file.name).toBe('Q1 Budget.csv')
    expect(await file.text()).toBe('Item,Notes,Total\n"Cloud, Inc.","Said ""hi""",=B2*2\n')
  })
})
