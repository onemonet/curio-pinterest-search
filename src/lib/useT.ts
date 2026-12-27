import { ref } from 'vue'
import { subscribeLocale, t as translate, type Locale } from './i18n.ts'
import type { MessageKey } from '../locales/zh-CN.ts'

// Reactive wrapper for Vue components: reading `version` inside t() makes
// templates/computeds re-render when the locale changes. Non-component
// modules (extractor, services) import t from i18n.ts directly so the
// extractor page stays framework-free.
export const localeVersion = ref(0)
const version = localeVersion
subscribeLocale(() => { version.value++ })
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  void version.value
  return translate(key, params)
}
export type { Locale }
