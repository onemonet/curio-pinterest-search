// Stage timeouts: no await in the search flow may hang silently. Every
// stage races a deadline and fails with a stage-named, localized error.
import { t } from './i18n.ts'
import type { MessageKey } from '../locales/zh-CN.ts'

export class StageTimeoutError extends Error {
  stage: MessageKey
  seconds: number
  constructor(stage: MessageKey, seconds: number) {
    super(t('error.stageTimeout', { stage: t(stage), sec: seconds }))
    this.name = 'StageTimeoutError'
    this.stage = stage
    this.seconds = seconds
  }
}

export class SearchCancelledError extends Error {
  constructor() {
    super(t('error.cancelled'))
    this.name = 'SearchCancelledError'
  }
}

/** Race a promise against a deadline; onTimeout runs once if it fires. */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  stage: MessageKey,
  onTimeout?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { onTimeout?.() } catch { /* cancel is best-effort */ }
      reject(new StageTimeoutError(stage, Math.round(ms / 1000)))
    }, ms)
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}
