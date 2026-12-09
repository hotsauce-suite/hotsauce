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

  it('asks for an older .ppt file to be saved as .pptx', async () => {
    await expect(convertFile(new File(['x'], 'old.ppt'))).rejects.toThrow('save it as .pptx')
  })
})
