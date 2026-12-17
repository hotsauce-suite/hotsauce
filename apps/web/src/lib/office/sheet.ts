// Converts spreadsheets read by crates/office (.xls, .xlsb, .ods, password-protected .xlsx)
// into a standard CSV File so Hotsauce Tables imports them cleanly through the existing flow.

export interface SheetData {
  name: string
  sheetCount: number
  rows: string[][]
}

function quoteCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

export function rowsToCsv(rows: string[][]): string {
  const width = Math.max(0, ...rows.map((r) => r.length))
  if (rows.length === 0 || width === 0) return ''
  return `${rows
    .map((row) => Array.from({ length: width }, (_, i) => quoteCsvCell(row[i] ?? '')).join(','))
    .join('\n')}\n`
}

/** Wraps a parsed sheet as a `.csv` File keeping the original file's base name. */
export function sheetToCsvFile(sheet: SheetData, originalName: string): File {
  const stem = originalName.replace(/\.[^.]+$/, '') || sheet.name || 'Imported table'
  const csv = rowsToCsv(sheet.rows)
  return new File([csv], `${stem}.csv`, { type: 'text/csv' })
}
