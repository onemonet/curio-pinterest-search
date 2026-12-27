// Plugin settings (curio.plugin.settings, per computer). Only the proxy
// override for now; empty means auto (env vars, then Windows system proxy).
export interface Settings { proxy: string }
export function normalizeSettings(raw?: Record<string, unknown> | null): Settings {
  return { proxy: typeof raw?.proxy === 'string' ? raw.proxy.trim() : '' }
}
