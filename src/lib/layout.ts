// Pure UI geometry for the Eagle-style layout: zoom slider -> masonry
// columns, crop frame move/resize, and the debounce that turns crop
// adjustments into automatic searches (no search buttons).
import type { Crop } from './image.ts'

// Eagle default: frame fills the whole image; shrink it to search a region.
export const DEFAULT_CROP: Crop = { x: 0, y: 0, w: 1, h: 1 }
export const MIN_CROP = 0.04

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** Zoom slider 0..100 -> target card width 150..370px -> column count. */
export function columnsForZoom(containerWidth: number, zoom: number): number {
  const z = Math.min(100, Math.max(0, zoom))
  const target = 150 + (z / 100) * 220
  const gap = 12
  return Math.max(1, Math.floor((Math.max(0, containerWidth) + gap) / (target + gap)))
}

export function moveCrop(crop: Crop, dx: number, dy: number): Crop {
  return {
    ...crop,
    x: Math.min(1 - crop.w, Math.max(0, crop.x + dx)),
    y: Math.min(1 - crop.h, Math.max(0, crop.y + dy)),
  }
}

export type CropCorner = 'nw' | 'ne' | 'sw' | 'se'

/** Resize by dragging a corner to fraction point (px, py); opposite corner fixed. */
export function resizeCrop(crop: Crop, corner: CropCorner, px: number, py: number): Crop {
  const x2 = crop.x + crop.w
  const y2 = crop.y + crop.h
  let { x, y, w, h } = crop
  if (corner.includes('w')) { x = Math.min(clamp01(px), x2 - MIN_CROP); w = x2 - x }
  if (corner.includes('e')) { w = Math.max(MIN_CROP, clamp01(px) - x) }
  if (corner.includes('n')) { y = Math.min(clamp01(py), y2 - MIN_CROP); h = y2 - y }
  if (corner.includes('s')) { h = Math.max(MIN_CROP, clamp01(py) - y) }
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) }
}

/** Crop from two drag points (drawing a fresh frame outside the old one). */
export function cropFromPoints(ax: number, ay: number, bx: number, by: number): Crop {
  const x = clamp01(Math.min(ax, bx))
  const y = clamp01(Math.min(ay, by))
  return {
    x, y,
    w: Math.max(MIN_CROP, Math.min(1 - x, Math.abs(bx - ax))),
    h: Math.max(MIN_CROP, Math.min(1 - y, Math.abs(by - ay))),
  }
}

export function isFullCrop(crop: Crop): boolean {
  return crop.x <= 0.001 && crop.y <= 0.001 && crop.w >= 0.998 && crop.h >= 0.998
}

/** Trailing debounce with cancel; used for crop-adjust auto-search. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null
  const wrapped = (...args: A) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; fn(...args) }, ms)
  }
  wrapped.cancel = () => { if (timer) clearTimeout(timer); timer = null }
  wrapped.pending = () => timer !== null
  return wrapped
}
