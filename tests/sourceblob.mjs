// Source byte strategy: PSD/TIFF/HEIC/video items search the host preview,
// browser-decodable images search the original file, decode failure of an
// original falls back to the preview.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  isBrowserDecodableExt, isSearchableKind, normalizeExt,
  planSourceFetch, resolveSearchJpeg,
} from '../src/lib/sourceblob.ts'

const blob = label => new Blob([label], { type: 'image/jpeg' })

test('ext normalization and browser-decodable set', () => {
  assert.equal(normalizeExt('.PSD'), 'psd')
  assert.equal(normalizeExt(' Jpeg '), 'jpeg')
  assert.equal(normalizeExt(null), '')
  for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', '.PNG'])
    assert.equal(isBrowserDecodableExt(ext), true, ext)
  for (const ext of ['psd', 'psb', 'tif', 'tiff', 'heic', 'raw', 'svg', '', null])
    assert.equal(isBrowserDecodableExt(ext), false, String(ext))
})

test('searchable kinds are image and video only', () => {
  assert.equal(isSearchableKind('image'), true)
  assert.equal(isSearchableKind('video'), true)
  for (const kind of ['audio', 'document', 'other', '', null])
    assert.equal(isSearchableKind(kind), false, String(kind))
})

test('plan: blob wins, decodable original, others preview', () => {
  const item = { hasBlob: false, hasItemId: true }
  assert.equal(planSourceFetch({ ...item, hasBlob: true, ext: 'psd' }), 'blob')
  assert.equal(planSourceFetch({ ...item, ext: 'jpg', kind: 'image' }), 'original')
  assert.equal(planSourceFetch({ ...item, ext: 'psd', kind: 'image' }), 'preview')
  assert.equal(planSourceFetch({ ...item, ext: 'tiff', kind: 'image' }), 'preview')
  assert.equal(planSourceFetch({ ...item, ext: 'mp4', kind: 'video' }), 'preview')
  // A video whose ext looks like an image still uses the cover frame.
  assert.equal(planSourceFetch({ ...item, ext: 'jpg', kind: 'video' }), 'preview')
  assert.equal(planSourceFetch({ hasBlob: false, hasItemId: false }), 'none')
})

function deps(overrides = {}) {
  const calls = []
  return {
    calls,
    file: async id => { calls.push('file:' + id); return blob('original') },
    preview: async id => { calls.push('preview:' + id); return blob('preview') },
    convert: async b => { calls.push('convert:' + await b.text()); return blob('jpeg') },
    ...overrides,
  }
}

test('PSD item searches preview bytes, never the original file', async () => {
  const d = deps()
  const jpeg = await resolveSearchJpeg({ itemId: '1', ext: 'psd', kind: 'image' }, d)
  assert.equal(await jpeg.text(), 'jpeg')
  assert.deepEqual(d.calls, ['preview:1', 'convert:preview'])
})

test('video item searches its cover-frame preview', async () => {
  const d = deps()
  await resolveSearchJpeg({ itemId: '2', ext: 'mov', kind: 'video' }, d)
  assert.deepEqual(d.calls, ['preview:2', 'convert:preview'])
})

test('decodable image searches the original file', async () => {
  const d = deps()
  await resolveSearchJpeg({ itemId: '3', ext: 'png', kind: 'image' }, d)
  assert.deepEqual(d.calls, ['file:3', 'convert:original'])
})

test('dropped blob path is unchanged (no item fetch)', async () => {
  const d = deps()
  await resolveSearchJpeg({ blob: blob('dropped') }, d)
  assert.deepEqual(d.calls, ['convert:dropped'])
})

test('decode failure of original falls back to preview (mislabeled ext)', async () => {
  let converts = 0
  const d = deps({
    convert: async b => {
      converts++
      if (await b.text() === 'original') throw new Error('decode failed')
      return blob('jpeg')
    },
  })
  const jpeg = await resolveSearchJpeg({ itemId: '4', ext: 'jpg', kind: 'image' }, d)
  assert.equal(await jpeg.text(), 'jpeg')
  assert.equal(converts, 2)
  assert.deepEqual(d.calls, ['file:4', 'preview:4'])
})

test('non-retryable convert error does not fall back', async () => {
  const d = deps({
    convert: async () => { throw new Error('timeout') },
    isRetryable: () => false,
  })
  await assert.rejects(
    resolveSearchJpeg({ itemId: '5', ext: 'jpg', kind: 'image' }, d), /timeout/)
  assert.deepEqual(d.calls, ['file:5'])
})

test('preview fetch failure surfaces the formatted error', async () => {
  const d = deps({
    preview: async () => { throw new Error('HTTP 404') },
    formatPreviewError: e => 'preview failed: ' + e.message,
  })
  await assert.rejects(
    resolveSearchJpeg({ itemId: '6', ext: 'psd', kind: 'image' }, d),
    /preview failed: HTTP 404/)
})

test('preview failure after decode fallback also surfaces formatted error', async () => {
  const d = deps({
    convert: async () => { throw new Error('decode failed') },
    preview: async () => { throw new Error('offline') },
    formatPreviewError: e => 'preview failed: ' + e.message,
  })
  await assert.rejects(
    resolveSearchJpeg({ itemId: '7', ext: 'jpg', kind: 'image' }, d),
    /preview failed: offline/)
})

test('manifest action accepts image and video kinds', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'))
  assert.deepEqual(manifest.actions[0].kinds, ['image', 'video'])
})
