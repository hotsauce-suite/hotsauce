import { MAX_INVITATION_IMAGE_BYTES } from '@hotsauce/format'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invitationImage } from './invitationImage'

// Minimal valid magic-header base64 payloads (>= 20 base64 chars).
const VALID_WEBP = `data:image/webp;base64,${btoa('RIFF\x24\x00\x00\x00WEBP\x00\x00\x00\x00\x00\x00\x00\x00')}`
const VALID_JPEG = `data:image/jpeg;base64,${btoa('\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01')}`
const OVERSIZED_PNG = `data:image/png;base64,${btoa('\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR')}${'A'.repeat(MAX_INVITATION_IMAGE_BYTES * 2)}`
const VALID_GIF_BYTES = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x2c, 0, 0,
  0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b,
])

describe('invitationImage', () => {
  const origBitmap = globalThis.createImageBitmap

  afterEach(() => {
    vi.restoreAllMocks()
    globalThis.createImageBitmap = origBitmap
  })

  function stubBitmap(width = 2400, height = 1600) {
    const close = vi.fn()
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({ width, height, close })
    return { close }
  }

  it('falls back to JPEG when Safari silently returns PNG for canvas.toDataURL("image/webp")', async () => {
    const { close } = stubBitmap()
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn(), fillRect: vi.fn() })),
      toDataURL: vi.fn((type: string) => (type === 'image/webp' ? OVERSIZED_PNG : VALID_JPEG)),
    }
    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas'
        ? (fakeCanvas as unknown as HTMLCanvasElement)
        : origCreate(tag)) as typeof document.createElement)

    const file = new File([new Uint8Array(100)], 'photo.jpg', { type: 'image/jpeg' })
    const out = await invitationImage(file)
    expect(out).toBe(VALID_JPEG)
    expect(fakeCanvas.toDataURL).toHaveBeenCalledWith('image/webp', 0.88)
    expect(fakeCanvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.88)
    expect(close).toHaveBeenCalledOnce()
  })

  it('puts a see-through photo on white before the JPEG fallback, so it never turns black', async () => {
    stubBitmap(800, 600)
    const canvases: { ops: string[]; toDataURL: ReturnType<typeof vi.fn> }[] = []
    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag !== 'canvas') return origCreate(tag)
      const ops: string[] = []
      const context = {
        set fillStyle(value: string) {
          ops.push(`fill ${value}`)
        },
        fillRect: vi.fn(() => ops.push('fillRect')),
        drawImage: vi.fn(() => ops.push('draw')),
      }
      const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => context),
        toDataURL: vi.fn((type: string) => (type === 'image/webp' ? OVERSIZED_PNG : VALID_JPEG)),
      }
      canvases.push({ ops, toDataURL: canvas.toDataURL })
      return canvas as unknown as HTMLCanvasElement
    }) as typeof document.createElement)

    const file = new File([new Uint8Array(100)], 'logo.png', { type: 'image/png' })
    expect(await invitationImage(file)).toBe(VALID_JPEG)
    const jpegCanvas = canvases.find((c) =>
      c.toDataURL.mock.calls.some(([type]) => type === 'image/jpeg'),
    )
    expect(jpegCanvas?.ops).toEqual(['fill #fff', 'fillRect', 'draw'])
  })

  it('prefers WebP when supported and within the 3 MB budget', async () => {
    const { close } = stubBitmap(800, 600)
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn(), fillRect: vi.fn() })),
      toDataURL: vi.fn(() => VALID_WEBP),
    }
    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas'
        ? (fakeCanvas as unknown as HTMLCanvasElement)
        : origCreate(tag)) as typeof document.createElement)

    const file = new File([new Uint8Array(100)], 'photo.png', { type: 'image/png' })
    expect(await invitationImage(file)).toBe(VALID_WEBP)
    expect(close).toHaveBeenCalledOnce()
  })

  it('preserves GIF bytes intact and rejects unsupported types or GIFs over 3 MB', async () => {
    const { close } = stubBitmap(1, 1)
    const gifFile = new File([VALID_GIF_BYTES], 'party.gif', { type: 'image/gif' })
    const out = await invitationImage(gifFile)
    expect(out.startsWith('data:image/gif;base64,')).toBe(true)
    expect(close).toHaveBeenCalledOnce()

    await expect(
      invitationImage(new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })),
    ).rejects.toThrow(/JPEG, PNG, WebP or GIF/)
    await expect(
      invitationImage(
        new File([new Uint8Array(MAX_INVITATION_IMAGE_BYTES + 1)], 'big.gif', {
          type: 'image/gif',
        }),
      ),
    ).rejects.toThrow(/3 MB/)
  })
})
