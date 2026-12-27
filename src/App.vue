<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import Button from 'openvue/button'
import { curio, message } from './curio.ts'
import { t } from './lib/useT.ts'
import { LIMITS } from './lib/config.ts'
import { pinPageUrl, type Pin } from './lib/engine.ts'
import { searchPinterest, originalImageUrl } from './lib/helper.ts'
import { toSearchJpeg, type Crop } from './lib/image.ts'
import { SearchCancelledError, withTimeout } from './lib/timeout.ts'
import type { MessageKey } from './locales/zh-CN.ts'

interface Source {
  key: string
  name: string
  thumbUrl: string
  previewUrl: string
  itemId?: string
  folders?: number[]
  blob?: Blob
  results: Pin[]
  bookmark: string
  state: 'idle' | 'loading' | 'done' | 'error'
  error: string
  stage: MessageKey
  detail: string
  startedAt: number
  searchedJpeg?: Blob // kept for pagination (same image/crop)
}

const sources = ref<Source[]>([])
const activeKey = ref('')
const crop = ref<Crop | null>(null)
const lightbox = ref<Pin | null>(null)
const focusedPin = ref<Pin | null>(null)
const notice = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const previewBox = ref<HTMLElement | null>(null)
const sentinel = ref<HTMLElement | null>(null)
let seq = 0
let observer: IntersectionObserver | null = null
const controllers = new Map<string, AbortController>()
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
function elapsedSec(source: Source) {
  return Math.max(0, Math.floor((now.value - source.startedAt) / 1000))
}
function cancelSearch(source: Source) {
  controllers.get(source.key)?.abort()
}

const active = computed(() => sources.value.find(s => s.key === activeKey.value) ?? null)

function addSource(partial: Partial<Source> & { name: string; thumbUrl: string; previewUrl: string }) {
  const source: Source = {
    key: 's' + (++seq), results: [], bookmark: '', state: 'idle', error: '',
    stage: 'stage.uploading', detail: '', startedAt: 0, ...partial,
  }
  sources.value.push(source)
  if (!activeKey.value) activeKey.value = source.key
  // Return the reactive proxy, not the raw object: mutations through the raw
  // reference (state/results in search) bypass Vue tracking and the view
  // would only update on the next unrelated re-render (e.g. a click).
  return sources.value[sources.value.length - 1]
}

async function loadSelection() {
  notice.value = ''
  const added: Source[] = []
  try {
    const items = (await curio.selection.get()).filter(i => i.kind === 'image')
    if (!items.length) { notice.value = t('error.noSelection'); return }
    for (const item of items) {
      if (sources.value.some(s => s.itemId === item.id)) continue
      const [thumb, preview] = await Promise.all([
        curio.item.previewUrl({ id: item.id, size: 256 }),
        curio.item.previewUrl({ id: item.id, size: 1024 }),
      ])
      added.push(addSource({
        name: item.name, thumbUrl: thumb.url, previewUrl: preview.url,
        itemId: item.id, folders: item.folders.map(f => f.id),
      }))
    }
  } catch (e) { notice.value = message(e) }
  // Entering the plugin (or clicking 载入选中图片) searches right away.
  const target = added.find(s => s.key === activeKey.value) ?? added[0]
  if (target) { activeKey.value = target.key; crop.value = null; void search(target, false) }
}

function addFiles(files: FileList | File[]) {
  const added: Source[] = []
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    const url = URL.createObjectURL(file)
    added.push(addSource({ name: file.name, thumbUrl: url, previewUrl: url, blob: file }))
  }
  // First local files with nothing searched yet: search immediately.
  if (added.length && sources.value.every(s => s.state === 'idle')) {
    activeKey.value = added[0].key
    crop.value = null
    void search(added[0], false)
  }
}

function removeSource(source: Source) {
  sources.value = sources.value.filter(s => s !== source)
  if (activeKey.value === source.key) activeKey.value = sources.value[0]?.key ?? ''
  crop.value = null
}

async function sourceBlob(source: Source): Promise<Blob> {
  if (source.blob) return source.blob
  if (source.itemId)
    return withTimeout(curio.item.file({ id: source.itemId }), LIMITS.fileTimeoutMs, 'stage.reading')
  throw new Error(t('error.notImage'))
}

async function search(input: Source, useCrop: boolean) {
  // Always mutate through the reactive proxy in the array, never a raw
  // object reference a caller may still hold.
  const source = sources.value.find(s => s.key === input.key) ?? input
  if (source.state === 'loading') return
  const controller = new AbortController()
  controllers.set(source.key, controller)
  source.state = 'loading'
  source.error = ''
  source.detail = ''
  source.startedAt = Date.now()
  now.value = Date.now()
  try {
    source.stage = 'stage.reading'
    const blob = await sourceBlob(source)
    if (controller.signal.aborted) throw new SearchCancelledError()
    source.stage = 'stage.converting'
    const jpeg = await withTimeout(
      toSearchJpeg(blob, useCrop ? crop.value : null), LIMITS.jpegTimeoutMs, 'stage.converting')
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
      notice.value = t('error.cancelled')
    } else {
      source.state = 'error'
      source.error = message(e)
    }
  } finally {
    controllers.delete(source.key)
    source.detail = ''
    if (source.state === 'loading') source.state = 'idle' // never stick on loading
  }
}

async function loadMore() {
  const source = active.value
  if (!source || !source.bookmark || !source.searchedJpeg || source.state === 'loading') return
  const bookmark = source.bookmark
  source.bookmark = ''
  try {
    const page = await searchPinterest(source.searchedJpeg, bookmark)
    const seen = new Set(source.results.map(p => p.id))
    source.results.push(...page.results.filter(p => !seen.has(p.id)))
    source.bookmark = page.bookmark
  } catch (e) {
    source.error = message(e)
  }
}

async function searchAll() {
  const pending = sources.value.filter(s => s.state !== 'loading')
  if (pending.length > LIMITS.confirmAboveSources) {
    const { ok } = await curio.ui.confirm({ title: t('source.confirmMany', { n: pending.length }) })
    if (!ok) return
  }
  const queue = [...pending]
  await Promise.all(Array.from({ length: LIMITS.parallelSearches }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) await search(s, false)
  }))
}

async function research(pin: Pin) {
  notice.value = ''
  try {
    const blob = await curio.net.request({ url: pin.largeUrl, as: 'bytes' }) as Blob
    const url = URL.createObjectURL(blob)
    const source = addSource({ name: pin.title || 'Pinterest ' + pin.id, thumbUrl: url, previewUrl: url, blob })
    activeKey.value = source.key
    crop.value = null
    await search(source, false)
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

// --- crop selection on the preview ---
let dragStart: { x: number; y: number } | null = null
function frac(event: PointerEvent) {
  const rect = previewBox.value!.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  }
}
function onCropDown(event: PointerEvent) {
  dragStart = frac(event)
  crop.value = { x: dragStart.x, y: dragStart.y, w: 0, h: 0 }
  ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
}
function onCropMove(event: PointerEvent) {
  if (!dragStart) return
  const p = frac(event)
  crop.value = {
    x: Math.min(dragStart.x, p.x), y: Math.min(dragStart.y, p.y),
    w: Math.abs(p.x - dragStart.x), h: Math.abs(p.y - dragStart.y),
  }
}
function onCropUp() {
  dragStart = null
  if (crop.value && (crop.value.w < 0.02 || crop.value.h < 0.02)) crop.value = null
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { lightbox.value = null; crop.value = null; return }
  const pin = lightbox.value ?? focusedPin.value
  if (!pin) return
  if (event.key === ' ') { event.preventDefault(); lightbox.value = lightbox.value ? null : pin }
  else if (event.key.toLowerCase() === 's') void save(pin)
  else if (event.key.toLowerCase() === 'f') { lightbox.value = null; void research(pin) }
  else if (event.key.toLowerCase() === 'o') openPin(pin)
}

function onDrop(event: DragEvent) {
  event.preventDefault()
  if (event.dataTransfer?.files.length) addFiles(event.dataTransfer.files)
}
function onPaste(event: ClipboardEvent) {
  const files = [...(event.clipboardData?.files ?? [])]
  if (files.length) addFiles(files)
}

onMounted(async () => {
  ticker = setInterval(() => { if (sources.value.some(x => x.state === 'loading')) now.value = Date.now() }, 250)
  window.addEventListener('keydown', onKey)
  window.addEventListener('paste', onPaste)
  await loadSelection()
  await nextTick()
  observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) void loadMore()
  }, { rootMargin: '600px' })
  if (sentinel.value) observer.observe(sentinel.value)
})
onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
  controllers.forEach(c => c.abort())
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('paste', onPaste)
  observer?.disconnect()
})
</script>

<template>
  <div class="layout" @dragover.prevent @drop="onDrop">
    <aside class="rail">
      <div class="rail-head">
        <strong>{{ t('app.title') }}</strong>
        <span class="muted">{{ t('source.count', { n: sources.length }) }}</span>
      </div>
      <div class="rail-actions">
        <Button size="small" :label="t('source.fromSelection')" @click="loadSelection" />
        <Button size="small" outlined :label="t('source.add')" @click="fileInput?.click()" />
        <Button v-if="sources.length > 1" size="small" outlined :label="t('source.searchAll')" @click="searchAll" />
        <input ref="fileInput" type="file" accept="image/*" multiple hidden
               @change="addFiles(($event.target as HTMLInputElement).files ?? [])">
      </div>
      <div class="rail-list">
        <button v-for="s in sources" :key="s.key" class="source"
                :class="{ active: s.key === activeKey }"
                @click="activeKey = s.key; crop = null">
          <img :src="s.thumbUrl" alt="" draggable="false">
          <span class="source-name">{{ s.name }}</span>
          <span v-if="s.state === 'loading'" class="badge">…</span>
          <span v-else-if="s.state === 'done'" class="badge">{{ s.results.length }}</span>
          <span class="remove" :title="t('source.remove')" @click.stop="removeSource(s)">×</span>
        </button>
        <p v-if="!sources.length" class="muted pad">{{ t('source.empty') }}</p>
      </div>
      <p class="muted pad">{{ t('hint.upload') }}</p>
    </aside>

    <section class="preview-pane">
      <template v-if="active">
        <div ref="previewBox" class="preview-box"
             @pointerdown="onCropDown" @pointermove="onCropMove" @pointerup="onCropUp">
          <img :src="active.previewUrl" alt="" draggable="false">
          <div v-if="crop" class="crop-rect" :style="{
            left: crop.x * 100 + '%', top: crop.y * 100 + '%',
            width: crop.w * 100 + '%', height: crop.h * 100 + '%',
          }" />
        </div>
        <div class="preview-actions">
          <Button :label="t('source.search')" :loading="active.state === 'loading'"
                  @click="search(active, false)" />
          <Button outlined :label="t('source.searchCrop')" :disabled="!crop || active.state === 'loading'"
                  @click="search(active, true)" />
          <Button v-if="crop" text :label="t('crop.clear')" @click="crop = null" />
          <span class="muted">{{ t('crop.hint') }}</span>
        </div>
      </template>
      <p v-else class="muted pad">{{ t('source.empty') }}</p>
      <p v-if="notice" class="notice">{{ notice }}</p>
    </section>

    <section class="results-pane">
      <template v-if="active">
        <div class="results-head">
          <span v-if="active.state === 'done'" class="muted">{{ t('result.count', { n: active.results.length }) }}</span>
          <span v-else-if="active.state === 'loading'" class="muted">
            {{ t('stage.progress', { stage: t(active.stage), sec: elapsedSec(active) }) }}
            <span v-if="active.detail" class="detail">{{ active.detail }}</span>
            <Button size="small" text :label="t('result.cancel')" @click="cancelSearch(active)" />
          </span>
        </div>
        <div v-if="active.state === 'error'" class="pad">
          <p class="notice">{{ active.error }}</p>
          <Button size="small" :label="t('result.retry')" @click="search(active, false)" />
        </div>
        <p v-else-if="active.state === 'done' && !active.results.length" class="muted pad">{{ t('result.none') }}</p>
        <p v-else-if="active.state === 'idle'" class="muted pad">{{ t('result.empty') }}</p>
        <div class="masonry">
          <figure v-for="pin in active.results" :key="pin.id" class="pin" tabindex="0"
                  @mouseenter="focusedPin = pin" @focus="focusedPin = pin">
            <img :src="pin.url" :alt="pin.title" loading="lazy" draggable="false"
                 :style="{ aspectRatio: pin.width + '/' + pin.height }"
                 @click="lightbox = pin">
            <figcaption v-if="pin.title">{{ pin.title }}</figcaption>
            <div class="pin-actions">
              <button :title="t('pin.save')" :disabled="pin.saved || pin.saving" @click="save(pin)">
                {{ pin.saved ? '✓ ' + t('pin.saved') : pin.saving ? t('pin.saving') : t('pin.save') }}
              </button>
              <button :title="t('pin.research')" @click="research(pin)">{{ t('pin.research') }}</button>
              <button :title="t('pin.open')" @click="openPin(pin)">↗</button>
            </div>
          </figure>
        </div>
        <div ref="sentinel" class="sentinel" />
        <p v-if="active.bookmark" class="muted pad">{{ t('result.loadingMore') }}</p>
      </template>
    </section>

    <div v-if="lightbox" class="lightbox" @click="lightbox = null">
      <img :src="lightbox.largeUrl" :alt="lightbox.title" draggable="false">
      <div class="lightbox-bar" @click.stop>
        <span>{{ lightbox.title }}</span>
        <Button size="small" :label="lightbox.saved ? t('pin.saved') : t('pin.save')"
                :disabled="lightbox.saved" @click="save(lightbox)" />
        <Button size="small" outlined :label="t('pin.research')"
                @click="const p = lightbox; lightbox = null; research(p)" />
        <Button size="small" outlined :label="t('pin.open')" @click="openPin(lightbox)" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: 220px 380px 1fr; height: 100vh; }
.rail { border-right: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; }
.rail-head { display: flex; justify-content: space-between; align-items: baseline; padding: 12px; }
.rail-actions { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 12px 10px; }
.rail-list { overflow-y: auto; flex: 1; padding: 0 8px; }
.source { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px; border: 1px solid transparent;
  border-radius: var(--radius); background: none; color: var(--text); cursor: pointer; text-align: left; }
.source.active { background: var(--accent-subtle); border-color: var(--accent-border); }
.source img { width: 44px; height: 44px; object-fit: cover; border-radius: 6px; flex: none; }
.source-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.badge { font-size: 12px; color: var(--text-muted); }
.remove { color: var(--text-muted); padding: 2px 6px; }
.preview-pane { border-right: 1px solid var(--border); padding: 12px; overflow-y: auto; }
.preview-box { position: relative; user-select: none; touch-action: none; cursor: crosshair; }
.preview-box img { width: 100%; display: block; border-radius: var(--radius); -webkit-user-drag: none; }
.crop-rect { position: absolute; border: 2px solid var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent); }
.preview-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
.results-pane { overflow-y: auto; padding: 12px; min-width: 0; }
.results-head { min-height: 20px; margin-bottom: 8px; }
.masonry { columns: 220px; column-gap: 12px; }
.pin { break-inside: avoid; margin: 0 0 12px; position: relative; border-radius: var(--radius); overflow: hidden;
  background: var(--surface-2); }
.pin img { width: 100%; display: block; cursor: zoom-in; -webkit-user-drag: none; }
.pin figcaption { font-size: 12px; padding: 6px 8px; color: var(--text-muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pin-actions { position: absolute; left: 6px; right: 6px; bottom: 6px; display: none; gap: 6px; }
.pin:hover .pin-actions, .pin:focus-within .pin-actions { display: flex; }
.pin-actions button { flex: 1; border: none; border-radius: 6px; padding: 6px 4px; font-size: 12px; cursor: pointer;
  background: color-mix(in srgb, var(--panel) 88%, transparent); color: var(--text); }
.pin-actions button:disabled { opacity: .6; cursor: default; }
.sentinel { height: 1px; }
.muted { color: var(--text-muted); font-size: 13px; }
.detail { margin-left: 8px; font-size: 12px; opacity: .75; }
.pad { padding: 8px 4px; }
.notice { color: var(--danger); font-size: 13px; padding: 8px 4px; }
.lightbox { position: fixed; inset: 0; background: rgba(0,0,0,.82); display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; z-index: 50; }
.lightbox img { max-width: 92vw; max-height: 82vh; object-fit: contain; -webkit-user-drag: none; }
.lightbox-bar { display: flex; gap: 8px; align-items: center; color: #fff; max-width: 92vw; }
.lightbox-bar span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 900px) {
  .layout { grid-template-columns: 180px 1fr; }
  .preview-pane { display: none; }
}
</style>
