// Eagle-style layout logic: zoom columns, crop geometry, auto-search debounce.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_CROP, columnsForZoom, cropFromPoints, debounce, isFullCrop, moveCrop, resizeCrop,
} from '../src/lib/layout.ts'

test('zoom slider maps to masonry column count', () => {
  assert.equal(columnsForZoom(900, 0), 5) // 150px cards
  assert.equal(columnsForZoom(900, 30), 4) // ~216px cards
  assert.equal(columnsForZoom(900, 100), 2) // 370px cards
  assert.equal(columnsForZoom(200, 100), 1)
  assert.equal(columnsForZoom(0, 50), 1)
  assert.ok(columnsForZoom(1200, 10) > columnsForZoom(1200, 90))
})

test('crop move clamps inside the image', () => {
  const c = { x: 0.08, y: 0.08, w: 0.84, h: 0.84 }
  const moved = moveCrop(c, 0.05, -0.2)
  assert.ok(Math.abs(moved.x - 0.13) < 1e-9 && moved.y === 0 && moved.w === 0.84)
  assert.ok(Math.abs(moveCrop(c, 1, 1).x - 0.16) < 1e-9)
})

test('crop corner resize keeps opposite corner and minimum size', () => {
  const c = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }
  const se = resizeCrop(c, 'se', 0.8, 0.7)
  assert.ok(Math.abs(se.w - 0.7) < 1e-9 && Math.abs(se.h - 0.6) < 1e-9 && se.x === 0.1)
  const nw = resizeCrop(c, 'nw', 0.05, 0.2)
  assert.ok(Math.abs(nw.x + nw.w - 0.6) < 1e-9 && Math.abs(nw.y + nw.h - 0.6) < 1e-9)
  assert.equal(resizeCrop(c, 'se', 0.11, 0.11).w, 0.04)
})

test('fresh crop from drag points, full-crop detection', () => {
  const drawn = cropFromPoints(0.7, 0.6, 0.2, 0.1)
  assert.ok(Math.abs(drawn.w - 0.5) < 1e-9 && drawn.x === 0.2 && drawn.y === 0.1)
  assert.deepEqual(DEFAULT_CROP, { x: 0, y: 0, w: 1, h: 1 }) // Eagle: frame fills image
  assert.equal(isFullCrop(DEFAULT_CROP), true)
  assert.equal(isFullCrop({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 }), false)
})

test('debounce fires once after adjustments settle, cancel prevents it', async () => {
  const calls = []
  const fn = debounce(v => calls.push(v), 15)
  fn(1); fn(2); fn(3)
  assert.equal(fn.pending(), true)
  await new Promise(r => setTimeout(r, 40))
  assert.deepEqual(calls, [3])
  fn(4); fn.cancel()
  await new Promise(r => setTimeout(r, 40))
  assert.deepEqual(calls, [3])
})
