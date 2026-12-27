// Transport: run the bundled native helper via process.run. The plugin page
// cannot upload directly (Pinterest sends no CORS headers; net.request is
// GET-only), so the helper does the multipart PUT and returns JSON.
//
// No silent hangs: every await races a deadline. The helper runs as a job
// (wait:false) so we get its id, stream stderr progress, poll job.get as a
// fallback, and cancel it at the deadline or when the user cancels. The
// old wait:true promise could stay pending forever on Windows with no id,
// no progress and no way out. Job events/cancel need library.read.
import { curio } from '../curio.ts'
import { helperProgram, LIMITS } from './config.ts'
import { normalizeSettings } from './settings.ts'
import { parseSearchBody, parseHelperReply, originalCandidates, safeImageUrl, type HelperReply, type SearchPage } from './engine.ts'
import { collectJob } from './jobwait.ts'
import { SearchCancelledError, StageTimeoutError, withTimeout } from './timeout.ts'
import { t } from './i18n.ts'

export interface HelperOptions {
  signal?: AbortSignal
  /** Last helper stderr progress line (proxy / connecting / status). */
  onProgress?: (line: string) => void
}

let programCache: Promise<string> | null = null
function program(): Promise<string> {
  programCache ??= (async () => {
    const info = await withTimeout(curio.app.info(), LIMITS.appInfoTimeoutMs, 'stage.uploading')
    const p = helperProgram(info.platform, info.arch)
    if (!p) throw new Error(t('error.helperMissing', { platform: info.platform, arch: info.arch }))
    return p
  })()
  // A timed-out/failed lookup must not poison later retries.
  programCache.catch(() => { programCache = null })
  return programCache
}

async function runHelper(payload: Record<string, unknown>, options: HelperOptions = {}): Promise<HelperReply> {
  if (options.signal?.aborted) throw new SearchCancelledError()
  const prog = await program()
  // Manual proxy override from plugin settings; empty = helper auto-detects
  // (env vars, then Windows system proxy). Never let settings block search.
  try {
    const raw = await withTimeout(curio.plugin.settings.get(), LIMITS.settingsTimeoutMs, 'stage.uploading')
    const { proxy } = normalizeSettings(raw)
    if (proxy) payload = { ...payload, proxy }
  } catch { /* settings unavailable/slow: auto proxy */ }
  if (options.signal?.aborted) throw new SearchCancelledError()

  // Subscribe before starting so early output/finish events are not missed.
  const waiter = collectJob({
    subscribeOutput: cb => {
      const sub = curio.on('job.output', ({ data }) => cb(data))
      return () => sub.close()
    },
    subscribeFinished: cb => {
      const sub = curio.on('job.finished', ({ data }) => cb(data))
      return () => sub.close()
    },
    getJob: jobId => curio.job.get({ job: jobId }),
    cancelJob: jobId => curio.job.cancel({ job: jobId }),
  })

  let jobId = ''
  try {
    const started = await withTimeout(
      curio.process.run({
        program: [prog],
        stdin: JSON.stringify(payload),
        timeout: LIMITS.helperTimeoutSec,
        wait: false,
        title: t('app.title'),
      }),
      LIMITS.helperStartTimeoutMs,
      'stage.uploading',
    )
    jobId = started.job
  } catch (e) {
    waiter.dispose()
    if (e instanceof StageTimeoutError) throw e
    throw new Error(t('error.helperRun', { message: e instanceof Error ? e.message : String(e) }))
  }

  const result = await waiter.wait(jobId, {
    timeoutMs: LIMITS.helperWaitMs,
    signal: options.signal,
    onStderrLine: options.onProgress,
  })
  if (result.state === 'cancelled' && options.signal?.aborted) throw new SearchCancelledError()
  const reply = parseHelperReply(result.stdout)
  if (reply) return reply
  const stdout = result.stdout
  const head = stdout.slice(0, 120)
  const tail = stdout.length > 240 ? '…' + stdout.slice(-120) : ''
  const detail = result.error || result.stderr.trim().split('\n').pop() || ''
  throw new Error(t('error.helperRun', {
    message: `unparsable helper output (${stdout.length} chars, state ${result.state}` +
      `${detail ? ', ' + detail : ''}): ${head}${tail}`,
  }))
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.readAsDataURL(blob)
  })
}

export async function searchPinterest(
  jpeg: Blob,
  bookmark = '',
  options: HelperOptions = {},
): Promise<SearchPage> {
  const imageBase64 = await withTimeout(blobToBase64(jpeg), LIMITS.jpegTimeoutMs, 'stage.converting')
  const reply = await runHelper({ imageBase64, bookmark }, options)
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

export interface DroppedImage { name: string; width: number | null; height: number | null; blob: Blob }

/** Load a dropped file:// path or http(s) URL through the helper, which
 *  downscales to a JPEG. The page cannot read arbitrary paths itself. */
export async function loadDroppedImage(kind: 'readFile' | 'fetchImage', value: string): Promise<DroppedImage> {
  const reply = await runHelper({ [kind]: value })
  if (!reply.ok || !reply.imageBase64)
    throw new Error(t('error.helperRun', { message: reply.error ?? 'unknown' }))
  const bytes = Uint8Array.from(atob(reply.imageBase64), c => c.charCodeAt(0))
  return {
    name: reply.name || 'dropped-image',
    width: reply.width ?? null,
    height: reply.height ?? null,
    blob: new Blob([bytes], { type: 'image/jpeg' }),
  }
}
