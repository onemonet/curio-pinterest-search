// Source dedupe: same image arriving twice (mount auto-load + plugin.run,
// right-click again, re-dropped file) must occupy one rail slot.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { sourceIdentityKey, upsertSource } from '../src/lib/sources.ts'

test('identity keys by item, origin, then file name+size', () => {
  assert.equal(sourceIdentityKey({ itemId: '42', name: 'a.jpg' }), 'item:42')
  assert.equal(sourceIdentityKey({ origin: 'https://x/y.jpg', name: 'y' }), 'origin:https://x/y.jpg')
  assert.equal(
    sourceIdentityKey({ name: 'a.jpg', size: 100, modified: 7 }),
    sourceIdentityKey({ name: 'a.jpg', size: 100, modified: 7 }))
  assert.notEqual(
    sourceIdentityKey({ name: 'a.jpg', size: 100 }),
    sourceIdentityKey({ name: 'a.jpg', size: 101 }))
})

test('upsert keeps one slot for duplicate identity', () => {
  const list = []
  const a = upsertSource(list, { identity: 'item:1', key: 's1' })
  const b = upsertSource(list, { identity: 'item:1', key: 's2' })
  const c = upsertSource(list, { identity: 'item:2', key: 's3' })
  assert.equal(list.length, 2)
  assert.equal(a.added, true)
  assert.equal(b.added, false)
  assert.equal(b.source.key, 's1') // existing slot reused
  assert.equal(c.added, true)
})

test('layout CSS locks page height, only results pane scrolls', () => {
  const app = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
  const theme = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8')
  assert.match(theme, /html, body \{[^}]*overflow: hidden/)
  assert.match(theme, /#root \{[^}]*overflow: hidden/)
  assert.match(app, /\.shell \{[^}]*height: 100%[^}]*overflow: hidden/)
  assert.match(app, /\.layout \{[^}]*grid-template-rows: minmax\(0, 1fr\)/)
  assert.match(app, /\.results-pane \{[^}]*overflow-y: auto[^}]*min-height: 0/)
  assert.doesNotMatch(app, /height: 100vh/)
})
