// Image preparation: decode, optional crop, downscale, JPEG encode.
import { LIMITS } from './config.ts'
import { t } from './i18n.ts'

export interface Crop { x: number; y: number; w: number; h: number } // fractions 0..1

export async function toSearchJpeg(blob: Blob, crop?: Crop | null): Promise<Blob> {
  if (!blob.size || (blob.type && !blob.type.startsWith('image/'))) throw new Error(t('error.notImage'))
  if (blob.size > LIMITS.maxImageBytes) throw new Error(t('error.imageTooBig'))
  const image = await createImageBitmap(blob)
  try {
    if (image.width * image.height > LIMITS.maxPixels) throw new Error(t('error.imagePixels'))
    const sx = Math.floor((crop?.x ?? 0) * image.width)
    const sy = Math.floor((crop?.y ?? 0) * image.height)
    const sw = Math.max(1, Math.floor((crop?.w ?? 1) * image.width))
    const sh = Math.max(1, Math.floor((crop?.h ?? 1) * image.height))
    const scale = Math.min(1, LIMITS.uploadLongEdge / Math.max(sw, sh))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(sw * scale))
    canvas.height = Math.max(1, Math.round(sh * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
    const jpeg = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', LIMITS.jpegQuality))
    if (!jpeg) throw new Error(t('error.imageConvert'))
    return jpeg
  } finally {
    image.close()
  }
}
