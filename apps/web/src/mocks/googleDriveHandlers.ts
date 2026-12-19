import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { GoogleDriveExportAs, GoogleDriveFilter, GoogleDriveItem } from '../api/googleDrive'
import type { FakeUser } from './fakeRepo'
import type { FakeFiles } from './fileHandlers'

const FOLDER_MIME = 'application/vnd.google-apps.folder'
const GDOC_MIME = 'application/vnd.google-apps.document'
const GSHEET_MIME = 'application/vnd.google-apps.spreadsheet'
const GSLIDE_MIME = 'application/vnd.google-apps.presentation'

interface DemoDriveItem extends GoogleDriveItem {
  parent: string
  sharedWithMe?: boolean
  driveId?: string
}

const DEMO_DRIVES = [{ id: 'sd-company', name: 'Company Shared Drive' }]

const DEMO_ITEMS: DemoDriveItem[] = [
  {
    id: 'folder-client',
    name: 'Client Docs',
    mimeType: FOLDER_MIME,
    isFolder: true,
    isGoogleWorkspace: false,
    size: null,
    modifiedTime: '2026-12-18T10:00:00Z',
    iconKind: 'folder',
    parent: 'root',
  },
  {
    id: 'gd-nda-pdf',
    name: 'Vendor NDA.pdf',
    mimeType: 'application/pdf',
    isFolder: false,
    isGoogleWorkspace: false,
    size: 14820,
    modifiedTime: '2026-12-18T16:30:00Z',
    iconKind: 'pdf',
    parent: 'root',
  },
  {
    id: 'gd-pitch-slides',
    name: 'Q4 Investor Deck',
    mimeType: GSLIDE_MIME,
    isFolder: false,
    isGoogleWorkspace: true,
    size: null,
    modifiedTime: '2026-12-18T14:15:00Z',
    iconKind: 'slide',
    parent: 'root',
  },
  {
    id: 'gd-proposal-doc',
    name: 'Partnership Proposal',
    mimeType: GDOC_MIME,
    isFolder: false,
    isGoogleWorkspace: true,
    size: null,
    modifiedTime: '2026-12-17T18:00:00Z',
    iconKind: 'doc',
    parent: 'root',
  },
  {
    id: 'gd-budget-sheet',
    name: '2026 Budget Forecast',
    mimeType: GSHEET_MIME,
    isFolder: false,
    isGoogleWorkspace: true,
    size: null,
    modifiedTime: '2026-12-17T11:20:00Z',
    iconKind: 'sheet',
    parent: 'root',
  },
  {
    id: 'gd-msa-pdf',
    name: 'MSA Agreement.pdf',
    mimeType: 'application/pdf',
    isFolder: false,
    isGoogleWorkspace: false,
    size: 18240,
    modifiedTime: '2026-12-15T12:00:00Z',
    iconKind: 'pdf',
    parent: 'folder-client',
  },
  {
    id: 'gd-shared-pdf',
    name: 'Design Review Deck.pdf',
    mimeType: 'application/pdf',
    isFolder: false,
    isGoogleWorkspace: false,
    size: 24500,
    modifiedTime: '2026-12-18T08:30:00Z',
    iconKind: 'pdf',
    parent: 'other-owner',
    sharedWithMe: true,
  },
  {
    id: 'gd-handbook-pdf',
    name: 'Employee Handbook.pdf',
    mimeType: 'application/pdf',
    isFolder: false,
    isGoogleWorkspace: false,
    size: 42100,
    modifiedTime: '2026-12-10T10:00:00Z',
    iconKind: 'pdf',
    parent: 'sd-company',
    driveId: 'sd-company',
  },
]

function makeDemoPdf(title: string): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`).replace(/[^\x20-\x7e]/g, ' ')
  const stream = `BT\n/F1 18 Tf\n72 720 Td\n(${esc(title)}) Tj\n/F1 12 Tf\n0 -28 Td\n(Imported from Google Drive in Hotsauce Demo.) Tj\nET\n`
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`,
  ]
  const offsets: number[] = [0]
  let out = '%PDF-1.4\n'
  for (const obj of objects) {
    offsets.push(out.length)
    out += obj
  }
  const xrefPos = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

function matchesFilter(item: DemoDriveItem, filter: GoogleDriveFilter): boolean {
  if (item.isFolder) return true
  switch (filter) {
    case 'all':
      return true
    case 'pdf':
      return (
        item.mimeType === 'application/pdf' ||
        item.mimeType === GDOC_MIME ||
        item.mimeType === GSLIDE_MIME
      )
    case 'docs':
      return item.mimeType === GDOC_MIME || item.mimeType === GSLIDE_MIME
    case 'tables':
      return item.mimeType === GSHEET_MIME
    case 'audio-video':
      return item.mimeType.startsWith('audio/') || item.mimeType.startsWith('video/')
  }
}

function exportPayload(item: DemoDriveItem, exportAs: GoogleDriveExportAs) {
  if (item.mimeType === 'application/pdf' || (item.isGoogleWorkspace && exportAs === 'pdf')) {
    const name = item.name.toLowerCase().endsWith('.pdf') ? item.name : `${item.name}.pdf`
    return { name, mime: 'application/pdf', bytes: makeDemoPdf(item.name) }
  }
  if (item.mimeType === GSHEET_MIME) {
    const csv = `Item,Q3,Q4\n${item.name},12000,15500\n`
    return { name: `${item.name}.csv`, mime: 'text/csv', bytes: new TextEncoder().encode(csv) }
  }
  const md = `# ${item.name}\n\nImported from Google Drive.\n`
  return { name: `${item.name}.md`, mime: 'text/markdown', bytes: new TextEncoder().encode(md) }
}

/** MSW handlers for `/api/google-drive/*` in demo mode and web tests. */
export function googleDriveHandlers(
  files: FakeFiles,
  principal: (request: Request) => FakeUser | Response,
  latencyMs = 0,
): AnyHandler[] {
  const wait = () => (latencyMs ? delay(latencyMs) : Promise.resolve())

  return [
    http.get('/api/google-drive/status', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json({ connected: true, reason: 'ok' })
    }),

    http.get('/api/google-drive/files', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const url = new URL(request.url)
      const view = url.searchParams.get('view') ?? 'my-drive'
      const folderId = url.searchParams.get('folderId')
      const driveId = url.searchParams.get('driveId')
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
      const filter = (url.searchParams.get('filter') ?? 'all') as GoogleDriveFilter

      if (view === 'shared-drives' && !driveId && !q) {
        return HttpResponse.json({ files: [], drives: DEMO_DRIVES, nextPageToken: null })
      }

      let list = DEMO_ITEMS.filter((item) => matchesFilter(item, filter))
      if (q) {
        list = list.filter((i) => !i.isFolder && i.name.toLowerCase().includes(q))
      } else if (view === 'recent') {
        list = list.filter((i) => !i.isFolder)
      } else if (view === 'shared') {
        list = folderId
          ? list.filter((i) => i.parent === folderId)
          : list.filter((i) => i.sharedWithMe)
      } else if (view === 'shared-drives' && driveId) {
        const parent = folderId || driveId
        list = list.filter((i) => i.driveId === driveId && i.parent === parent)
      } else {
        const parent = folderId || 'root'
        list = list.filter((i) => i.parent === parent)
      }

      return HttpResponse.json({
        files: list.map(({ parent: _p, sharedWithMe: _s, driveId: _d, ...rest }) => rest),
        nextPageToken: null,
      })
    }),

    http.post('/api/google-drive/import', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const body = (await request.json()) as {
        fileIds: string[]
        space: string
        folder?: string
        exportAs?: GoogleDriveExportAs
      }
      const imported = []
      const errors: Array<{ fileId: string; message: string }> = []
      for (const fileId of body.fileIds) {
        const item = DEMO_ITEMS.find((i) => i.id === fileId)
        if (!item || item.isFolder) {
          errors.push({ fileId, message: 'File not found in Google Drive.' })
          continue
        }
        const payload = exportPayload(item, body.exportAs ?? 'office')
        const stored = files.add({
          space: body.space,
          folder: body.folder ?? '',
          name: payload.name,
          mime: payload.mime,
          bytes: payload.bytes,
          by: user.email,
        })
        imported.push(files.view(stored))
      }
      return HttpResponse.json({ files: imported, errors })
    }),

    http.post('/api/google-drive/download', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const body = (await request.json()) as { fileId: string; exportAs?: GoogleDriveExportAs }
      const item = DEMO_ITEMS.find((i) => i.id === body.fileId)
      if (!item || item.isFolder) {
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'File not found in Google Drive.' } },
          { status: 404 },
        )
      }
      const payload = exportPayload(item, body.exportAs ?? 'office')
      return new HttpResponse(new Uint8Array(payload.bytes), {
        status: 200,
        headers: {
          'Content-Type': payload.mime,
          'X-File-Name': encodeURIComponent(payload.name),
        },
      })
    }),
  ]
}
