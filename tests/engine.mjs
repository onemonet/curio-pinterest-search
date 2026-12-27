import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizePins, parseSearchBody, parseHelperReply, pinPageUrl, safeImageUrl, originalCandidates } from '../src/lib/engine.ts'
import { helperProgram } from '../src/lib/config.ts'
import { catalogs } from '../src/lib/i18n.ts'

test('safeImageUrl 只放行 Pinterest 域名', () => {
  assert.equal(safeImageUrl('https://i.pinimg.com/736x/a.jpg'), 'https://i.pinimg.com/736x/a.jpg')
  assert.equal(safeImageUrl('https://evil.com/a.jpg'), '')
  assert.equal(safeImageUrl('javascript:alert(1)'), '')
  assert.equal(safeImageUrl('https://user:pw@i.pinimg.com/a.jpg'), '')
})

test('normalizePins 去重、过滤、尺寸回退', () => {
  const pins = normalizePins([
    { id: 123, title: 'A', image_medium_url: 'https://i.pinimg.com/736x/a.jpg',
      image_large_url: 'https://i.pinimg.com/originals/a.jpg',
      image_medium_size_pixels: { width: 736, height: 1000 }, link: 'https://example.com/a' },
    { id: 123, image_medium_url: 'https://i.pinimg.com/736x/dup.jpg' },
    { id: 456, image_medium_url: 'https://evil.com/x.jpg' },
    { id: 'abc', image_square_url: 'https://i.pinimg.com/236x/b.jpg' },
    null, 'junk',
  ])
  assert.equal(pins.length, 2)
  assert.equal(pins[0].id, '123')
  assert.equal(pins[0].width, 736)
  assert.equal(pinPageUrl(pins[0]), 'https://www.pinterest.com/pin/123/')
  assert.equal(pins[1].width, 1)
  assert.throws(() => normalizePins({}), /invalid-list/)
})

test('parseSearchBody 分页 bookmark 与无效响应', () => {
  const page = parseSearchBody({ status: 'success', bookmark: 'NEXT',
    data: [{ id: 1, image_medium_url: 'https://i.pinimg.com/736x/a.jpg' }] })
  assert.equal(page.results.length, 1)
  assert.equal(page.bookmark, 'NEXT')
  assert.equal(parseSearchBody({ status: 'success', bookmark: '-end-', data: [] }).bookmark, '')
  assert.throws(() => parseSearchBody({ status: 'fail', data: [] }), /invalid-response/)
})

test('originalCandidates png 优先', () => {
  assert.deepEqual(originalCandidates('https://i.pinimg.com/736x/ab/cd.jpg'), [
    'https://i.pinimg.com/originals/ab/cd.png',
    'https://i.pinimg.com/originals/ab/cd.jpg',
  ])
  assert.deepEqual(originalCandidates('https://evil.com/736x/a.jpg'), [])
})

test('helperProgram 平台映射', () => {
  assert.equal(helperProgram('windows', 'x86_64'), 'bin/pinterest-helper-windows-amd64.exe')
  assert.equal(helperProgram('linux', 'x86_64'), 'bin/pinterest-helper-linux-amd64')
  assert.equal(helperProgram('macos', 'aarch64'), 'bin/pinterest-helper-macos-arm64')
  assert.equal(helperProgram('macos', 'x86_64'), 'bin/pinterest-helper-macos-amd64')
  assert.equal(helperProgram('windows', 'aarch64'), null)
})

test('zh/en 文案键与占位符一致', () => {
  assert.deepEqual(Object.keys(catalogs.en).sort(), Object.keys(catalogs['zh-CN']).sort())
  for (const key of Object.keys(catalogs.en)) {
    const ph = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
    assert.deepEqual(ph(catalogs.en[key]), ph(catalogs['zh-CN'][key]), key)
  }
})


test('parseHelperReply 防御性解析', () => {
  assert.equal(parseHelperReply('{"ok":true,"status":200}').ok, true)
  assert.equal(parseHelperReply('noise line\n{"ok":false,"error":"x"}').error, 'x')
  assert.equal(parseHelperReply('prefix {"ok":true,"body":{"a":"} not end"}} suffix').body.a, '} not end')
  assert.equal(parseHelperReply('{"ok":true,"body":{"annotations":[]'), null)
  assert.equal(parseHelperReply(''), null)
})

test('parseSearchBody 接受助手裁剪后的 body', () => {
  const page = parseSearchBody({ status: 'success', bookmark: 'NEXT', data: [
    { id: 123, title: 'A', link: 'https://example.com/a',
      image_medium_url: 'https://i.pinimg.com/736x/a.jpg',
      image_large_url: 'https://i.pinimg.com/originals/a.jpg',
      image_square_url: 'https://i.pinimg.com/236x/a.jpg',
      image_medium_size_pixels: { width: 736, height: 1000 } },
  ] })
  assert.equal(page.results.length, 1)
  assert.equal(page.results[0].largeUrl, 'https://i.pinimg.com/originals/a.jpg')
  assert.equal(page.bookmark, 'NEXT')
})
