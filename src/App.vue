<script setup lang="ts">
// Eagle-style interface: top bar with zoom slider, far-left 1:1 source
// rail, middle preview with an always-visible crop frame (adjusting it
// auto-searches, no buttons), right masonry results with hover actions.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { curio, message } from './curio.ts'
import { t } from './lib/useT.ts'
import { LIMITS } from './lib/config.ts'
import { pinPageUrl, type Pin } from './lib/engine.ts'
import { searchPinterest, originalImageUrl, loadDroppedImage } from './lib/helper.ts'
import { isImageDrag, parseDrop } from './lib/drop.ts'
import { toSearchJpeg, type Crop } from './lib/image.ts'
import {
  DEFAULT_CROP, columnsForZoom, cropFromPoints, debounce, isFullCrop,
  moveCrop, resizeCrop, type CropCorner,
} from './lib/layout.ts'
import { DEFAULT_ZOOM, normalizeSettings } from './lib/settings.ts'
import { SearchCancelledError, StageTimeoutError, withTimeout } from './lib/timeout.ts'
import { isSearchableKind, resolveSearchJpeg } from './lib/sourceblob.ts'
import { sourceIdentityKey, upsertSource, type SourceIdentity } from './lib/sources.ts'
import { loadNextPage } from './lib/pagination.ts'
import type { MessageKey } from './locales/zh-CN.ts'

type SearchMode = 'full' | 'crop'

interface Source {
  key: string
  identity: string
  name: string
  thumbUrl: string
  previewUrl: string
  width: number | null
  height: number | null
  itemId?: string
  ext?: string // library item extension: decides original vs preview bytes
  kind?: string // 'image' | 'video' for library items
  folders?: number[]
  blob?: Blob
  crop: Crop
  results: Pin[]
  bookmark: string
  loadingMore: boolean
  loadMoreError: string
  searchSeq: number // bumped per search; stale page loads are discarded
  state: 'idle' | 'loading' | 'done' | 'error'
  error: string
  stage: MessageKey
  detail: string
  startedAt: number
  pendingMode: SearchMode | null // crop adjusted mid-search: re-run after
  searchedJpeg?: Blob // kept for pagination (same image/crop)
}

const sources = ref<Source[]>([])
const activeKey = ref('')
const lightbox = ref<Pin | null>(null)
const focusedPin = ref<Pin | null>(null)
const notice = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const previewBox = ref<HTMLElement | null>(null)
const resultsPane = ref<HTMLElement | null>(null)
const sentinel = ref<HTMLElement | null>(null)
const zoom = ref(DEFAULT_ZOOM)
const resultsWidth = ref(900)
const dragDepth = ref(0)
let seq = 0
let observer: IntersectionObserver | null = null
let resizeObserver: ResizeObserver | null = null
const controllers = new Map<string, AbortController>()
const cropTimers = new Map<string, ReturnType<typeof debounce<[Source]>>>()
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
let zoomSaveTimer: ReturnType<typeof setTimeout> | null = null
let savedProxy = ''

const active = computed(() => sources.value.find(s => s.key === activeKey.value) ?? null)
watch(sentinel, el => {
  observer?.disconnect()
  if (el && observer) observer.observe(el)
})
const columns = computed(() => columnsForZoom(resultsWidth.value, zoom.value))

function elapsedSec(source: Source) {
  return Math.max(0, Math.floor((now.value - source.startedAt) / 1000))
}
function cancelSearch(source: Source) {
  controllers.get(source.key)?.abort()
}

function addSource(partial: Partial<Source> & SourceIdentity & { thumbUrl: string; previewUrl: string }) {
  const identity = sourceIdentityKey(partial)
  const source: Source = {
    key: 's' + (++seq), identity, width: null, height: null, crop: { ...DEFAULT_CROP },
    results: [], bookmark: '', loadingMore: false, loadMoreError: '', searchSeq: 0,
    state: 'idle', error: '',
    stage: 'stage.uploading', detail: '', startedAt: 0, pendingMode: null, ...partial,
  }
  // Dedupe centrally: selection auto-load and the plugin.run event that
  // opens the window can race, and right-clicking the same image again
  // must reuse its slot, never add a second copy.
  const { source: stored } = upsertSource(sources.value, source)
  if (!activeKey.value) activeKey.value = stored.key
  // Return the reactive proxy, not the raw object: mutations through the raw
  // reference (state/results in search) bypass Vue tracking and the view
  // would only update on the next unrelated re-render (e.g. a click).
  return sources.value.find(x => x.key === stored.key) ?? stored
}

function selectSource(source: Source) {
  activeKey.value = source.key
  notice.value = ''
  // Eagle behaviour: switching to an unsearched source searches it at once;
  // already-searched sources keep their cached results.
  if (source.state === 'idle') void search(source, 'full')
  else void nextTick(maybeLoadMore)
}

let selectionLoad: Promise<void> | null = null
function loadSelection(refresh = false): Promise<void> {
  // Coalesce concurrent loads: on window open the mount auto-load and the
  // plugin.run event can fire together; both used to pass the existing
  // check before either awaited preview URLs, adding the image twice.
  if (selectionLoad) return selectionLoad
  selectionLoad = doLoadSelection(refresh).finally(() => { selectionLoad = null })
  return selectionLoad
}

async function doLoadSelection(refresh: boolean) {
  notice.value = ''
  try {
    const items = (await curio.selection.get()).filter(i => isSearchableKind(i.kind))
    if (!items.length) { if (!sources.value.length) notice.value = t('error.noSelection'); return }
    await loadItems(items, refresh)
  } catch (e) { notice.value = message(e) }
}

/** Add library items (selection or plugin.drop) as sources and search. */
async function loadItems(items: { id: string; name: string; ext: string; kind: string; width: number | null; height: number | null; folders: { id: number }[] }[], refresh = false) {
  const added: Source[] = []
  let firstExisting: Source | undefined
  for (const item of items) {
    const existing = sources.value.find(s => s.itemId === item.id)
    if (existing) {
      existing.ext ??= item.ext; existing.kind ??= item.kind
      firstExisting ??= existing; continue
    }
    const [thumb, preview] = await Promise.all([
      curio.item.previewUrl({ id: item.id, size: 256 }),
      curio.item.previewUrl({ id: item.id, size: 1024 }),
    ])
    const raced = sources.value.find(s => s.itemId === item.id)
    if (raced) { firstExisting ??= raced; continue }
    added.push(addSource({
      name: item.name, thumbUrl: thumb.url, previewUrl: preview.url,
      width: item.width, height: item.height,
      itemId: item.id, ext: item.ext, kind: item.kind,
      folders: item.folders.map(f => f.id),
    }))
  }
  const target = added[0] ?? firstExisting
  if (!target) return
  if (refresh && !added.length && target.state !== 'loading') {
    activeKey.value = target.key
    notice.value = ''
    void search(target, 'full')
  } else selectSource(target)
}

function addFiles(files: FileList | File[]) {
  const added: Source[] = []
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    const url = URL.createObjectURL(file)
    added.push(addSource({ name: file.name, size: file.size, modified: file.lastModified, thumbUrl: url, previewUrl: url, blob: file }))
  }
  // Dropped/pasted/picked images become current and search immediately.
  if (added.length) selectSource(added[0])
}

function removeSource(source: Source) {
  cropTimers.get(source.key)?.cancel()
  controllers.get(source.key)?.abort()
  sources.value = sources.value.filter(s => s !== source)
  if (activeKey.value === source.key) {
    activeKey.value = sources.value[0]?.key ?? ''
    if (sources.value[0]) selectSource(sources.value[0])
  }
}

/** Host-rendered preview bytes: Curio decodes PSD/TIFF/HEIC/... and video
 * cover frames itself; the page only ever sees JPEG/PNG. Size 1600 matches
 * the upload long edge, so no quality is lost before conversion. */
async function previewBlob(itemId: string): Promise<Blob> {
  const { url } = await curio.item.previewUrl({ id: itemId, size: LIMITS.uploadLongEdge })
  const response = await fetch(url)
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return response.blob()
}

async function search(input: Source, mode: SearchMode) {
  // Always mutate through the reactive proxy in the array, never a raw
  // object reference a caller may still hold.
  const source = sources.value.find(s => s.key === input.key) ?? input
  if (source.state === 'loading') { source.pendingMode = mode; return }
  const controller = new AbortController()
  controllers.set(source.key, controller)
  source.searchSeq++
  source.loadingMore = false
  source.loadMoreError = ''
  source.state = 'loading'
  source.error = ''
  source.detail = ''
  source.startedAt = Date.now()
  now.value = Date.now()
  try {
    const crop = mode === 'crop' && !isFullCrop(source.crop) ? { ...source.crop } : null
    // Browser-decodable formats search the original file; PSD/TIFF/HEIC
    // and videos search the host preview. Decode failure of an original
    // (mislabeled ext) also falls back to the preview.
    const jpeg = await resolveSearchJpeg(source, {
      file: id => withTimeout(curio.item.file({ id }), LIMITS.fileTimeoutMs, 'stage.reading'),
      preview: id => withTimeout(previewBlob(id), LIMITS.fileTimeoutMs, 'stage.reading'),
      convert: blob => withTimeout(toSearchJpeg(blob, crop), LIMITS.jpegTimeoutMs, 'stage.converting'),
      onStage: stage => {
        if (controller.signal.aborted) throw new SearchCancelledError()
        source.stage = stage === 'reading' ? 'stage.reading' : 'stage.converting'
      },
      isRetryable: e => !(e instanceof StageTimeoutError) && !(e instanceof SearchCancelledError),
      formatPreviewError: e => t('error.previewFailed', { message: message(e) }),
      formatNoSource: () => t('error.notImage'),
    })
    source.searchedJpeg = jpeg
    if (controller.signal.aborted) throw new SearchCancelledError()
    source.stage = 'stage.uploading'
    const page = await searchPinterest(jpeg, '', {
      signal: controller.signal,
      onProgress: line => { source.detail = line },
    })
    source.results = page.results
    source.bookmark = page.bookmark
    source.state = 'done'
  } catch (e) {
    if (e instanceof SearchCancelledError) {
      source.state = source.results.length ? 'done' : 'idle'
      source.error = ''
      source.pendingMode = null
      notice.value = t('error.cancelled')
    } else {
      source.state = 'error'
      source.error = message(e)
    }
  } finally {
    controllers.delete(source.key)
    source.detail = ''
    if (source.state === 'loading') source.state = 'idle' // never stick on loading
    // Crop was adjusted while this search ran: search the new frame now.
    const pending = source.pendingMode
    source.pendingMode = null
    if (pending && sources.value.some(s => s.key === source.key)) void search(source, pending)
    else if (source.state === 'done') void nextTick(maybeLoadMore)
  }
}

/** Crop adjusted: auto-search after it settles (600ms), no button. */
function scheduleCropSearch(source: Source) {
  let timer = cropTimers.get(source.key)
  if (!timer) {
    timer = debounce((s: Source) => { void search(s, 'crop') }, 600)
    cropTimers.set(source.key, timer)
  }
  timer(source)
}

async function loadMore() {
  const source = active.value
  if (!source || !source.bookmark || !source.searchedJpeg ||
      source.state === 'loading' || source.loadingMore) return
  const jpeg = source.searchedJpeg
  const seq = source.searchSeq
  const outcome = await loadNextPage(source,
    bookmark => searchPinterest(jpeg, bookmark),
    {
      formatError: message,
      isCurrent: () => source.searchSeq === seq &&
        sources.value.some(s => s.key === source.key),
    })
  // Appended page may still leave the sentinel near the fold (short page,
  // tall window): keep filling until it moves away or pages end. Errors
  // stop here and wait for the retry button.
  if (outcome === 'loaded') void nextTick(maybeLoadMore)
}

/** Load the next page when the sentinel is within reach of the fold. */
function maybeLoadMore() {
  const source = active.value
  if (!source || !source.bookmark || source.loadingMore || source.loadMoreError ||
      source.state !== 'done') return
  const pane = resultsPane.value, mark = sentinel.value
  if (!pane || !mark) return
  if (mark.getBoundingClientRect().top - pane.getBoundingClientRect().bottom < 600)
    void loadMore()
}

async function research(pin: Pin) {
  notice.value = ''
  try {
    const blob = await curio.net.request({ url: pin.largeUrl, as: 'bytes' }) as Blob
    const url = URL.createObjectURL(blob)
    const source = addSource({ name: pin.title || 'Pinterest ' + pin.id, origin: 'pin:' + pin.id, thumbUrl: url, previewUrl: url, blob })
    selectSource(source)
  } catch (e) { notice.value = message(e) }
}

async function save(pin: Pin) {
  if (pin.saved || pin.saving) return
  pin.saving = true
  notice.value = ''
  try {
    if (!pin.savedItemId) {
      const url = await originalImageUrl(pin.largeUrl || pin.url)
      const added = await curio.item.add.fromUrls({
        urls: [url],
        alternates: [pin.largeUrl, pin.url].filter(u => u && u !== url),
        name: pin.title || 'Pinterest ' + pin.id,
        sourceUrl: pinPageUrl(pin),
        folders: active.value?.folders,
        wait: true,
      })
      const id = 'ids' in added ? added.ids[0] : undefined
      if (!id) throw new Error(added.errors?.join('; ') || 'no id')
      pin.savedItemId = id
    }
    await curio.item.update({ id: pin.savedItemId, url: pinPageUrl(pin) })
    pin.saved = true
  } catch (e) {
    notice.value = t('error.saveFailed', { message: message(e) })
  } finally {
    pin.saving = false
  }
}

function openPin(pin: Pin) {
  void curio.app.openUrl({ url: pinPageUrl(pin) })
}

function onPreviewLoad(event: Event) {
  const img = event.target as HTMLImageElement
  const source = active.value
  // Library items carry real dimensions; local/result blobs use natural size.
  if (source && !source.width && img.naturalWidth) {
    source.width = img.naturalWidth
    source.height = img.naturalHeight
  }
}

// --- crop frame: move inside, resize by corners, draw fresh outside ---
type Drag =
  | { kind: 'move'; startX: number; startY: number; crop: Crop }
  | { kind: 'resize'; corner: CropCorner }
  | { kind: 'draw'; startX: number; startY: number }
let drag: Drag | null = null
let dragStartCrop: Crop | null = null

function frac(event: PointerEvent) {
  const rect = previewBox.value!.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  }
}
function onCropDown(event: PointerEvent) {
  const source = active.value
  if (!source || event.button !== 0) return
  const p = frac(event)
  dragStartCrop = { ...source.crop }
  const corner = (event.target as HTMLElement).dataset.corner as CropCorner | undefined
  if (corner) drag = { kind: 'resize', corner }
  else if (p.x >= source.crop.x && p.x <= source.crop.x + source.crop.w &&
           p.y >= source.crop.y && p.y <= source.crop.y + source.crop.h)
    drag = { kind: 'move', startX: p.x, startY: p.y, crop: { ...source.crop } }
  else {
    drag = { kind: 'draw', startX: p.x, startY: p.y }
    source.crop = cropFromPoints(p.x, p.y, p.x, p.y)
  }
  previewBox.value?.setPointerCapture(event.pointerId)
  event.preventDefault()
}
function onCropMove(event: PointerEvent) {
  const source = active.value
  if (!source || !drag) return
  const p = frac(event)
  if (drag.kind === 'move') source.crop = moveCrop(drag.crop, p.x - drag.startX, p.y - drag.startY)
  else if (drag.kind === 'resize') source.crop = resizeCrop(source.crop, drag.corner, p.x, p.y)
  else source.crop = cropFromPoints(drag.startX, drag.startY, p.x, p.y)
}
function onCropUp() {
  const source = active.value
  const wasDragging = drag !== null
  const changed = source && dragStartCrop &&
    JSON.stringify(source.crop) !== JSON.stringify(dragStartCrop)
  drag = null
  dragStartCrop = null
  if (source && wasDragging && changed) scheduleCropSearch(source)
}
function onCropReset() {
  const source = active.value
  if (!source) return
  cropTimers.get(source.key)?.cancel()
  source.crop = { ...DEFAULT_CROP }
  void search(source, 'full') // double-click: back to full-image search
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { lightbox.value = null; return }
  const pin = lightbox.value ?? focusedPin.value
  if (!pin) return
  if (event.key === ' ') { event.preventDefault(); lightbox.value = lightbox.value ? null : pin }
  else if (event.key.toLowerCase() === 's') void save(pin)
  else if (event.key.toLowerCase() === 'f') { lightbox.value = null; void research(pin) }
  else if (event.key.toLowerCase() === 'o') openPin(pin)
}

function onDragEnter(event: DragEvent) {
  if (isImageDrag(event.dataTransfer)) dragDepth.value++
}
function onDragOver(event: DragEvent) {
  if (!isImageDrag(event.dataTransfer)) return
  event.preventDefault() // allow drop
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}
function onDragLeave() { dragDepth.value = Math.max(0, dragDepth.value - 1) }
async function onDrop(event: DragEvent) {
  event.preventDefault()
  dragDepth.value = 0
  const payload = parseDrop(event.dataTransfer)
  if (payload.files.length) { addFiles(payload.files); return }
  const jobs = [
    ...payload.filePaths.map(path => ({ origin: path, job: loadDroppedImage('readFile', path) })),
    ...payload.urls.map(url => ({ origin: url, job: loadDroppedImage('fetchImage', url) })),
  ]
  if (jobs.length) {
    notice.value = ''
    const added: Source[] = []
    for (const { origin, job } of jobs) {
      try {
        const img = await job
        const url = URL.createObjectURL(img.blob)
        added.push(addSource({
          name: img.name, origin, thumbUrl: url, previewUrl: url,
          width: img.width, height: img.height, blob: img.blob,
        }))
      } catch (e) { notice.value = message(e) }
    }
    if (added.length) selectSource(added[0])
    return
  }
  // Library-grid drags arrive via the host's plugin.drop event, not HTML5
  // drop; anything reaching here unparsed is reported, not silently lost.
  if (payload.opaque) {
    console.warn('unhandled drop types:', event.dataTransfer?.types)
    notice.value = t('error.dropUnhandled', { types: [...(event.dataTransfer?.types ?? [])].join(', ') || '?' })
  }
}
function onPaste(event: ClipboardEvent) {
  const files = [...(event.clipboardData?.files ?? [])]
  if (files.length) addFiles(files)
}

function onZoomInput() {
  if (zoomSaveTimer) clearTimeout(zoomSaveTimer)
  zoomSaveTimer = setTimeout(() => {
    void curio.plugin.settings.set({
      values: { proxy: savedProxy || null, zoom: zoom.value },
    }).catch(() => { /* zoom persistence is best-effort */ })
  }, 400)
}

onMounted(async () => {
  ticker = setInterval(() => { if (sources.value.some(x => x.state === 'loading')) now.value = Date.now() }, 250)
  window.addEventListener('keydown', onKey)
  // Right-click action on an already-open window: reload the selection.
  curio.on('plugin.run', () => { void loadSelection(true) })
  // Dragging library items (or OS files) onto this window: the host
  // delivers item ids here; HTML5 drop never fires for those drags.
  curio.on('plugin.drop', ({ data }) => {
    dragDepth.value = 0
    void (async () => {
      try {
        const items = (await curio.item.getMany({ ids: data.items })).filter(i => isSearchableKind(i.kind))
        if (!items.length) { notice.value = t('error.dropUnhandled', { types: 'plugin.drop' }); return }
        notice.value = ''
        await loadItems(items, true)
      } catch (e) { notice.value = message(e) }
    })()
  })
  curio.on('plugin.dragOver', ({ data }) => { dragDepth.value = data.x != null ? 1 : 0 })
  window.addEventListener('paste', onPaste)
  try {
    const settings = normalizeSettings(await withTimeout(
      curio.plugin.settings.get(), LIMITS.settingsTimeoutMs, 'stage.uploading'))
    zoom.value = settings.zoom
    savedProxy = settings.proxy
  } catch { /* defaults */ }
  // Pagination trigger. The sentinel only exists once results render
  // (during the first search the searching branch replaces it), so
  // observing once at mount captured nothing and scrolling to the
  // bottom never loaded page 2. Watch the ref and re-observe whenever
  // the element (re)appears; root is the scrolling results pane.
  observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) void loadMore()
  }, { root: resultsPane.value, rootMargin: '600px' })
  if (sentinel.value) observer.observe(sentinel.value)
  await loadSelection()
  await nextTick()
  if (resultsPane.value) {
    resultsWidth.value = resultsPane.value.clientWidth
    resizeObserver = new ResizeObserver(() => {
      if (resultsPane.value) resultsWidth.value = resultsPane.value.clientWidth
    })
    resizeObserver.observe(resultsPane.value)
  }
})
onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
  if (zoomSaveTimer) clearTimeout(zoomSaveTimer)
  cropTimers.forEach(timer => timer.cancel())
  controllers.forEach(c => c.abort())
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('paste', onPaste)
  observer?.disconnect()
  resizeObserver?.disconnect()
})
</script>

<template>
  <div class="shell" @dragenter="onDragEnter" @dragleave="onDragLeave"
       @dragover="onDragOver" @drop="onDrop">
    <!-- No in-page title bar: it duplicated the host window title, and
         plugin pages cannot inject into the host title bar. Zoom floats. -->
    <div class="zoom-float">
      <span class="zoom" :title="t('zoom.label')">
        <button class="zoom-btn" aria-label="-" @click="zoom = Math.max(0, zoom - 10); onZoomInput()">−</button>
        <input v-model.number="zoom" type="range" min="0" max="100" step="1"
               :aria-label="t('zoom.label')" @input="onZoomInput">
        <button class="zoom-btn" aria-label="+" @click="zoom = Math.min(100, zoom + 10); onZoomInput()">+</button>
      </span>
    </div>

    <div class="layout">
      <!-- far-left rail: 1:1 source thumbnails -->
      <aside class="rail">
        <div class="rail-list">
          <button v-for="s in sources" :key="s.key" class="rail-thumb"
                  :class="{ active: s.key === activeKey }" :title="s.name"
                  @click="selectSource(s)">
            <img :src="s.thumbUrl" alt="" draggable="false">
            <span v-if="s.state === 'loading'" class="rail-badge spin">◌</span>
            <span class="rail-remove" :title="t('source.remove')" @click.stop="removeSource(s)">×</span>
          </button>
          <button class="rail-add" :title="t('source.add')" @click="fileInput?.click()">+</button>
        </div>
        <input ref="fileInput" type="file" accept="image/*" multiple hidden
               @change="addFiles(($event.target as HTMLInputElement).files ?? [])">
      </aside>

      <!-- middle: preview + crop frame -->
      <section class="preview-pane">
        <template v-if="active">
          <div ref="previewBox" class="preview-box"
               @pointerdown="onCropDown" @pointermove="onCropMove"
               @pointerup="onCropUp" @pointercancel="onCropUp" @dblclick="onCropReset">
            <img :src="active.previewUrl" alt="" draggable="false" @load="onPreviewLoad">
            <div class="crop-shade" :style="{
              left: active.crop.x * 100 + '%', top: active.crop.y * 100 + '%',
              width: active.crop.w * 100 + '%', height: active.crop.h * 100 + '%',
            }">
              <span v-for="c in (['nw', 'ne', 'sw', 'se'] as const)" :key="c"
                    class="crop-handle" :class="c" :data-corner="c" />
            </div>
          </div>
          <p class="source-name">{{ active.name }}</p>
          <p v-if="active.width && active.height" class="source-dims">
            {{ active.width.toLocaleString() }} × {{ active.height.toLocaleString() }}
          </p>
          <p class="crop-hint">{{ t('crop.hint') }}</p>
        </template>
        <p v-else class="muted pad">{{ t('source.empty') }}</p>
        <p v-if="notice" class="notice">{{ notice }}</p>
      </section>

      <!-- right: results -->
      <section ref="resultsPane" class="results-pane">
        <template v-if="active">
          <div v-if="active.state === 'loading' && !active.results.length" class="searching">
            <svg class="searching-art" viewBox="0 0 280 170" aria-hidden="true">
              <rect x="30" y="18" width="220" height="134" rx="10" class="art-frame" />
              <line x1="30" y1="42" x2="250" y2="42" class="art-frame" />
              <circle cx="46" cy="30" r="3" class="art-dot" />
              <rect x="58" y="25" width="90" height="10" rx="5" class="art-bar" />
              <g class="art-cell">
                <rect x="46" y="56" width="52" height="38" rx="5" />
                <rect x="108" y="56" width="52" height="52" rx="5" />
                <rect x="170" y="56" width="52" height="34" rx="5" />
                <rect x="46" y="104" width="52" height="34" rx="5" />
                <rect x="170" y="100" width="52" height="38" rx="5" />
              </g>
              <g class="art-magnifier">
                <circle cx="140" cy="104" r="17" />
                <line x1="152" y1="116" x2="166" y2="130" />
              </g>
              <g class="art-spinner">
                <circle cx="140" cy="104" r="7" stroke-dasharray="10 8" />
              </g>
            </svg>
            <h2>{{ t('searching.title') }}</h2>
            <p class="muted">{{ t('searching.sub') }}</p>
            <p class="stage-line">
              {{ t('stage.progress', { stage: t(active.stage), sec: elapsedSec(active) }) }}
              <span v-if="active.detail" class="detail">{{ active.detail }}</span>
              <button class="text-btn" @click="cancelSearch(active)">{{ t('result.cancel') }}</button>
            </p>
          </div>

          <template v-else>
            <p v-if="active.state === 'loading'" class="stage-line">
              {{ t('stage.progress', { stage: t(active.stage), sec: elapsedSec(active) }) }}
              <span v-if="active.detail" class="detail">{{ active.detail }}</span>
              <button class="text-btn" @click="cancelSearch(active)">{{ t('result.cancel') }}</button>
            </p>
            <div v-if="active.state === 'error'" class="pad">
              <p class="notice">{{ active.error }}</p>
              <button class="retry-btn" @click="search(active, 'full')">{{ t('result.retry') }}</button>
            </div>
            <p v-else-if="active.state === 'done' && !active.results.length" class="muted pad">
              {{ t('result.none') }}
            </p>
            <div class="masonry" :style="{ columnCount: columns }">
              <figure v-for="pin in active.results" :key="pin.id" class="pin" tabindex="0"
                      @mouseenter="focusedPin = pin" @focus="focusedPin = pin">
                <img :src="pin.url" :alt="pin.title" loading="lazy" draggable="false"
                     :style="{ aspectRatio: pin.width + '/' + pin.height }"
                     @click="lightbox = pin">
                <div class="pin-actions">
                  <button :title="t('pin.save') + ' (S)'" :disabled="pin.saved || pin.saving"
                          @click="save(pin)">
                    <svg v-if="pin.saved" viewBox="0 0 24 24"><path d="M4 12.5 9.5 18 20 6.5" /></svg>
                    <svg v-else viewBox="0 0 24 24"><path d="M12 4v11m0 0 5-5m-5 5-5-5M5 20h14" /></svg>
                  </button>
                  <button :title="t('pin.research') + ' (F)'" @click="research(pin)">
                    <svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6" /><path d="m15.5 15.5 5 5" /></svg>
                  </button>
                  <button :title="t('pin.open') + ' (O)'" @click="openPin(pin)">
                    <svg viewBox="0 0 24 24"><path d="M14 5h5v5m0-5-8 8M19 14v5H5V5h5" /></svg>
                  </button>
                </div>
              </figure>
            </div>
            <div ref="sentinel" class="sentinel" />
            <p v-if="active.loadingMore" class="muted pad">{{ t('result.loadingMore') }}</p>
            <div v-else-if="active.loadMoreError" class="pad">
              <p class="notice">{{ active.loadMoreError }}</p>
              <button class="retry-btn" @click="loadMore">{{ t('result.retry') }}</button>
            </div>
            <p v-else-if="active.bookmark" class="pad">
              <button class="retry-btn" @click="loadMore">{{ t('result.loadMore') }}</button>
            </p>
          </template>
        </template>
        <div v-else class="searching">
          <h2>{{ t('app.title') }}</h2>
          <p class="muted">{{ t('source.empty') }}</p>
        </div>
      </section>
    </div>

    <div v-if="dragDepth > 0" class="drop-pill">↓ {{ t('drop.hint') }}</div>

    <div v-if="lightbox" class="lightbox" @click="lightbox = null">
      <img :src="lightbox.largeUrl" :alt="lightbox.title" draggable="false">
      <div class="lightbox-bar" @click.stop>
        <span>{{ lightbox.title }}</span>
        <button class="retry-btn" :disabled="lightbox.saved" @click="save(lightbox)">
          {{ lightbox.saved ? t('pin.saved') : t('pin.save') }}
        </button>
        <button class="retry-btn" @click="const p = lightbox; lightbox = null; research(p)">
          {{ t('pin.research') }}
        </button>
        <button class="retry-btn" @click="openPin(lightbox)">{{ t('pin.open') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell { display: flex; flex-direction: column; height: 100%; max-height: 100dvh; overflow: hidden; position: relative;
  background: var(--panel); color: var(--text); }
.zoom-float { position: absolute; top: 10px; right: 14px; z-index: 30;
  padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border);
  background: color-mix(in srgb, var(--panel) 82%, transparent);
  backdrop-filter: blur(8px); box-shadow: 0 4px 16px rgba(0,0,0,.25); }
.zoom { display: flex; align-items: center; gap: 8px; }
.zoom input[type="range"] { width: 130px; accent-color: var(--text-muted); cursor: pointer; }
.zoom-btn { border: none; background: none; color: var(--text-muted); font-size: 17px;
  cursor: pointer; padding: 2px 5px; line-height: 1; }
.zoom-btn:hover { color: var(--text); }

.layout { flex: 1; display: grid; grid-template-columns: 60px 360px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr); min-height: 0; overflow: hidden; }

/* far-left 1:1 rail */
.rail { border-right: 1px solid var(--border); min-height: 0; overflow: hidden; }
.rail-list { display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 10px 0; overflow-y: auto; height: 100%; box-sizing: border-box; }
.rail-thumb { position: relative; width: 44px; height: 44px; flex: none; padding: 0;
  border: 2px solid transparent; border-radius: 9px; background: var(--surface-2);
  cursor: pointer; overflow: visible; }
.rail-thumb img { width: 100%; height: 100%; object-fit: cover; border-radius: 7px;
  display: block; -webkit-user-drag: none; }
.rail-thumb.active { border-color: var(--accent); }
.rail-badge { position: absolute; right: -5px; bottom: -5px; min-width: 16px; height: 16px;
  padding: 0 4px; box-sizing: border-box; border-radius: 8px; font-size: 10px; line-height: 16px;
  background: var(--accent); color: var(--accent-text, #fff); text-align: center; }
.rail-badge.spin { animation: spin 1.1s linear infinite; }
.rail-remove { position: absolute; right: -6px; top: -6px; width: 16px; height: 16px;
  border-radius: 50%; font-size: 12px; line-height: 15px; text-align: center;
  background: var(--panel); color: var(--text-muted); border: 1px solid var(--border);
  display: none; }
.rail-thumb:hover .rail-remove { display: block; }
.rail-add { width: 44px; height: 44px; flex: none; border-radius: 9px; cursor: pointer;
  border: 1px dashed var(--border-strong, var(--border)); background: none;
  color: var(--text-muted); font-size: 20px; }
.rail-add:hover { color: var(--text); border-color: var(--text-muted); }
@keyframes spin { to { transform: rotate(360deg); } }

/* middle preview + crop */
.preview-pane { border-right: 1px solid var(--border); padding: 18px 16px; overflow-y: auto;
  min-height: 0; box-sizing: border-box;
  display: flex; flex-direction: column; align-items: center; }
.preview-box { position: relative; display: inline-block; max-width: 100%;
  user-select: none; touch-action: none; cursor: crosshair; line-height: 0; }
.preview-box img { max-width: 100%; max-height: calc(100dvh - 240px); display: block;
  border-radius: 10px; -webkit-user-drag: none; }
.crop-shade { position: absolute; border: 2px solid #fff; border-radius: 4px;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, .45); cursor: move; box-sizing: border-box; }
.crop-handle { position: absolute; width: 14px; height: 14px; box-sizing: border-box;
  background: transparent; }
.crop-handle::after { content: ''; position: absolute; inset: 0; border: 3px solid #fff; }
.crop-handle.nw { left: -4px; top: -4px; cursor: nwse-resize; }
.crop-handle.nw::after { border-right: none; border-bottom: none; border-top-left-radius: 5px; }
.crop-handle.ne { right: -4px; top: -4px; cursor: nesw-resize; }
.crop-handle.ne::after { border-left: none; border-bottom: none; border-top-right-radius: 5px; }
.crop-handle.sw { left: -4px; bottom: -4px; cursor: nesw-resize; }
.crop-handle.sw::after { border-right: none; border-top: none; border-bottom-left-radius: 5px; }
.crop-handle.se { right: -4px; bottom: -4px; cursor: nwse-resize; }
.crop-handle.se::after { border-left: none; border-top: none; border-bottom-right-radius: 5px; }
.source-name { margin: 16px 0 2px; font-size: 15px; text-align: center; word-break: break-all; }
.source-dims { margin: 0; color: var(--text-muted); font-size: 13px; text-align: center; }
.crop-hint { margin: 14px 0 0; color: var(--text-muted); font-size: 12px; text-align: center; }

/* right results */
.results-pane { overflow-y: auto; overflow-x: hidden; padding: 52px 14px 14px;
  min-width: 0; min-height: 0; box-sizing: border-box; }
.masonry { column-gap: 12px; }
.pin { break-inside: avoid; margin: 0 0 12px; position: relative; border-radius: 12px;
  overflow: hidden; background: var(--surface-2); }
.pin img { width: 100%; display: block; cursor: zoom-in; -webkit-user-drag: none; }
.pin-actions { position: absolute; left: 0; right: 0; bottom: 0; display: flex;
  justify-content: space-around; padding: 22px 10px 9px; opacity: 0; transition: opacity .15s;
  background: linear-gradient(transparent, rgba(0, 0, 0, .72)); }
.pin:hover .pin-actions, .pin:focus-within .pin-actions { opacity: 1; }
.pin-actions button { border: none; background: none; color: #fff; cursor: pointer;
  padding: 4px 10px; border-radius: 7px; }
.pin-actions button:hover { background: rgba(255, 255, 255, .18); }
.pin-actions button:disabled { opacity: .65; cursor: default; }
.pin-actions svg { width: 21px; height: 21px; display: block; fill: none; stroke: currentColor;
  stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.sentinel { height: 1px; }

/* searching / empty state (Eagle screenshot 2) */
.searching { height: 100%; display: flex; flex-direction: column; align-items: center;
  justify-content: center; text-align: center; padding: 24px; box-sizing: border-box; }
.searching h2 { margin: 18px 0 6px; font-size: 19px; }
.searching p { margin: 0; }
.searching-art { width: min(300px, 70%); opacity: .8; }
.art-frame { fill: none; stroke: var(--border-strong, var(--border)); stroke-width: 1.5; }
.art-dot { fill: var(--text-muted); opacity: .6; }
.art-bar { fill: var(--surface-2); }
.art-cell rect { fill: var(--surface-2); }
.art-magnifier circle, .art-magnifier line { fill: none; stroke: var(--text-muted);
  stroke-width: 3; stroke-linecap: round; }
.art-magnifier circle { fill: var(--panel); }
.art-spinner circle { fill: none; stroke: var(--text-muted); stroke-width: 2.5;
  stroke-linecap: round; transform-origin: 140px 104px; animation: spin 1s linear infinite; }
.stage-line { margin-top: 16px; color: var(--text-muted); font-size: 12px; }
.results-pane > .stage-line, .results-pane > template .stage-line { margin: 0 0 10px; }
.detail { margin-left: 8px; opacity: .75; }
.text-btn { border: none; background: none; color: var(--accent); cursor: pointer;
  font-size: 12px; margin-left: 8px; padding: 2px 4px; }
.retry-btn { border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  border-radius: 8px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
.retry-btn:disabled { opacity: .6; cursor: default; }

.drop-pill { position: absolute; left: 50%; bottom: 28px; transform: translateX(-50%);
  z-index: 40; pointer-events: none; padding: 10px 22px; border-radius: 999px;
  background: #2f7bff; color: #fff; font-size: 15px; font-weight: 600;
  box-shadow: 0 8px 24px rgba(0,0,0,.35); }
.shell:has(.drop-pill) { box-shadow: inset 0 0 0 2px #2f7bff; }

.muted { color: var(--text-muted); font-size: 13px; }
.pad { padding: 8px 4px; }
.notice { color: var(--danger); font-size: 13px; padding: 8px 4px; text-align: center; }
.lightbox { position: fixed; inset: 0; background: rgba(0,0,0,.82); display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; z-index: 50; }
.lightbox img { max-width: 92vw; max-height: 82vh; object-fit: contain; -webkit-user-drag: none; }
.lightbox-bar { display: flex; gap: 8px; align-items: center; color: #fff; max-width: 92vw; }
.lightbox-bar span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 900px) {
  .layout { grid-template-columns: 60px 260px 1fr; }
}
@media (max-width: 680px) {
  .layout { grid-template-columns: 60px 1fr; }
  .preview-pane { display: none; }
}
</style>
