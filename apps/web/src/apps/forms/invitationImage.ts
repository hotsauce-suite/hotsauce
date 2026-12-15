import { InvitationImage, MAX_INVITATION_IMAGE_BYTES } from '@hotsauce/format'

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
    let src: string
    if (gif) {
      src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('Couldn’t read this GIF.'))
        reader.readAsDataURL(file)
      })
    } else {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Couldn’t prepare that photo. Try another image.')
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      src = canvas.toDataURL('image/webp', 0.88)
    }
    if (!InvitationImage.safeParse(src).success) {
      throw new Error('Couldn’t use that image. Try a smaller photo or a GIF up to 3 MB.')
    }
    return src
  } finally {
    bitmap.close()
  }
}
