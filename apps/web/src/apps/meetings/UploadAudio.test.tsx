import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { meetingsApi } from '../../api/meetings'
import { SessionProvider } from '../../state/session'
import UploadAudio from './UploadAudio'

const MB = 1024 * 1024

function recording(sizeMb: number): File {
  const file = new File(['audio'], 'standup.m4a', { type: 'audio/mp4' })
  Object.defineProperty(file, 'size', { value: sizeMb * MB })
  return file
}

function stubUpload(keepAudio: { available: boolean; byDefault: boolean }) {
  vi.spyOn(meetingsApi, 'settings').mockResolvedValue({
    keepAudio,
  } as Awaited<ReturnType<typeof meetingsApi.settings>>)
  const start = vi
    .spyOn(meetingsApi, 'startUpload')
    .mockResolvedValue({ id: 'up1', chunkSize: 1024 * MB })
  vi.spyOn(meetingsApi, 'uploadChunk').mockResolvedValue(undefined)
  vi.spyOn(meetingsApi, 'completeUpload').mockResolvedValue({
    space: 'alice',
    path: 'meetings/standup.md',
  } as Awaited<ReturnType<typeof meetingsApi.completeUpload>>)
  return start
}

async function upload(file: File) {
  const shell = { compact: false, openDrawer() {}, openSearch() {}, openShortcuts() {} }
  const router = createMemoryRouter(
    [
      {
        element: (
          <SessionProvider>
            <Outlet context={shell} />
          </SessionProvider>
        ),
        children: [
          { path: '/meetings/upload', element: <UploadAudio /> },
          { path: '/meetings/:space/*', element: <p>Opened</p> },
        ],
      },
    ],
    { initialEntries: ['/meetings/upload'] },
  )
  render(<RouterProvider router={router} />)
  fireEvent.change(await screen.findByTestId('upload-audio-input'), { target: { files: [file] } })
}

describe('Upload audio page', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keeps the audio only when keeping it is the workspace default', async () => {
    const start = stubUpload({ available: true, byDefault: false })
    await upload(recording(5))
    fireEvent.click(await screen.findByTestId('upload-audio-submit'))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]?.[0]).toMatchObject({ keepAudio: false })
  })

  it('keeps the audio when the member ticks Keep audio', async () => {
    const start = stubUpload({ available: true, byDefault: false })
    await upload(recording(5))
    const box = await screen.findByTestId('upload-audio-keep-audio')
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    fireEvent.click(screen.getByTestId('upload-audio-submit'))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]?.[0]).toMatchObject({ keepAudio: true })
  })

  it('offers no Keep audio box, and keeps nothing, when the workspace can’t keep audio', async () => {
    const start = stubUpload({ available: false, byDefault: true })
    await upload(recording(5))
    fireEvent.click(await screen.findByTestId('upload-audio-submit'))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(screen.queryByTestId('upload-audio-keep-audio')).toBeNull()
    expect(start.mock.calls[0]?.[0]).toMatchObject({ keepAudio: false })
  })

  it('keeps the audio when the workspace keeps it by default', async () => {
    const start = stubUpload({ available: true, byDefault: true })
    await upload(recording(5))
    fireEvent.click(await screen.findByTestId('upload-audio-submit'))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]?.[0]).toMatchObject({ keepAudio: true })
  })

  it('takes files up to the server’s 500 MB limit and refuses bigger ones', async () => {
    stubUpload({ available: false, byDefault: false })
    await upload(recording(300))
    expect(await screen.findByTestId('upload-audio-filename')).toHaveTextContent('standup.m4a')
    fireEvent.change(screen.getByTestId('upload-audio-input'), {
      target: { files: [recording(501)] },
    })
    expect(await screen.findByText(/larger than 500 MB/)).toBeInTheDocument()
  })
})
