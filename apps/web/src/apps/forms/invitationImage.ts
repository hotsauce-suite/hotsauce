import { InvitationImage, MAX_INVITATION_IMAGE_BYTES } from '@hotsauce/format'

const PHOTO_ATTEMPTS: readonly { maxDim: number; quality: number }[] = [
  { maxDim: 1600, quality: 0.88 },
  { maxDim: 1600, quality: 0.78 },
  { maxDim: 1200, quality: 0.72 },
  { maxDim: 1200, quality: 0.6 },
]

function renderCanvas(bitmap: ImageBitmap, maxDim: number): HTMLCanvasElement {
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Couldn’t prepare that photo. Try another image.')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas
}

// JPEG has no transparency: a see-through photo would turn black, so it goes on white first.
function onWhite(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = source.width
  canvas.height = source.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Couldn’t prepare that photo. Try another image.')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(source, 0, 0)
  return canvas
}

// Re-encode photos locally to bound their dimensions and leave camera metadata out of public
// invitations. Keep GIF bytes intact so animation survives a save.
export async function invitationImage(file: File): Promise<string> {
  const gif = file.type === 'image/gif'
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG, WebP or GIF.')
  }
  if (file.size > (gif ? MAX_INVITATION_IMAGE_BYTES : 20 * 1024 * 1024)) {
    throw new Error(gif ? 'Choose a GIF up to 3 MB.' : 'Choose a photo up to 20 MB.')
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Couldn’t open that image. Try another file.')
  })
  try {
    if (gif) {
      const src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('Couldn’t read this GIF.'))
        reader.readAsDataURL(file)
      })
      if (!InvitationImage.safeParse(src).success) {
        throw new Error('Couldn’t use that image. Try a smaller photo or a GIF up to 3 MB.')
      }
      return src
    }

    // Prefer WebP where supported; browsers like Safari silently fall back to PNG for image/webp,
    // which can easily exceed 3 MB on photos. Step down via JPEG if WebP is unavailable or too big.
    let lastMaxDim = 0
    let canvas: HTMLCanvasElement | null = null
    let flat: HTMLCanvasElement | null = null
    for (const { maxDim, quality } of PHOTO_ATTEMPTS) {
      if (!canvas || maxDim !== lastMaxDim) {
        canvas = renderCanvas(bitmap, maxDim)
        flat = null
        lastMaxDim = maxDim
      }
      const webp = canvas.toDataURL('image/webp', quality)
      if (webp.startsWith('data:image/webp;') && InvitationImage.safeParse(webp).success) {
        return webp
      }
      flat ??= onWhite(canvas)
      const jpeg = flat.toDataURL('image/jpeg', quality)
      if (InvitationImage.safeParse(jpeg).success) {
        return jpeg
      }
    }
    throw new Error('Couldn’t use that image. Try a smaller photo or a GIF up to 3 MB.')
  } finally {
    bitmap.close()
  }
}
