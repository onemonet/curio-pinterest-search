import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withTimeout, StageTimeoutError, SearchCancelledError } from '../src/lib/timeout.ts'
import { collectJob } from '../src/lib/jobwait.ts'

test('withTimeout 正常 resolve / 拒绝透传', async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 1000, 'stage.uploading'), 42)
  await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 1000, 'stage.uploading'), /boom/)
})

test('withTimeout 挂起时阶段命名超时并触发 onTimeout', async () => {
  let cancelled = false
  const hanging = new Promise(() => {}) // never resolves, like the Windows hang
  const started = Date.now()
  await assert.rejects(
    withTimeout(hanging, 40, 'stage.uploading', () => { cancelled = true }),
    (e) => e instanceof StageTimeoutError && /上传搜索|Uploading/.test(e.message),
  )
  assert.equal(cancelled, true)
  assert.ok(Date.now() - started < 1000)
})

function fakeDeps(overrides = {}) {
  const outputCbs = new Set()
  const finishedCbs = new Set()
  const deps = {
    cancelled: [],
    subscribeOutput: cb => { outputCbs.add(cb); return () => outputCbs.delete(cb) },
    subscribeFinished: cb => { finishedCbs.add(cb); return () => finishedCbs.delete(cb) },
    getJob: async () => ({ state: 'running', result: null, error: null }),
    cancelJob: async id => { deps.cancelled.push(id) },
    emitOutput: e => outputCbs.forEach(cb => cb(e)),
    emitFinished: j => finishedCbs.forEach(cb => cb(j)),
    ...overrides,
  }
  return deps
}

test('collectJob 挂起的 job 在期限内超时并被取消', async () => {
  const deps = fakeDeps()
  const waiter = collectJob(deps)
  const started = Date.now()
  await assert.rejects(
    waiter.wait('job1', { timeoutMs: 80, pollMs: 20 }),
    (e) => e instanceof StageTimeoutError,
  )
  assert.deepEqual(deps.cancelled, ['job1'])
  assert.ok(Date.now() - started < 1000)
})

test('collectJob job.finished 事件收尾并收集 stdout/stderr 进度', async () => {
  const deps = fakeDeps()
  const waiter = collectJob(deps)
  const progress = []
  const promise = waiter.wait('job2', { timeoutMs: 2000, pollMs: 20, onStderrLine: l => progress.push(l) })
  deps.emitOutput({ job: 'job2', pipe: 'stderr', lines: ['proxy: http://127.0.0.1:7890 (Windows system proxy)'] })
  deps.emitOutput({ job: 'other', pipe: 'stdout', lines: ['{"ok":false}'] })
  deps.emitOutput({ job: 'job2', pipe: 'stdout', lines: ['{"ok":true,"status":200}'] })
  deps.emitFinished({ id: 'job2', state: 'done', result: null, error: null })
  const result = await promise
  assert.equal(result.stdout, '{"ok":true,"status":200}')
  assert.match(result.stderr, /7890/)
  assert.deepEqual(progress, ['proxy: http://127.0.0.1:7890 (Windows system proxy)'])
  assert.deepEqual(deps.cancelled, [])
})

test('collectJob 事件丢失时 job.get 轮询兜底', async () => {
  let polls = 0
  const deps = fakeDeps({
    getJob: async () => (++polls >= 2
      ? { state: 'done', result: { code: 0, stdout: '{"ok":true}', stderr: '' }, error: null }
      : { state: 'running', result: null, error: null }),
  })
  const waiter = collectJob(deps)
  const result = await waiter.wait('job3', { timeoutMs: 2000, pollMs: 10 })
  assert.equal(result.stdout, '{"ok":true}')
  assert.equal(result.code, 0)
})

test('collectJob 用户取消立即取消 job 并抛 Cancelled', async () => {
  const deps = fakeDeps()
  const waiter = collectJob(deps)
  const controller = new AbortController()
  const promise = waiter.wait('job4', { timeoutMs: 5000, pollMs: 10, signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(promise, (e) => e instanceof SearchCancelledError)
  assert.deepEqual(deps.cancelled, ['job4'])
})
