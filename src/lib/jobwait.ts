// Wait for a process.run job without wait:true. The wait-mode promise gave
// no job id, no progress and no way to cancel, and on Windows it could
// stay pending forever with the UI stuck on "searching". Here we collect
// job.output lines, finish on job.finished, poll job.get as a fallback
// (events need library.read and may be missed), and enforce a deadline
// that cancels the job. Pure/injected so tests can simulate a hanging job.
import { SearchCancelledError, StageTimeoutError } from './timeout.ts'
import type { MessageKey } from '../locales/zh-CN.ts'

export interface JobResult {
  stdout: string
  stderr: string
  code?: number | null
  error?: string | null
  state: string
}

export interface JobWaitDeps {
  /** Subscribe to output lines for any job; returns unsubscribe. */
  subscribeOutput: (cb: (e: { job: string; pipe: 'stdout' | 'stderr'; lines: string[] }) => void) => () => void
  /** Subscribe to job-finished for any job; returns unsubscribe. */
  subscribeFinished: (cb: (job: { id: string; state: string; result: unknown; error: string | null }) => void) => () => void
  getJob: (jobId: string) => Promise<{ state: string; result: unknown; error: string | null } | null>
  cancelJob: (jobId: string) => Promise<unknown>
}

export interface JobWaitOptions {
  timeoutMs: number
  pollMs?: number
  stage?: MessageKey
  signal?: AbortSignal
  onStderrLine?: (line: string) => void
}

function resultFields(result: unknown): { stdout?: string; stderr?: string; code?: number | null } {
  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>
    return {
      stdout: typeof r.stdout === 'string' ? r.stdout : undefined,
      stderr: typeof r.stderr === 'string' ? r.stderr : undefined,
      code: typeof r.code === 'number' || r.code === null ? r.code as number | null : undefined,
    }
  }
  return {}
}

/**
 * Start collecting output BEFORE the job id is known (events can fire
 * between process.run returning and subscribing), then bind to the id.
 * Usage: const waiter = collectJob(deps); const { job } = await run();
 *        const result = await waiter.wait(job, options)
 */
export function collectJob(deps: JobWaitDeps) {
  const stdoutLines: { job: string; lines: string[] }[] = []
  const stderrLines: { job: string; lines: string[] }[] = []
  let finishedJob: { id: string; state: string; result: unknown; error: string | null } | null = null
  let wake: (() => void) | null = null
  let stderrCb: ((line: string) => void) | undefined
  let boundJobId = ''

  const unsubOutput = deps.subscribeOutput(e => {
    const bucket = e.pipe === 'stdout' ? stdoutLines : stderrLines
    bucket.push({ job: e.job, lines: e.lines })
    if (e.pipe === 'stderr' && e.job === boundJobId && e.lines.length)
      stderrCb?.(e.lines[e.lines.length - 1])
  })
  const unsubFinished = deps.subscribeFinished(job => {
    if (job.id === boundJobId) { finishedJob = job; wake?.() }
    else if (!boundJobId) { finishedJob = job } // bound later; wait() checks id
  })

  function collected(jobId: string, bucket: { job: string; lines: string[] }[]): string {
    return bucket.filter(b => b.job === jobId).flatMap(b => b.lines).join('\n')
  }

  async function wait(jobId: string, options: JobWaitOptions): Promise<JobResult> {
    boundJobId = jobId
    stderrCb = options.onStderrLine
    const stage = options.stage ?? 'stage.uploading'
    const deadline = Date.now() + options.timeoutMs
    const pollMs = options.pollMs ?? 400
    try {
      for (;;) {
        if (options.signal?.aborted) {
          await deps.cancelJob(jobId).catch(() => {})
          throw new SearchCancelledError()
        }
        const done = finishedJob && finishedJob.id === jobId ? finishedJob : null
        if (done) {
          const fields = resultFields(done.result)
          return {
            stdout: fields.stdout ?? collected(jobId, stdoutLines),
            stderr: fields.stderr ?? collected(jobId, stderrLines),
            code: fields.code,
            error: done.error,
            state: done.state,
          }
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          await deps.cancelJob(jobId).catch(() => {})
          throw new StageTimeoutError(stage, Math.round(options.timeoutMs / 1000))
        }
        // Sleep until job.finished wakes us or the poll interval passes,
        // then check job.get in case the event was missed.
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, Math.min(pollMs, remaining))
          wake = () => { clearTimeout(timer); resolve() }
        })
        wake = null
        if (finishedJob && finishedJob.id === jobId) continue
        const job = await deps.getJob(jobId).catch(() => null)
        if (job && job.state !== 'running') {
          const fields = resultFields(job.result)
          return {
            stdout: fields.stdout ?? collected(jobId, stdoutLines),
            stderr: fields.stderr ?? collected(jobId, stderrLines),
            code: fields.code,
            error: job.error,
            state: job.state,
          }
        }
      }
    } finally {
      unsubOutput()
      unsubFinished()
    }
  }

  return { wait, dispose: () => { unsubOutput(); unsubFinished() } }
}
