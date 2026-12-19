import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { mockApi } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'

describe('Files — Transcribe as meeting note', () => {
  it('shows Transcribe as meeting note on supported audio/video files and creates a meeting note without altering the file', async () => {
    const api = mockApi()
    const audioId = '01J1234567890ABCDEFGHJKMNP'
    api.files.files.set(api.files.key('team', audioId), {
      id: audioId,
      space: 'team',
      name: 'Customer_Call.m4a',
      folder: '',
      mime: 'audio/mp4',
      sha256: 'abc123',
      createdAt: '2026-12-18T12:00:00Z',
      createdBy: 'Ada Lovelace',
      updatedAt: '2026-12-18T12:00:00Z',
      shareToken: null,
      blobOid: 'blob1',
      bytes: new Uint8Array([1, 2, 3, 4]),
      text: '',
    })

    const { router } = renderApp('/files')
    expect(await screen.findByText('Customer_Call.m4a')).toBeInTheDocument()

    // Open the row ⋯ menu for the audio file.
    const menuBtn = screen.getByRole('button', { name: 'More for Customer_Call.m4a' })
    await userEvent.click(menuBtn)

    const transcribeItem = await screen.findByTestId('files-transcribe-meeting')
    expect(transcribeItem).toHaveTextContent('Transcribe as meeting note')
    await userEvent.click(transcribeItem)

    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(
        /^\/meetings\/team\/meetings\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-customer-call\.md$/,
      ),
    )
    expect(router.state.location.state).toEqual({ enhance: true })
    const notePath = router.state.location.pathname.replace(/^\/meetings\/team\//, '')
    const transcriptPath = notePath.replace(/\.md$/, '.transcript.md')
    expect(api.repo.space('team').files.get(notePath)).toContain('title: Customer Call')
    expect(api.repo.space('team').files.get(transcriptPath)).toContain('**Speaker 1:**')

    // Original file in Files is completely untouched.
    expect(api.files.files.get(api.files.key('team', audioId))?.name).toBe('Customer_Call.m4a')
  })

  it('hides Transcribe as meeting note for non-audio/video files', async () => {
    const api = mockApi()
    const docId = '01J1234567890ABCDEFGHJKMNQ'
    api.files.files.set(api.files.key('team', docId), {
      id: docId,
      space: 'team',
      name: 'Notes.txt',
      folder: '',
      mime: 'text/plain',
      sha256: 'def456',
      createdAt: '2026-12-18T12:00:00Z',
      createdBy: 'Ada Lovelace',
      updatedAt: '2026-12-18T12:00:00Z',
      shareToken: null,
      blobOid: 'blob2',
      bytes: new Uint8Array([65, 66]),
      text: 'AB',
    })

    renderApp('/files')
    expect(await screen.findByText('Notes.txt')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'More for Notes.txt' }))
    expect(screen.queryByTestId('files-transcribe-meeting')).toBeNull()
  })
})
