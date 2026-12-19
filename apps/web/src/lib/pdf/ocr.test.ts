import { PDFDocument } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { expect, it, vi } from 'vitest'
import { parseMacLines, textReader } from './ocr'
import { addTextLayer } from './tools'

vi.mock('tesseract.js', () => ({
  OEM: { LSTM_ONLY: 1 },
  createWorker: async () => ({
    recognize: async () => ({
      data: {
        blocks: [
          {
            paragraphs: [
              {
                lines: [0, 29, 30, 97].map((confidence) => ({
                  text: 'Invoice',
                  confidence,
                  bbox: { x0: 5, y0: 4, x1: 45, y1: 20 },
                })),
              },
            ],
          },
        ],
      },
    }),
    terminate: async () => {},
  }),
}))

it('retains the least certain lines for review without adding noise in automatic mode', async () => {
  const canvas = { width: 100, height: 100 } as HTMLCanvasElement
  const review = await textReader(true)
  const automatic = await textReader()
  expect((await review.read(canvas)).map((l) => l.confidence)).toEqual([0, 29, 30, 97])
  expect((await automatic.read(canvas)).map((l) => l.confidence)).toEqual([30, 97])
})

it('shows Mac Vision fractions as percentages and still accepts older replies', () => {
  const line = { text: 'Page', x: 0, y: 0, width: 0.1, height: 0.05 }
  expect(
    parseMacLines({ lines: [line, { ...line, confidence: 0 }, { ...line, confidence: 0.75 }] }).map(
      (l) => l.confidence,
    ),
  ).toEqual([undefined, 0, 75])
})

it('round-trips OCR corrections through PDF.js including supplementary characters and multiple font subsets', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([600, 800])
  const lines = [
    'Name: Łódź €25',
    'Δοκιμή – “你好” 🌶',
    Array.from({ length: 210 }, (_, i) => String.fromCharCode(0x4e00 + i)).join(''),
  ]
  const words = lines.map((text, i) => ({
    text,
    x: 0.1,
    y: 0.1 + i * 0.2,
    width: 0.8,
    height: 0.05,
  }))
  const output = await addTextLayer(await doc.save(), new Map([[0, words]]))
  const pdf = await getDocument({ data: output }).promise
  try {
    const content = await (await pdf.getPage(1)).getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('')
    for (const line of lines) expect(text).toContain(line)
  } finally {
    await pdf.destroy()
  }
})
