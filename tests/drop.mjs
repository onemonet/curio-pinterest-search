import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDrop, fileUrlToPath, isImageDrag } from '../src/lib/drop.ts'

function dt({ types = [], data = {}, files = [] } = {}) {
  return { types, files, getData: t => data[t] ?? '' }
}

test('explorer files pass through, non-images filtered', () => {
  const img = { name: 'a.jpg', type: 'image/jpeg' }
  const txt = { name: 'b.txt', type: 'text/plain' }
  const p = parseDrop(dt({ types: ['Files'], files: [img, txt] }))
  assert.deepEqual(p.files, [img])
  assert.equal(p.opaque, false)
})

test('uri-list file:// windows path decoded', () => {
  const p = parseDrop(dt({
    types: ['text/uri-list'],
    data: { 'text/uri-list': 'file:///E:/photos/%E6%B5%B7%E6%8A%A5%201.jpg\r\n# comment\r\n' },
  }))
  assert.deepEqual(p.filePaths, ['E:\\photos\\海报 1.jpg'])
})

test('uri-list http url and html img src', () => {
  const p1 = parseDrop(dt({ types: ['text/uri-list'],
    data: { 'text/uri-list': 'https://i.pinimg.com/736x/a.jpg' } }))
  assert.deepEqual(p1.urls, ['https://i.pinimg.com/736x/a.jpg'])
  const p2 = parseDrop(dt({ types: ['text/html'],
    data: { 'text/html': '<img src="https://x.com/a.jpg?x=1&amp;y=2">' } }))
  assert.deepEqual(p2.urls, ['https://x.com/a.jpg?x=1&y=2'])
})

test('opaque custom type falls back to selection', () => {
  const p = parseDrop(dt({ types: ['application/x-curio-items'] }))
  assert.equal(p.opaque, true)
  assert.equal(isImageDrag(dt({ types: ['application/x-curio-items'] })), true)
  assert.equal(isImageDrag(dt({ types: [] })), false)
})

test('fileUrlToPath posix and UNC', () => {
  assert.equal(fileUrlToPath('file:///home/u/a%20b.png'), '/home/u/a b.png')
  assert.equal(fileUrlToPath('file://server/share/a.jpg'), '//server/share/a.jpg')
  assert.equal(fileUrlToPath('https://x.com/a.jpg'), null)
})
