// Pinterest visual-search result handling, ported from the Pixcall version
// (pinterest-engine.mjs). Pure functions; transport lives in helper.ts.
export interface Pin {
  id: string
  title: string
  url: string
  largeUrl: string
  squareUrl: string
  width: number
  height: number
  website: string
  sourceUrl: string
  saved: boolean
  savedItemId?: string
  saving?: boolean
}

function safePageUrl(value: unknown): string {
  try {
    const url = new URL(String(value))
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

/** Result images must be Pinterest-hosted HTTP(S) URLs, never executable URLs. */
export function safeImageUrl(value: unknown): string {
  try {
    const url = new URL(String(value))
    const host = url.hostname.toLowerCase()
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
      (host === 'pinimg.com' || host.endsWith('.pinimg.com') || host === 'pinterest.com' || host.endsWith('.pinterest.com'))
      ? url.href : ''
  } catch { return '' }
}

export function pinPageUrl(pin: Pin): string {
  if (/^\d+$/.test(pin.id)) return `https://www.pinterest.com/pin/${pin.id}/`
  return safePageUrl(pin.website) || safePageUrl(pin.sourceUrl) || safeImageUrl(pin.url)
}

export function normalizePins(data: unknown): Pin[] {
  if (!Array.isArray(data)) throw new Error('invalid-list')
  const seen = new Set<string>()
  const out: Pin[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const pin = raw as Record<string, unknown>
    const url = safeImageUrl(pin.image_medium_url) || safeImageUrl(pin.image_large_url) || safeImageUrl(pin.image_square_url)
    if (!url) continue
    const id = String(pin.id ?? pin.pin_id ?? url)
    if (seen.has(id)) continue
    seen.add(id)
    const size = (pin.image_medium_size_pixels ?? pin.image_large_size_pixels ?? {}) as Record<string, unknown>
    const dimension = (v: unknown) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 1
    out.push({
      id,
      title: typeof pin.title === 'string' ? pin.title : '',
      url,
      largeUrl: safeImageUrl(pin.image_large_url) || url,
      squareUrl: safeImageUrl(pin.image_square_url) || url,
      width: dimension(size.width),
      height: dimension(size.height),
      website: /^\d+$/.test(id) ? `https://www.pinterest.com/pin/${id}/` : safePageUrl(pin.pin_url) || safePageUrl(pin.link),
      sourceUrl: safePageUrl(pin.link),
      saved: false,
    })
  }
  return out
}

export interface SearchPage { results: Pin[]; bookmark: string }

/** Parse the Pinterest JSON body the helper returns. Throws Error with code. */
export function parseSearchBody(body: unknown): SearchPage {
  const b = body as { status?: unknown; data?: unknown; bookmark?: unknown } | null
  if (!b || b.status !== 'success' || !Array.isArray(b.data)) throw new Error('invalid-response')
  const results = normalizePins(b.data)
  const bookmark = results.length && typeof b.bookmark === 'string' && b.bookmark !== '-end-' ? b.bookmark : ''
  return { results, bookmark }
}

/** Candidate /originals/ URLs (png first, then jpg), as the Pixcall version. */
export function originalCandidates(src: string): string[] {
  const safe = safeImageUrl(src)
  if (!safe) return []
  const url = new URL(safe)
  url.pathname = url.pathname.replace(/\/\d+x(?:\d+)?\//, '/originals/')
  if (!/\.(?:jpg|png)$/i.test(url.pathname)) return [url.href]
  return ['png', 'jpg'].map(ext => {
    const c = new URL(url)
    c.pathname = c.pathname.replace(/\.(?:jpg|png)$/i, '.' + ext)
    return c.href
  })
}

export interface HelperReply {
  ok: boolean
  status?: number
  error?: string
  body?: unknown
  results?: { url: string; status: number; finalUrl: string }[]
  name?: string
  width?: number
  height?: number
  imageBase64?: string
}

/** Parse helper stdout defensively: whole output, last line, then the
 *  first balanced {...} slice (in case the host adds noise around it). */
export function parseHelperReply(stdout: string): HelperReply | null {
  const text = stdout.trim()
  if (!text) return null
  const candidates = [text, text.split('\n').filter(Boolean).pop() ?? '']
  const start = text.indexOf('{')
  if (start >= 0) {
    let depth = 0, inString = false, escaped = false
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (escaped) { escaped = false; continue }
      if (c === '\\') { escaped = true; continue }
      if (c === '"') inString = !inString
      else if (!inString && c === '{') depth++
      else if (!inString && c === '}' && --depth === 0) {
        candidates.push(text.slice(start, i + 1))
        break
      }
    }
  }
  for (const c of candidates) {
    try {
      const v = JSON.parse(c) as HelperReply
      if (v && typeof v === 'object' && 'ok' in v) return v
    } catch { /* try next */ }
  }
  return null
}
