import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parseCsv } from '@hotsauce/format'
import { initSync } from '@ironcalc/wasm'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Sheet } from '../../apps/tables/sheet'
import { loadOffice, readOds, readXlsx } from './readOffice'
import { rowsToCsv } from './sheet'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
loadOffice(readFileSync(here('./office.wasm')))
const require = createRequire(import.meta.url)
initSync({ module: readFileSync(require.resolve('@ironcalc/wasm/wasm_bg.wasm')) })

function archive(files: Record<string, string>) {
  const entries = Object.entries(files).map(([name, content]) => [name, strToU8(content)])
  return new Uint8Array(zipSync(Object.fromEntries(entries))).buffer
}

function ods(cells: string) {
  return archive({
    mimetype: 'application/vnd.oasis.opendocument.spreadsheet',
    'content.xml': `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
      xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.3">
      <office:body><office:spreadsheet>
        <table:table table:name="Budget"><table:table-row>${cells}</table:table-row></table:table>
        <table:table table:name="Second"><table:table-row><table:table-cell office:value-type="string"><text:p>Other data</text:p></table:table-cell></table:table-row></table:table>
      </office:spreadsheet></office:body></office:document-content>`,
  })
}

describe('spreadsheet imports through the office reader', () => {
  it('expands XLSM shared formulas with and without cached results, and preserves time of day', async () => {
    const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const pkg = 'http://schemas.openxmlformats.org/package/2006'
    const file = archive({
      '[Content_Types].xml': `<Types xmlns="${pkg}/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      </Types>`,
      '_rels/.rels': `<Relationships xmlns="${pkg}/relationships">
        <Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>
      </Relationships>`,
      'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}">
        <sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}/relationships">
        <Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/>
      </Relationships>`,
      'xl/styles.xml': `<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="22" applyNumberFormat="1"/></cellXfs></styleSheet>`,
      'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>
        <row r="1"><c r="A1"><v>2</v></c><c r="B1"><f t="shared" si="0" ref="B1:B3">A1*2</f><v>4</v></c><c r="C1" s="1"><v>46357.5</v></c></row>
        <row r="2"><c r="A2"><v>4</v></c><c r="B2"><f t="shared" si="0"/><v>8</v></c></row>
        <row r="3"><c r="A3"><v>6</v></c><c r="B3"><f t="shared" si="0"/></c></row>
      </sheetData></worksheet>`,
    })
    const { rows } = await readXlsx(file)
    expect.soft(rows).toEqual([
      ['2', '=A1*2', '2026-12-01 12:00'],
      ['4', '=A2*2'],
      ['6', '=A3*2'],
    ])
    const sheet = new Sheet(parseCsv(rowsToCsv(rows)))
    try {
      sheet.set([
        { row: 1, column: 0, input: '5' },
        { row: 2, column: 0, input: '7' },
      ])
      expect([sheet.value(1, 1), sheet.value(2, 1)]).toEqual(['10', '14'])
    } finally {
      sheet.dispose()
    }
  })

  it('passes raw values, formulas and escaped literal text from the first ODS sheet to Tables', async () => {
    const file = ods(`
      <table:table-cell office:value-type="currency" office:currency="USD" office:value="2.545"><text:p>$2.55</text:p></table:table-cell>
      <table:table-cell office:value-type="float" office:value="7.635" table:formula="of:=IF([.A1]&gt;0;[.A1]*3;0)"><text:p>7.64</text:p></table:table-cell>
      <table:table-cell table:formula="of:=SUM([.A1:.B1])"/>
      <table:table-cell office:value-type="date" office:date-value="2026-01-01T19:31:01"><text:p>January 1</text:p></table:table-cell>
      <table:table-cell office:value-type="string"><text:p>=1+1</text:p></table:table-cell>`)
    const { rows } = await readOds(file)
    expect(rowsToCsv(rows)).toBe(`2.545,"=IF(A1>0,A1*3,0)",=SUM(A1:B1),2026-01-01 19:31:01,'=1+1\n`)
  })

  it('explains an unsupported ODS reference instead of substituting a cached number', async () => {
    const file = ods(
      '<table:table-cell table:formula="of:=[Second.A1]" office:value-type="float" office:value="6"/>',
    )
    await expect(readOds(file)).rejects.toThrow(/formula in A1.*first sheet/)
  })
})
