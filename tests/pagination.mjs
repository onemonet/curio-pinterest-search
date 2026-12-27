import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadNextPage } from '../src/lib/pagination.ts'

const pin = id => ({ id: String(id) })
const state = (results, bookmark) => ({ results, bookmark, loadingMore: false, loadMoreError: '' })

test('loadNextPage 追加下一页并更新 bookmark', async () => {
  const s = state([pin(1), pin(2)], 'B1')
  const seen = []
  const outcome = await loadNextPage(s, async bookmark => {
    seen.push(bookmark)
    assert.equal(s.loadingMore, true)
    return { results: [pin(2), pin(3)], bookmark: 'B2' } // pin 2 deduped
  })
  assert.equal(outcome, 'loaded')
  assert.deepEqual(seen, ['B1'])
  assert.deepEqual(s.results.map(r => r.id), ['1', '2', '3'])
  assert.equal(s.bookmark, 'B2')
  assert.equal(s.loadingMore, false)
  assert.equal(s.loadMoreError, '')
})

test('loadNextPage 失败保留 bookmark 并暴露错误，可重试', async () => {
  const s = state([pin(1)], 'B1')
  const failed = await loadNextPage(s, async () => { throw new Error('proxy down') },
    { formatError: e => e.message })
  assert.equal(failed, 'error')
  assert.equal(s.bookmark, 'B1')
  assert.equal(s.loadMoreError, 'proxy down')
  assert.equal(s.loadingMore, false)
  assert.deepEqual(s.results.map(r => r.id), ['1'])

  const retried = await loadNextPage(s, async bookmark => {
    assert.equal(bookmark, 'B1')
    return { results: [pin(2)], bookmark: '' }
  })
  assert.equal(retried, 'end')
  assert.equal(s.loadMoreError, '')
  assert.deepEqual(s.results.map(r => r.id), ['1', '2'])
})

test('loadNextPage 结束条件清掉 bookmark 与加载状态', async () => {
  // No next bookmark.
  let s = state([pin(1)], 'B1')
  assert.equal(await loadNextPage(s, async () => ({ results: [pin(2)], bookmark: '' })), 'end')
  assert.equal(s.bookmark, '')
  assert.equal(s.loadingMore, false)

  // Same bookmark handed back: would loop forever.
  s = state([pin(1)], 'B1')
  assert.equal(await loadNextPage(s, async () => ({ results: [pin(2)], bookmark: 'B1' })), 'end')
  assert.equal(s.bookmark, '')
  assert.deepEqual(s.results.map(r => r.id), ['1', '2'])

  // Zero new results (all duplicates).
  s = state([pin(1)], 'B1')
  assert.equal(await loadNextPage(s, async () => ({ results: [pin(1)], bookmark: 'B2' })), 'end')
  assert.equal(s.bookmark, '')
  assert.equal(s.loadingMore, false)

  // Empty page.
  s = state([pin(1)], 'B1')
  assert.equal(await loadNextPage(s, async () => ({ results: [], bookmark: 'B2' })), 'end')
  assert.equal(s.bookmark, '')
})

test('loadNextPage 并发与无 bookmark 直接返回', async () => {
  const s = state([pin(1)], 'B1')
  let release
  const pending = loadNextPage(s, () => new Promise(resolve => { release = resolve }))
  assert.equal(await loadNextPage(s, async () => ({ results: [pin(9)], bookmark: '' })), 'busy')
  release({ results: [pin(2)], bookmark: '' })
  assert.equal(await pending, 'end')
  assert.deepEqual(s.results.map(r => r.id), ['1', '2'])

  const done = state([pin(1)], '')
  assert.equal(await loadNextPage(done, async () => { throw new Error('must not fetch') }), 'no-bookmark')
  assert.equal(done.loadingMore, false)
})

test('loadNextPage 新搜索取代后丢弃过期页', async () => {
  const s = state([pin(1)], 'B1')
  let current = true
  const outcome = await loadNextPage(s, async () => {
    current = false // user re-searched (crop) while page was in flight
    return { results: [pin(2)], bookmark: 'B2' }
  }, { isCurrent: () => current })
  assert.equal(outcome, 'stale')
  assert.deepEqual(s.results.map(r => r.id), ['1'])
  assert.equal(s.loadingMore, false)
})
