/// <reference path="../vendor/curio.d.ts" />
import { t } from './lib/i18n.ts'

type Events = {
  'plugin.beforeExit': unknown
  'app.themeChanged': Curio.Theme & { window: string }
  'job.output': { job: string; plugin: string | null; pipe: 'stdout' | 'stderr'; lines: string[] }
  'job.finished': Curio.Job
  // Action (right-click menu) opened this window with a selection payload.
  'plugin.run': unknown
}
// Page client: full Client surface plus page-local events (as in DodoPhotos).
type PageClient = Curio.Client & {
  on<K extends keyof Events>(event: K, callback: (event: { data: Events[K] }) => void): Curio.Subscription
}
export const curio = (Curio as unknown as { connect(): PageClient }).connect()

export function message(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('code' in error && error.code === 'not_allowed')
      return t('error.permission', { permission: 'exec / files / library' })
    if ('message' in error) return String(error.message)
  }
  return String(error)
}
