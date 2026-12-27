// Regression: search results only appeared after a click.
// addSource used to return the raw object; search() mutated state/results
// through that raw reference, bypassing Vue's reactive proxy, so the view
// never re-rendered until an unrelated click forced one.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { effect, ref } from 'vue'
import test from 'node:test'

test('mutating through the returned source reference re-renders without a click', () => {
  const sources = ref([])
  const activeKey = ref('')
  // Mirrors App.vue addSource after the fix.
  function addSource(partial) {
    const source = { key: 's1', results: [], state: 'idle', ...partial }
    sources.value.push(source)
    if (!activeKey.value) activeKey.value = source.key
    return sources.value[sources.value.length - 1]
  }
  const target = addSource({ name: 'a.png' })

  let renders = 0
  let seen = ''
  effect(() => {
    renders++
    const active = sources.value.find(s => s.key === activeKey.value)
    seen = active ? `${active.state}:${active.results.length}` : 'none'
  })
  assert.equal(seen, 'idle:0')

  // Simulate search() completing: mutations only, no click / no other refs.
  target.state = 'loading'
  target.results = [{ id: '1' }, { id: '2' }]
  target.state = 'done'

  assert.equal(seen, 'done:2')
  assert.ok(renders > 1, 'effect re-ran on mutation')
})

test('App.vue keeps the proxy-return and proxy-resolve guards', () => {
  const app = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
  assert.match(app, /return sources\.value\.find\(x => x\.key === stored\.key\)/)
  assert.match(app, /const source = sources\.value\.find\(s => s\.key === input\.key\)/)
})
