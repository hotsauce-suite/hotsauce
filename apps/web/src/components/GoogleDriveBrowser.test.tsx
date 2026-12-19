import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { googleDriveApi } from '../api/googleDrive'
import { GoogleDriveBrowser } from './GoogleDriveBrowser'

vi.mock('../auth/AuthContext', () => ({
  useAuthState: () => ({ mode: 'dev', offline: false }),
}))

describe('GoogleDriveBrowser', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('browses My Drive, enters a folder, toggles PDF export, and calls onSelect', async () => {
    vi.spyOn(googleDriveApi, 'status').mockResolvedValue({ connected: true, reason: 'ok' })
    const listSpy = vi.spyOn(googleDriveApi, 'list').mockImplementation(async (opts) => {
      if (opts.folderId === 'folder-1') {
        return {
          files: [
            {
              id: 'doc-1',
              name: 'Proposal',
              mimeType: 'application/vnd.google-apps.document',
              isFolder: false,
              isGoogleWorkspace: true,
              size: null,
              modifiedTime: '2026-12-18T10:00:00Z',
              iconKind: 'doc',
            },
          ],
          nextPageToken: null,
        }
      }
      return {
        files: [
          {
            id: 'folder-1',
            name: 'Client Docs',
            mimeType: 'application/vnd.google-apps.folder',
            isFolder: true,
            isGoogleWorkspace: false,
            size: null,
            modifiedTime: '2026-12-18T10:00:00Z',
            iconKind: 'folder',
          },
        ],
        nextPageToken: null,
      }
    })

    const onSelect = vi.fn()
    render(
      <GoogleDriveBrowser multiple showExportToggle defaultExportAs="office" onSelect={onSelect} />,
    )

    const folderBtn = await screen.findByRole('button', { name: 'Client Docs' })
    fireEvent.click(folderBtn)

    const docBtn = await screen.findByRole('button', { name: /Proposal/ })
    fireEvent.click(docBtn)

    const pdfToggle = screen.getByLabelText(/Import Google Docs, Sheets/)
    fireEvent.click(pdfToggle)

    fireEvent.click(screen.getByTestId('google-drive-import-submit'))
    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledWith(
        [expect.objectContaining({ id: 'doc-1', name: 'Proposal' })],
        'pdf',
      )
    })
    expect(listSpy).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'folder-1' }))
  })

  it('shows admin hint when Google Drive API is disabled', async () => {
    vi.spyOn(googleDriveApi, 'status').mockResolvedValue({
      connected: false,
      reason: 'api_disabled',
      message: 'The Google Drive API is disabled.',
    })
    render(<GoogleDriveBrowser onSelect={vi.fn()} />)
    expect(await screen.findByText(/Google Drive API is disabled/)).toBeTruthy()
    expect(screen.getByText(/Google Cloud Console/)).toBeTruthy()
  })
})
