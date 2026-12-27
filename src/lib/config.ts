// Single source for cross-module constants. plugin.json mirrors PLUGIN_ID /
// PERMISSIONS / NETWORK_HOSTS; scripts/release.mjs asserts they stay in sync.
export const PLUGIN_ID = 'net.onemo.pinterest-search'
export const VERSION = '0.2.2'
export const PERMISSIONS = ['library.read', 'metadata.read', 'files.read', 'files.write', 'network', 'exec', 'ui'] as const
export const NETWORK_HOSTS = ['api.pinterest.com', '*.pinimg.com', 'www.pinterest.com'] as const
export const LIMITS = {
  maxImageBytes: 100 * 1024 * 1024,
  maxPixels: 72_000_000,
  uploadLongEdge: 1600, // downscale before upload; Pinterest matches fine at this size
  jpegQuality: 0.92,
  helperTimeoutSec: 30, // host kills the helper program after this
  helperWaitMs: 25_000, // page deadline for the helper job; cancels it
  fileTimeoutMs: 15_000,
  jpegTimeoutMs: 15_000,
  settingsTimeoutMs: 3_000,
  appInfoTimeoutMs: 5_000,
  helperStartTimeoutMs: 10_000,
  parallelSearches: 3,
  confirmAboveSources: 5,
} as const
// Helper binary per host platform/arch (curio.app.info()). Built by
// scripts/build-helper.sh from helper/main.go; shipped inside the plugin.
export function helperProgram(platform: string, arch: string): string | null {
  const a = arch === 'aarch64' ? 'arm64' : 'amd64'
  if (platform === 'windows') return a === 'amd64' ? 'bin/pinterest-helper-windows-amd64.exe' : null
  if (platform === 'linux') return a === 'amd64' ? 'bin/pinterest-helper-linux-amd64' : null
  if (platform === 'macos') return `bin/pinterest-helper-macos-${a}`
  return null
}
