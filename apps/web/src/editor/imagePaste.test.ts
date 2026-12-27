import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import { imageUpload } from './imagePaste'

function pasteInto(view: EditorView, files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files } })
  view.contentDOM.dispatchEvent(event)
}

const png = (name: string) => new File(['x'], name, { type: 'image/png' })

function editor(opts: Parameters<typeof imageUpload>[0]) {
  return new EditorView({
    state: EditorState.create({ doc: '', extensions: [imageUpload(opts)] }),
    parent: document.body,
  })
}

describe('pasting images', () => {
  it('uploads several pasted images together and links each in order', async () => {
    const upload = vi.fn(async () => 'one-by-one.png')
    const uploadMany = vi.fn(async (files: File[]) => files.map((f) => `assets/${f.name}`))
    const view = editor({ upload, uploadMany, onError: vi.fn() })
    pasteInto(view, [png('a.png'), png('b.png'), png('c.png')])
    await vi.waitFor(() => expect(view.state.doc.toString()).not.toContain('Uploading'))
    expect(uploadMany).toHaveBeenCalledTimes(1)
    expect(upload).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toBe('![a](assets/a.png)![b](assets/b.png)![c](assets/c.png)')
    view.destroy()
  })

  it('uploads one pasted image on its own', async () => {
    const upload = vi.fn(async () => 'assets/solo.png')
    const uploadMany = vi.fn(async () => [])
    const view = editor({ upload, uploadMany, onError: vi.fn() })
    pasteInto(view, [png('solo.png')])
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('![solo](assets/solo.png)'))
    expect(uploadMany).not.toHaveBeenCalled()
    view.destroy()
  })

  it('takes the placeholders out and says so when the upload fails', async () => {
    const onError = vi.fn()
    const view = editor({
      upload: vi.fn(),
      uploadMany: async () => {
        throw new Error('Request body is too large')
      },
      onError,
    })
    pasteInto(view, [png('a.png'), png('b.png')])
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('Request body is too large'))
    expect(view.state.doc.toString()).toBe('')
    view.destroy()
  })
})
