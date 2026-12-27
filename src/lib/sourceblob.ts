// Which bytes to search for a library item.
//
// The page can only decode browser-native image formats. Library items in
// other formats (PSD/PSB, TIFF, HEIC, RAW, ...) and videos (cover frame)
// must go through Curio's own preview renderer: item.previewUrl returns a
// JPEG/PNG the host decoded from the merged composite / cover frame.
// Searching the original file bytes for those formats always failed at
// createImageBitmap, which is why PSD items could not be searched at all.

/** Extensions Chromium's createImageBitmap decodes directly. */
export const BROWSER_DECODABLE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif',
])

export function normalizeExt(ext: string | null | undefined): string {
  return (ext ?? '').trim().toLowerCase().replace(/^\./, '')
}

export function isBrowserDecodableExt(ext: string | null | undefined): boolean {
  return BROWSER_DECODABLE_EXTS.has(normalizeExt(ext))
}

/** Kinds that can be searched: images, plus videos via their cover frame. */
export function isSearchableKind(kind: string | null | undefined): boolean {
  return kind === 'image' || kind === 'video'
}

export interface SourceFetchInput {
  ext?: string | null
  kind?: string | null
  hasBlob: boolean
  hasItemId: boolean
}

export type SourceFetchPlan = 'blob' | 'original' | 'preview' | 'none'

/** Decide where the searchable bytes come from.
 * - blob: already in hand (dropped file, Pinterest result) — unchanged path
 * - original: browser-decodable library image, search the real file
 * - preview: PSD/TIFF/HEIC/... or video — host-rendered preview instead
 * - none: nothing searchable attached */
export function planSourceFetch(input: SourceFetchInput): SourceFetchPlan {
  if (input.hasBlob) return 'blob'
  if (!input.hasItemId) return 'none'
  if (input.kind === 'video') return 'preview'
  return isBrowserDecodableExt(input.ext) ? 'original' : 'preview'
}

export interface SearchJpegSource {
  itemId?: string
  ext?: string | null
  kind?: string | null
  blob?: Blob
}

export interface SearchJpegDeps {
  /** Original library file bytes (item.file). */
  file(id: string): Promise<Blob>
  /** Host-rendered preview bytes (item.previewUrl at search size + fetch). */
  preview(id: string): Promise<Blob>
  /** Decode/crop/downscale to the upload JPEG. */
  convert(blob: Blob): Promise<Blob>
  /** Stage reporting for the searching UI. */
  onStage?(stage: 'reading' | 'converting'): void
  /** False for errors where a preview retry cannot help (timeout/cancel). */
  isRetryable?(error: unknown): boolean
  /** Localized message when the preview itself cannot be fetched. */
  formatPreviewError?(error: unknown): string
  /** Localized message when the source has nothing searchable. */
  formatNoSource?(): string
}

/** Resolve a source to its upload JPEG, falling back to the host preview
 * when the original file cannot be decoded (mislabeled extension, corrupt
 * header, oversized original the preview already downscaled, ...). */
export async function resolveSearchJpeg(
  source: SearchJpegSource,
  deps: SearchJpegDeps,
): Promise<Blob> {
  const plan = planSourceFetch({
    ext: source.ext, kind: source.kind,
    hasBlob: !!source.blob, hasItemId: !!source.itemId,
  })
  if (plan === 'none')
    throw new Error(deps.formatNoSource?.() ?? 'no searchable image')
  if (plan === 'blob') {
    deps.onStage?.('converting')
    return deps.convert(source.blob!)
  }
  const id = source.itemId!
  if (plan === 'preview') {
    deps.onStage?.('reading')
    const blob = await fetchPreview(id, deps)
    deps.onStage?.('converting')
    return deps.convert(blob)
  }
  // original
  deps.onStage?.('reading')
  const blob = await deps.file(id)
  deps.onStage?.('converting')
  try {
    return await deps.convert(blob)
  } catch (error) {
    if (deps.isRetryable && !deps.isRetryable(error)) throw error
    deps.onStage?.('reading')
    const previewBlob = await fetchPreview(id, deps)
    deps.onStage?.('converting')
    return deps.convert(previewBlob)
  }
}

async function fetchPreview(id: string, deps: SearchJpegDeps): Promise<Blob> {
  try {
    return await deps.preview(id)
  } catch (error) {
    if (deps.isRetryable && !deps.isRetryable(error)) throw error
    throw new Error(
      deps.formatPreviewError?.(error) ??
      `preview fetch failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
