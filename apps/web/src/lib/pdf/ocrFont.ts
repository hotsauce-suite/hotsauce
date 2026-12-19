// Scanned pages already contain the visible glyphs. Use a blank Type 3 font with a ToUnicode
// map for text Helvetica cannot represent. No platform font or extra font download is needed.
import {
  beginText,
  endText,
  PDFHexString,
  type PDFName,
  type PDFPage,
  type PDFRef,
  setFontAndSize,
  setTextMatrix,
  showText,
} from 'pdf-lib'

interface Code {
  font: PDFName
  hex: string
}

function addSubset(page: PDFPage, chars: string[], codes: Map<string, Code>, blank: PDFRef) {
  const ctx = page.doc.context
  const names = chars.map((_, i) => (i === 0 ? 'space' : `g${i}`))
  // The map's targets are UTF-16BE without a byte-order mark, including surrogate pairs.
  const mapping = chars.map((char, i) => {
    const utf16 = PDFHexString.fromText(char).asString().slice(4)
    return `<${(32 + i).toString(16)}> <${utf16}>`
  })
  const cmap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<00> <FF>',
    'endcodespacerange',
    `${mapping.length} beginbfchar`,
    ...mapping,
    'endbfchar',
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n')
  const ref = ctx.register(
    ctx.obj({
      Type: 'Font',
      Subtype: 'Type3',
      FontBBox: [0, -200, 1000, 800],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: Object.fromEntries(names.map((name) => [name, blank])),
      Encoding: { Type: 'Encoding', Differences: [32, ...names] },
      FirstChar: 32,
      LastChar: 31 + chars.length,
      Widths: chars.map(() => 1000),
      Resources: {},
      ToUnicode: ctx.register(ctx.flateStream(cmap)),
    }),
  )
  const font = page.node.newFontDictionary('OCR', ref)
  for (const [i, char] of chars.entries()) codes.set(char, { font, hex: (32 + i).toString(16) })
}

export function unicodeText(page: PDFPage, lines: string[], rotation: number) {
  const codes = new Map<string, Code>()
  const ctx = page.doc.context
  const blank = ctx.register(ctx.stream('1000 0 d0\n'))
  const alphabet = new Set<string>()
  for (const line of lines) for (const char of line) if (char !== ' ') alphabet.add(char)
  const chars = [...alphabet]
  // PDF CMap blocks take at most 100 entries. Keep a regular space in every subset.
  for (let i = 0; i < chars.length; i += 99)
    addSubset(page, [' ', ...chars.slice(i, i + 99)], codes, blank)
  const cos = Math.round(Math.cos((rotation * Math.PI) / 180))
  const sin = Math.round(Math.sin((rotation * Math.PI) / 180))
  return (line: string, x: number, y: number, width: number, height: number) => {
    const letters = [...line]
    const advance = width / letters.length
    page.pushOperators(
      beginText(),
      setTextMatrix(cos * advance, sin * advance, -sin * height, cos * height, x, y),
    )
    let font: PDFName | undefined
    let hex = ''
    for (const letter of letters) {
      const code = codes.get(letter) as Code
      if (font !== code.font) {
        if (hex) page.pushOperators(showText(PDFHexString.of(hex)))
        font = code.font
        page.pushOperators(setFontAndSize(font, 1))
        hex = ''
      }
      hex += code.hex
    }
    page.pushOperators(showText(PDFHexString.of(hex)), endText())
  }
}
