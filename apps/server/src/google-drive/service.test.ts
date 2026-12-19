import { describe, expect, it } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { FakeGoogleDrive, GOOGLE_DRIVE_SCOPE, GoogleDrive } from './index.js'

const ALICE: Principal = {
  userId: 'user_alice',
  email: 'alice@example.test',
  name: 'Alice',
  handle: 'alice',
  isAdmin: false,
}

describe('GoogleDrive', () => {
  it('reports connection status from the Google grant and scopes', async () => {
    const noGoogle = new GoogleDrive({ googleGrant: async () => null })
    expect(await noGoogle.status(ALICE)).toMatchObject({ connected: false, reason: 'no_google' })

    const missingScope = new GoogleDrive({
      googleGrant: async () => ({
        token: 'tok',
        scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
      }),
    })
    expect(await missingScope.status(ALICE)).toMatchObject({
      connected: false,
      reason: 'missing_scope',
    })

    const connected = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_DRIVE_SCOPE] }),
    })
    expect(await connected.status(ALICE)).toEqual({ connected: true, reason: 'ok' })

    const unknownScopes = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: null }),
    })
    expect(await unknownScopes.status(ALICE)).toEqual({ connected: true, reason: 'ok' })
  })

  it('lists My Drive, folders, Recent, Shared with me, Shared drives, and search', async () => {
    const fake = new FakeGoogleDrive()
    const drive = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_DRIVE_SCOPE] }),
      fetch: fake.fetch,
    })

    const root = await drive.list(ALICE, { view: 'my-drive' })
    expect(root.files[0]).toMatchObject({
      id: 'folder-client',
      name: 'Client Docs',
      isFolder: true,
    })
    expect(root.files.some((f) => f.id === 'gd-nda-pdf')).toBe(true)

    const inside = await drive.list(ALICE, { view: 'my-drive', folderId: 'folder-client' })
    expect(inside.files.map((f) => f.name)).toContain('MSA Agreement.pdf')
    expect(inside.files.map((f) => f.name)).toContain('Onboarding Checklist')

    const shared = await drive.list(ALICE, { view: 'shared' })
    expect(shared.files.map((f) => f.name)).toEqual(['Design Review Deck.pdf'])

    const drives = await drive.list(ALICE, { view: 'shared-drives' })
    expect(drives.drives).toEqual([{ id: 'sd-company', name: 'Company Shared Drive' }])

    const inDrive = await drive.list(ALICE, { view: 'shared-drives', driveId: 'sd-company' })
    expect(inDrive.files.map((f) => f.name)).toEqual(['Employee Handbook.pdf'])

    const search = await drive.list(ALICE, { q: 'Budget' })
    expect(search.files.map((f) => f.name)).toEqual(['2026 Budget Forecast'])
  })

  it('filters by app file-type presets while keeping folders browsable', async () => {
    const fake = new FakeGoogleDrive()
    const drive = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_DRIVE_SCOPE] }),
      fetch: fake.fetch,
    })

    const pdfs = await drive.list(ALICE, { view: 'my-drive', filter: 'pdf' })
    expect(pdfs.files.some((f) => f.isFolder)).toBe(true)
    expect(pdfs.files.some((f) => f.id === 'gd-nda-pdf')).toBe(true)
    expect(pdfs.files.some((f) => f.id === 'gd-pitch-slides')).toBe(true)
    expect(pdfs.files.some((f) => f.id === 'gd-budget-sheet')).toBe(false)
    expect(pdfs.files.some((f) => f.id === 'gd-interview-wav')).toBe(false)

    const tables = await drive.list(ALICE, { view: 'my-drive', filter: 'tables' })
    expect(tables.files.filter((f) => !f.isFolder).map((f) => f.id)).toEqual(['gd-budget-sheet'])

    const audio = await drive.list(ALICE, { view: 'my-drive', filter: 'audio-video' })
    expect(audio.files.filter((f) => !f.isFolder).map((f) => f.id)).toEqual(['gd-interview-wav'])
  })

  it('downloads regular files and exports native Google Workspace files as Office or PDF', async () => {
    const fake = new FakeGoogleDrive()
    const drive = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_DRIVE_SCOPE] }),
      fetch: fake.fetch,
    })

    const pdf = await drive.download(ALICE, { fileId: 'gd-nda-pdf' })
    expect(pdf.name).toBe('Vendor NDA.pdf')
    expect(pdf.mime).toBe('application/pdf')
    expect(new TextDecoder().decode(pdf.bytes.slice(0, 5))).toBe('%PDF-')

    const docAsOffice = await drive.download(ALICE, {
      fileId: 'gd-proposal-doc',
      exportAs: 'office',
    })
    expect(docAsOffice.name).toBe('Partnership Proposal.docx')
    expect(docAsOffice.mime).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    expect(docAsOffice.bytes[0]).toBe(0x50) // PK zip header

    const docAsPdf = await drive.download(ALICE, { fileId: 'gd-proposal-doc', exportAs: 'pdf' })
    expect(docAsPdf.name).toBe('Partnership Proposal.pdf')
    expect(docAsPdf.mime).toBe('application/pdf')
    expect(new TextDecoder().decode(docAsPdf.bytes.slice(0, 5))).toBe('%PDF-')

    const sheet = await drive.download(ALICE, { fileId: 'gd-budget-sheet', exportAs: 'office' })
    expect(sheet.name).toBe('2026 Budget Forecast.xlsx')
    expect(sheet.bytes[0]).toBe(0x50)
  })

  it('rejects folders, oversized files, and maps Google API errors cleanly', async () => {
    const fake = new FakeGoogleDrive()
    const drive = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_DRIVE_SCOPE] }),
      fetch: fake.fetch,
    })

    await expect(drive.download(ALICE, { fileId: 'folder-client' })).rejects.toMatchObject({
      code: 'bad_request',
    })
    await expect(
      drive.download(ALICE, { fileId: 'gd-nda-pdf', maxBytes: 100 }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      status: 413,
    })

    const apiDisabled = new GoogleDrive({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_DRIVE_SCOPE] }),
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              message:
                'Google Drive API has not been used in project 123 before or it is disabled.',
              errors: [{ reason: 'accessNotConfigured' }],
            },
          }),
          { status: 403 },
        ),
    })
    try {
      await apiDisabled.list(ALICE)
      expect.unreachable('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(HotsauceError)
      expect((err as HotsauceError).details).toEqual({ code: 'api_disabled' })
    }
  })
})
