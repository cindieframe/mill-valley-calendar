// Shrink a picture in the browser before it's uploaded (Dec 21, 2026). Phone photos
// are often 3–6 MB; every visitor who sees one downloads it from Supabase Storage,
// which counts against the free plan's 5 GB of egress. Event photos are kept at most
// 1400 px on the long side (≈150–300 KB), logos 400 px. Pictures already small
// enough, GIFs and SVGs are uploaded unchanged.

export async function shrinkImage(file: File, maxSide: number): Promise<{ file: File | Blob; ext: string; contentType: string }> {
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
  const keep = { file, ext, contentType: file.type || 'application/octet-stream' }
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) return keep
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size < 400_000) { bitmap.close(); return keep }
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    // PNG logos keep transparency; everything else becomes JPEG.
    const png = file.type === 'image/png' && maxSide <= 600
    const type = png ? 'image/png' : 'image/jpeg'
    const blob: Blob | null = await new Promise(res => canvas.toBlob(res, type, 0.82))
    if (!blob || blob.size >= file.size) return keep
    return { file: blob, ext: png ? 'png' : 'jpg', contentType: type }
  } catch {
    return keep          // the browser can't read it (e.g. HEIC in some browsers): upload as is
  }
}

/** Long browser caching for uploaded pictures (names are unique per upload). */
export const IMAGE_CACHE = '31536000'
