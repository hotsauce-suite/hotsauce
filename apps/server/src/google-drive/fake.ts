import { strToU8, zipSync } from 'fflate'

const FOLDER_MIME = 'application/vnd.google-apps.folder'
const GDOC_MIME = 'application/vnd.google-apps.document'
const GSHEET_MIME = 'application/vnd.google-apps.spreadsheet'
const GSLIDE_MIME = 'application/vnd.google-apps.presentation'
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

interface FakeDriveRecord {
  id: string
  name: string
  mimeType: string
  parent: string
  sharedWithMe?: boolean
  driveId?: string
  modifiedTime: string
  size?: number
  /** Plain text content used to generate realistic PDF/DOCX/CSV/XLSX payloads. */
  body?: string
}

/** Builds a valid minimal 1-page PDF 1.4 with a proper xref table. */
export function makeMinimalPdf(title: string, body = 'Imported from Google Drive.'): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`).replace(/[^\x20-\x7e]/g, ' ')
  const stream = `BT\n/F1 18 Tf\n72 720 Td\n(${esc(title)}) Tj\n/F1 12 Tf\n0 -28 Td\n(${esc(body)}) Tj\nET\n`
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`,
  ]
  const header = '%PDF-1.4\n'
  const offsets: number[] = [0]
  let out = header
  for (const obj of objects) {
    offsets.push(out.length)
    out += obj
  }
  const xrefPos = out.length
  out += `xref\n0 ${objects.length + 1}\n`
  out += '0000000000 65535 f \n'
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

function makeMinimalDocx(title: string, body: string): Uint8Array {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${esc(title)}</w:t></w:r></w:p>
    <w:p><w:r><w:t>${esc(body)}</w:t></w:r></w:p>
  </w:body>
</w:document>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    'word/document.xml': strToU8(documentXml),
  })
}

function makeMinimalXlsx(title: string): Uint8Array {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>Item</t></is></c>
      <c r="B1" t="inlineStr"><is><t>Q3</t></is></c>
      <c r="C1" t="inlineStr"><is><t>Q4</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>${esc(title)}</t></is></c>
      <c r="B2"><v>12000</v></c>
      <c r="C2"><v>15500</v></c>
    </row>
  </sheetData>
</worksheet>`
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    'xl/workbook.xml': strToU8(workbookXml),
    'xl/_rels/workbook.xml.rels': strToU8(wbRels),
    'xl/worksheets/sheet1.xml': strToU8(sheetXml),
  })
}

function makeMinimalWav(): Uint8Array {
  const sampleRate = 8000
  const numSamples = 800 // 0.1s of silence
  const dataSize = numSamples * 2
  const buf = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buf)
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)
  return new Uint8Array(buf)
}

const DEFAULT_DRIVES = [{ id: 'sd-company', name: 'Company Shared Drive' }]

const DEFAULT_FILES: FakeDriveRecord[] = [
  {
    id: 'folder-client',
    name: 'Client Docs',
    mimeType: FOLDER_MIME,
    parent: 'root',
    modifiedTime: '2026-12-18T10:00:00Z',
  },
  {
    id: 'gd-nda-pdf',
    name: 'Vendor NDA.pdf',
    mimeType: 'application/pdf',
    parent: 'root',
    modifiedTime: '2026-12-18T16:30:00Z',
    size: 14820,
    body: 'Mutual Non-Disclosure Agreement ready for signature.',
  },
  {
    id: 'gd-pitch-slides',
    name: 'Q4 Investor Deck',
    mimeType: GSLIDE_MIME,
    parent: 'root',
    modifiedTime: '2026-12-18T14:15:00Z',
    body: 'Q4 revenue highlights, growth metrics, and 2027 roadmap.',
  },
  {
    id: 'gd-proposal-doc',
    name: 'Partnership Proposal',
    mimeType: GDOC_MIME,
    parent: 'root',
    modifiedTime: '2026-12-17T18:00:00Z',
    body: 'Proposed terms and joint rollout milestones for Q1.',
  },
  {
    id: 'gd-budget-sheet',
    name: '2026 Budget Forecast',
    mimeType: GSHEET_MIME,
    parent: 'root',
    modifiedTime: '2026-12-17T11:20:00Z',
  },
  {
    id: 'gd-interview-wav',
    name: 'Customer Interview.wav',
    mimeType: 'audio/wav',
    parent: 'root',
    modifiedTime: '2026-12-16T09:45:00Z',
    size: 1644,
  },
  {
    id: 'gd-msa-pdf',
    name: 'MSA Agreement.pdf',
    mimeType: 'application/pdf',
    parent: 'folder-client',
    modifiedTime: '2026-12-15T12:00:00Z',
    size: 18240,
    body: 'Master Services Agreement between Acme and Hotsauce.',
  },
  {
    id: 'gd-onboarding-doc',
    name: 'Onboarding Checklist',
    mimeType: GDOC_MIME,
    parent: 'folder-client',
    modifiedTime: '2026-12-14T15:00:00Z',
    body: 'Week 1 setup steps for new client accounts.',
  },
  {
    id: 'gd-shared-pdf',
    name: 'Design Review Deck.pdf',
    mimeType: 'application/pdf',
    parent: 'other-owner',
    sharedWithMe: true,
    modifiedTime: '2026-12-18T08:30:00Z',
    size: 24500,
    body: 'Shared deck with updated navigation concepts.',
  },
  {
    id: 'gd-handbook-pdf',
    name: 'Employee Handbook.pdf',
    mimeType: 'application/pdf',
    parent: 'sd-company',
    driveId: 'sd-company',
    modifiedTime: '2026-12-10T10:00:00Z',
    size: 42100,
    body: 'Company policies, benefits, and team norms.',
  },
]

/**
 * In-memory fake Google Drive v3 API for dev mode (`AUTH_MODE=dev`) and automated tests.
 */
export class FakeGoogleDrive {
  readonly #files: FakeDriveRecord[]
  readonly #drives: Array<{ id: string; name: string }>

  constructor(files: FakeDriveRecord[] = DEFAULT_FILES) {
    this.#files = files.map((f) => ({ ...f }))
    this.#drives = DEFAULT_DRIVES.map((d) => ({ ...d }))
  }

  readonly fetch: typeof fetch = async (input) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )
    const pathname = url.pathname

    if (pathname.endsWith('/drive/v3/drives')) {
      return Response.json({ drives: this.#drives })
    }

    const exportMatch = pathname.match(/\/drive\/v3\/files\/([^/]+)\/export$/)
    if (exportMatch) {
      const id = decodeURIComponent(exportMatch[1] ?? '')
      const file = this.#files.find((f) => f.id === id)
      if (!file) return new Response('Not found', { status: 404 })
      const mime = url.searchParams.get('mimeType') ?? 'application/pdf'
      const bytes = this.#payloadFor(file, mime)
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'Content-Type': mime },
      })
    }

    const fileMatch = pathname.match(/\/drive\/v3\/files\/([^/]+)$/)
    if (fileMatch) {
      const id = decodeURIComponent(fileMatch[1] ?? '')
      const file = this.#files.find((f) => f.id === id)
      if (!file) return new Response('Not found', { status: 404 })
      if (url.searchParams.get('alt') === 'media') {
        const bytes = this.#payloadFor(file, file.mimeType)
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: { 'Content-Type': file.mimeType },
        })
      }
      return Response.json({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size ? String(file.size) : undefined,
        modifiedTime: file.modifiedTime,
      })
    }

    if (pathname.endsWith('/drive/v3/files')) {
      const q = url.searchParams.get('q') ?? ''
      const driveId = url.searchParams.get('driveId')
      let list = [...this.#files]

      if (driveId) {
        list = list.filter((f) => f.driveId === driveId)
      }

      const nameMatch = q.match(/name contains '((?:\\'|[^'])*)'/)
      const parentMatch = q.match(/'([^']+)' in parents/)
      const sharedOnly = q.includes('sharedWithMe = true')
      const noFolders = q.includes(`mimeType != '${FOLDER_MIME}'`)

      if (nameMatch?.[1]) {
        const needle = nameMatch[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\').toLowerCase()
        list = list.filter((f) => f.name.toLowerCase().includes(needle))
      } else if (sharedOnly) {
        list = list.filter((f) => f.sharedWithMe)
      } else if (parentMatch?.[1]) {
        const parent = parentMatch[1]
        list = list.filter((f) => f.parent === parent)
      }

      if (noFolders) {
        list = list.filter((f) => f.mimeType !== FOLDER_MIME)
      }

      // Folders first, then most recent or alphabetical.
      list.sort((a, b) => {
        const af = a.mimeType === FOLDER_MIME ? 0 : 1
        const bf = b.mimeType === FOLDER_MIME ? 0 : 1
        if (af !== bf) return af - bf
        if (q.includes('name contains') || noFolders) {
          return b.modifiedTime.localeCompare(a.modifiedTime)
        }
        return a.name.localeCompare(b.name)
      })

      return Response.json({
        files: list.map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          size: f.size ? String(f.size) : undefined,
          modifiedTime: f.modifiedTime,
        })),
      })
    }

    return new Response('Not found', { status: 404 })
  }

  #payloadFor(file: FakeDriveRecord, mime: string): Uint8Array {
    if (mime === 'application/pdf') {
      return makeMinimalPdf(file.name, file.body)
    }
    if (mime === DOCX_MIME) {
      return makeMinimalDocx(file.name, file.body ?? 'Imported from Google Drive.')
    }
    if (mime === XLSX_MIME) {
      return makeMinimalXlsx(file.name)
    }
    if (mime === PPTX_MIME) {
      // Minimal valid PDF fallback isn't PPTX, so return minimal DOCX-like or text; for slides, PDF is primary.
      return makeMinimalDocx(file.name, file.body ?? 'Slide deck imported from Google Drive.')
    }
    if (mime === 'audio/wav') {
      return makeMinimalWav()
    }
    return new TextEncoder().encode(file.body ?? file.name)
  }
}
