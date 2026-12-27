// Transport: run the bundled native helper via process.run. The plugin page
// cannot upload directly (Pinterest sends no CORS headers; net.request is
// GET-only), so the helper does the multipart PUT and returns JSON.
import { curio } from '../curio.ts'
import { helperProgram, LIMITS } from './config.ts'
import { normalizeSettings } from './settings.ts'
import { parseSearchBody, originalCandidates, safeImageUrl, type SearchPage } from './engine.ts'
import { t } from './i18n.ts'

interface HelperReply {
  ok: boolean
  status?: number
  error?: string
  body?: unknown
  results?: { url: string; status: number; finalUrl: string }[]
}

let programCache: Promise<string> | null = null
function program(): Promise<string> {
  programCache ??= (async () => {
    const info = await curio.app.info()
    const p = helperProgram(info.platform, info.arch)
    if (!p) throw new Error(t('error.helperMissing', { platform: info.platform, arch: info.arch }))
    return p
  })()
  return programCache
}

async function runHelper(payload: Record<string, unknown>): Promise<HelperReply> {
  const prog = await program()
  // Manual proxy override from plugin settings; empty = helper auto-detects
  // (env vars, then Windows system proxy).
  try {
    const { proxy } = normalizeSettings(await curio.plugin.settings.get())
    if (proxy) payload = { ...payload, proxy }
  } catch { /* settings unavailable: auto proxy */ }
  let stdout = ''
  try {
    const result = await curio.process.run({
      program: [prog],
      stdin: JSON.stringify(payload),
      timeout: LIMITS.helperTimeoutSec,
      wait: true,
      title: t('app.title'),
    }) as unknown as { code?: number; stdout?: string; result?: { code?: number; stdout?: string } }
    stdout = result.stdout ?? result.result?.stdout ?? ''
  } catch (e) {
    throw new Error(t('error.helperRun', { message: e instanceof Error ? e.message : String(e) }))
  }
  const line = stdout.trim().split('\n').filter(Boolean).pop() ?? ''
  try {
    return JSON.parse(line) as HelperReply
  } catch {
    throw new Error(t('error.helperRun', { message: stdout.slice(0, 200) || 'no output' }))
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.readAsDataURL(blob)
  })
}

export async function searchPinterest(jpeg: Blob, bookmark = ''): Promise<SearchPage> {
  const reply = await runHelper({ imageBase64: await blobToBase64(jpeg), bookmark })
  if (!reply.ok) {
    if (reply.status === 401) throw new Error(t('error.auth'))
    if (reply.status === 429) throw new Error(t('error.rate'))
    if (reply.status) throw new Error(t('error.http', { status: reply.status }))
    throw new Error(t('error.helperRun', { message: reply.error ?? 'unknown' }))
  }
  try {
    return parseSearchBody(reply.body)
  } catch {
    throw new Error(t('error.invalid'))
  }
}

/** Probe /originals/ candidates through the helper; fall back to the source. */
export async function originalImageUrl(src: string): Promise<string> {
  const candidates = originalCandidates(src)
  if (!candidates.length) return safeImageUrl(src)
  if (candidates.length === 1) return candidates[0]
  try {
    const reply = await runHelper({ probe: candidates })
    for (const r of reply.results ?? [])
      if (r.status >= 200 && r.status < 300) return safeImageUrl(r.finalUrl) || r.url
  } catch { /* fall through to the large image */ }
  return safeImageUrl(src)
}
