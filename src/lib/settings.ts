// Plugin settings (curio.plugin.settings, per computer): proxy override
// (empty = auto: env vars, then Windows system proxy) and the result
// zoom slider position (0..100, Eagle-style top bar).
export interface Settings { proxy: string; zoom: number }
export const DEFAULT_ZOOM = 30
export function normalizeSettings(raw?: Record<string, unknown> | null): Settings {
  const zoom = typeof raw?.zoom === 'number' && Number.isFinite(raw.zoom)
    ? Math.min(100, Math.max(0, Math.round(raw.zoom)))
    : DEFAULT_ZOOM
  return { proxy: typeof raw?.proxy === 'string' ? raw.proxy.trim() : '', zoom }
}
