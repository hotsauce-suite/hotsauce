import { readFileSync } from 'node:fs'
import path from 'node:path'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { type DriveFile, filesApi, uploadFile } from '../../api/files'
import {
  inspectPdf,
  loadPdfToolsWasm,
  PdfPasswordRequiredError,
  protectPdf,
  unlockPdf,
} from '../../lib/pdf/pdfToolsWasm'
import { PdfTools } from './PdfTools'

// Exercise the actual encryption at the upload boundary. Only the server and the canvas are fakes.
vi.mock('../../api/files', () => ({
  filesApi: { pdf: vi.fn() },
  uploadFile: vi.fn(),
  formatBytes: () => '',
}))
vi.mock('../../lib/pdf/render', () => ({
  openView: async (bytes: Uint8Array) => ({
    numPages: (await PDFDocument.load(bytes)).getPageCount(),
    destroy: async () => {},
  }),
  drawPage: async () => ({ toDataURL: () => '' }),
}))

function file(id: string, name = id): DriveFile {
  return {
    id,
    name: `${name}.pdf`,
    mime: 'application/pdf',
    space: 'team',
    folder: 'Reports',
  } as DriveFile
}

const samples = new Map<string, Uint8Array>()
beforeAll(async () => {
  await loadPdfToolsWasm(
    readFileSync(path.join(import.meta.dirname, '../../lib/pdf/pdf-tools.wasm')),
  )
  for (const [id, width, password] of [
    ['A', 100, ''],
    ['B', 200, 'first'],
    ['C', 300, ''],
    ['D', 400, 'second'],
    ['E', 500, 'first'],
  ] as const) {
    const doc = await PDFDocument.create()
    doc.addPage([width, 500])
    if (id === 'E') doc.addPage([600, 500])
    doc.setAuthor('Private author')
    const bytes = await doc.save()
    samples.set(id, password ? await protectPdf(bytes, { userPassword: password }) : bytes)
  }
})
beforeEach(() => {
  vi.mocked(filesApi.pdf).mockImplementation(async (_space, id) => {
    const sample = samples.get(id)
    if (!sample) throw new Error('Missing PDF')
    return new Uint8Array(sample)
  })
  vi.mocked(uploadFile).mockReset().mockResolvedValue(file('saved'))
})
async function savedBytes(index = 0) {
  await screen.findByTestId('pdf-tools-saved')
  const call = vi.mocked(uploadFile).mock.calls[index]
  if (!call) throw new Error('No upload')
  expect(call[1]).toEqual({ space: 'team', folder: 'Reports' })
  return new Uint8Array(await call[0].arrayBuffer())
}

async function unlock(user: ReturnType<typeof userEvent.setup>, password: string) {
  await user.type(await screen.findByTestId('pdf-unlock-input'), password)
  await user.click(screen.getByTestId('pdf-unlock-submit'))
}

it('keeps each metadata output locked and uses the stripped bytes for a new password', async () => {
  const user = userEvent.setup()
  render(<PdfTools file={file('B')} initialTab="security" onOpen={vi.fn()} onClose={vi.fn()} />)
  await unlock(user, 'first')
  await screen.findByTestId('pdf-info-xmp')
  await user.type(screen.getByTestId('pdf-meta-title'), 'Revised')
  await user.click(screen.getByTestId('pdf-metadata-save'))
  const edited = await savedBytes()
  await expect(inspectPdf(edited)).rejects.toThrow(PdfPasswordRequiredError)
  expect((await inspectPdf(edited, 'first')).metadata.title).toBe('Revised')
  await waitFor(() => expect(screen.getByTestId('pdf-metadata-strip')).toBeEnabled())
  await user.click(screen.getByTestId('pdf-metadata-strip'))
  const clean = await savedBytes(1)
  await expect(inspectPdf(clean)).rejects.toThrow(PdfPasswordRequiredError)
  expect((await inspectPdf(clean, 'first')).hasInfo).toBe(false)
  await user.type(screen.getByTestId('pdf-protect-password'), 'replacement')
  await user.type(screen.getByTestId('pdf-protect-confirm'), 'replacement')
  await user.click(screen.getByTestId('pdf-protect-save'))
  const relocked = await savedBytes(2)
  expect((await inspectPdf(relocked, 'replacement')).metadata.author).toBe('')
  expect(uploadFile).toHaveBeenCalledTimes(3)
})

it('an unlocked copy is an explicit action with the destination shown', async () => {
  const user = userEvent.setup()
  render(<PdfTools file={file('B')} onOpen={vi.fn()} onClose={vi.fn()} />)
  await unlock(user, 'first')
  expect(await screen.findByTestId('pdf-unlocked-banner')).toHaveTextContent('Team files / Reports')
  expect(uploadFile).not.toHaveBeenCalled()
  await user.click(screen.getByTestId('pdf-save-unlocked'))
  expect((await inspectPdf(await savedBytes())).encrypted).toBe(false)
})

it('keeps an encrypted addition in order with its bookmark and protects the combined PDF', async () => {
  const user = userEvent.setup()
  render(
    <PdfTools
      file={file('A')}
      withFiles={[file('B'), file('C')]}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  await unlock(user, 'first')
  expect(await screen.findByTestId('pdf-unlocked-banner')).toHaveTextContent('password for B.pdf')
  expect(screen.queryByTestId('pdf-save-unlocked')).not.toBeInTheDocument()
  await user.click(await screen.findByTestId('pdf-pages-save'))
  const combined = await savedBytes()
  await expect(inspectPdf(combined)).rejects.toThrow(PdfPasswordRequiredError)
  const pdf = await PDFDocument.load(await unlockPdf(combined, 'first'))
  expect(pdf.getPages().map((p) => p.getWidth())).toEqual([100, 200, 300])
  const outlines = pdf.catalog.lookup(PDFName.of('Outlines'), PDFDict)
  let bookmark = outlines.lookup(PDFName.of('First'), PDFDict)
  for (const [index, title] of ['A', 'B', 'C'].entries()) {
    if (index) bookmark = bookmark.lookup(PDFName.of('Next'), PDFDict)
    expect(bookmark.lookup(PDFName.of('Title'), PDFString, PDFHexString).decodeText()).toBe(title)
    expect(bookmark.lookup(PDFName.of('Dest'), PDFArray).get(0)).toEqual(pdf.getPage(index).ref)
  }
})

it.each(['cancel', 'unlock'])(
  'resets the next prompt even with identical names after %s',
  async (action) => {
    const user = userEvent.setup()
    render(
      <PdfTools
        file={file('A')}
        withFiles={[file('B', 'same'), file('D', 'same')]}
        onOpen={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    const input = await screen.findByTestId('pdf-unlock-input')
    await user.type(input, 'first')
    await user.click(
      action === 'cancel' ? screen.getByText('Cancel') : screen.getByTestId('pdf-unlock-submit'),
    )
    await waitFor(() => expect(screen.getByTestId('pdf-unlock-input')).toHaveValue(''))
    expect(screen.getByTestId('pdf-unlock-input')).toHaveFocus()
    await unlock(user, 'second')
    const pages = await screen.findByTestId('pdf-pages-save')
    if (action === 'cancel') {
      await user.click(pages)
      const doc = await PDFDocument.load(await unlockPdf(await savedBytes(), 'second'))
      expect(doc.getPages().map((p) => p.getWidth())).toEqual([100, 400])
      return
    }
    await user.click(pages)
    await screen.findByTestId('pdf-output-password')
    expect(uploadFile).not.toHaveBeenCalled()
    await user.click(screen.getByText('Cancel'))
    await waitFor(() => expect(pages).toBeEnabled())
    expect(uploadFile).not.toHaveBeenCalled()
    await user.click(pages)
    await user.type(await screen.findByTestId('pdf-output-password'), 'new')
    await user.type(screen.getByTestId('pdf-output-confirm'), 'new')
    await user.click(screen.getByTestId('pdf-output-save'))
    const doc = await PDFDocument.load(await unlockPdf(await savedBytes(), 'new'))
    expect(doc.getPages().map((p) => p.getWidth())).toEqual([100, 200, 400])
  },
)

it('protects every part of a split PDF before upload', async () => {
  const user = userEvent.setup()
  render(<PdfTools file={file('E')} initialTab="split" onOpen={vi.fn()} onClose={vi.fn()} />)
  await unlock(user, 'first')
  await user.click(await screen.findByTestId('pdf-split-each'))
  await user.click(screen.getByTestId('pdf-split-save'))
  for (const [index, width] of [500, 600].entries()) {
    const bytes = await savedBytes(index)
    await expect(inspectPdf(bytes)).rejects.toThrow(PdfPasswordRequiredError)
    const doc = await PDFDocument.load(await unlockPdf(bytes, 'first'))
    expect(doc.getPages().map((page) => page.getWidth())).toEqual([width])
  }
  expect(uploadFile).toHaveBeenCalledTimes(2)
})

it('does not upload a plaintext fallback if protection fails', async () => {
  const user = userEvent.setup()
  render(<PdfTools file={file('B')} onOpen={vi.fn()} onClose={vi.fn()} />)
  await unlock(user, 'first')
  const security = await import('../../lib/pdf/pdfToolsWasm')
  const protect = vi
    .spyOn(security, 'protectPdf')
    .mockRejectedValueOnce(new Error('Cannot encrypt'))
  try {
    await user.click(await screen.findByTestId('pdf-pages-save'))
    expect(await screen.findByTestId('pdf-tools-error')).toHaveTextContent('Cannot encrypt')
    expect(uploadFile).not.toHaveBeenCalled()
  } finally {
    protect.mockRestore()
  }
})
