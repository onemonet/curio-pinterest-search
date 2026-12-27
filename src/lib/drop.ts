// Drag-and-drop payload parsing. Explorer gives Files; dragging from the
// Curio main window / a browser gives text/uri-list (file:// or http URLs)
// and/or text/html with an <img>. An internal Curio drag may carry only a
// custom type we cannot read — the caller then falls back to the current
// selection, which is what was being dragged.
export interface DropPayload {
  files: File[]
  filePaths: string[]
  urls: string[]
  /** True when the drag carried something we could not parse (custom type). */
  opaque: boolean
}

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|avif|tiff?)$/i

export function fileUrlToPath(raw: string): string | null {
  let u: URL
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'file:') return null
  let path = decodeURIComponent(u.pathname)
  if (u.hostname && u.hostname !== 'localhost') path = '//' + u.hostname + path // UNC
  // /E:/photos/a.jpg -> E:\photos\a.jpg
  if (/^\/[a-zA-Z]:\//.test(path)) path = path.slice(1).replace(/\//g, '\\')
  return path
}

function pushUri(payload: DropPayload, uri: string) {
  const trimmed = uri.trim()
  if (!trimmed || trimmed.startsWith('#')) return
  if (trimmed.startsWith('file:')) {
    const path = fileUrlToPath(trimmed)
    if (path && IMAGE_EXT.test(path)) payload.filePaths.push(path)
  } else if (/^https?:\/\//i.test(trimmed)) {
    payload.urls.push(trimmed)
  } else if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('/')) {
    // A bare local path in text/plain.
    if (IMAGE_EXT.test(trimmed)) payload.filePaths.push(trimmed)
  }
}

export function parseDrop(dt: DataTransfer | null): DropPayload {
  const payload: DropPayload = { files: [], filePaths: [], urls: [], opaque: false }
  if (!dt) return payload
  payload.files = [...dt.files].filter(f => f.type.startsWith('image/'))
  const uriList = dt.getData('text/uri-list')
  if (uriList) uriList.split(/\r?\n/).forEach(line => pushUri(payload, line))
  if (!payload.filePaths.length && !payload.urls.length) {
    const html = dt.getData('text/html')
    const src = html.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1]
    if (src) pushUri(payload, src.replace(/&amp;/g, '&'))
  }
  if (!payload.files.length && !payload.filePaths.length && !payload.urls.length) {
    const text = dt.getData('text/plain')
    if (text) text.split(/\r?\n/).forEach(line => pushUri(payload, line))
  }
  payload.filePaths = [...new Set(payload.filePaths)]
  payload.urls = [...new Set(payload.urls)]
  payload.opaque = !payload.files.length && !payload.filePaths.length &&
    !payload.urls.length && dt.types.length > 0
  return payload
}

/** Show the drop hint for any drag that might carry images. */
export function isImageDrag(dt: DataTransfer | null): boolean {
  if (!dt || !dt.types.length) return false
  // Internal drags (crop frame etc.) use pointer events, not HTML5 drag,
  // so any HTML5 drag entering the window is from outside / another window.
  return true
}
