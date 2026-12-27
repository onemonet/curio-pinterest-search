import { zhCN, type MessageKey } from '../locales/zh-CN.ts'
import { en } from '../locales/en.ts'

export type Locale = 'zh-CN' | 'en'
export type LanguagePref = 'auto' | Locale
const catalogs: Record<Locale, Record<MessageKey, string>> = { 'zh-CN': zhCN, en }

export function resolveLocale(value?: string | null): Locale {
  return value?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}
const initial = typeof navigator === 'undefined' ? 'zh-CN' : resolveLocale(navigator.language)
let current: Locale = initial
const listeners = new Set<() => void>()
export const locale = { get value() { return current } }
export function subscribeLocale(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
let preference: LanguagePref = 'auto'
let hostLanguage: string | undefined

function apply() {
  current = preference === 'auto'
    ? resolveLocale(hostLanguage ?? (typeof navigator === 'undefined' ? 'zh' : navigator.language))
    : preference
  if (typeof document !== 'undefined') document.documentElement.lang = current
  listeners.forEach(fn => fn())
}
/** Manual override from settings; 'auto' follows the Curio host language. */
export function setLanguagePref(pref: LanguagePref) { preference = pref; apply() }
/** Host display language from curio.app.info().language. */
export function setHostLanguage(language?: string | null) { hostLanguage = language ?? undefined; apply() }

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const template = catalogs[current][key] ?? catalogs.en[key] ?? key
  return params ? template.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`)) : template
}
export function formatNumber(value: number) {
  return new Intl.NumberFormat(current).format(value)
}
export function formatDate(date: Date, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(current, options).format(date)
}
export { catalogs }
