// Validate the built plugin and assemble the installable folder at repo root
// (index.html + assets/ + bin/ + plugin.json), mirroring curio-dodophotos:
// dist/ is the validated staging copy, root files are what Curio loads.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { NETWORK_HOSTS, PERMISSIONS, PLUGIN_ID, VERSION } from '../src/lib/config.ts'

const dist = 'dist/curio-pinterest-search/'
const manifest = JSON.parse(readFileSync('plugin.json', 'utf8'))
assert.equal(manifest.id, PLUGIN_ID)
assert.equal(manifest.api, 1)
assert.equal(manifest.version, VERSION)
assert.deepEqual(manifest.permissions, [...PERMISSIONS])
assert.deepEqual(manifest.network, [...NETWORK_HOSTS])
assert.equal(manifest.windows[0].page, 'index.html')
assert.equal(manifest.settings, 'settings.html')

const entries = ['index.html', 'settings.html']
const files = readdirSync(dist + 'assets')
const used = new Set()
for (const entry of entries) {
  const html = readFileSync(dist + entry, 'utf8')
  assert.match(html, /lang="zh-CN"/)
  assert.doesNotMatch(html, /<style\b|https?:|<script(?![^>]* src=)|<script[^>]*>\s*[^<\s]/i)
  const sources = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(sources.slice(0, 2), ['/curio/ui/curio.css', '/curio/ui/curio.js'])
  for (const url of sources.slice(2)) {
    assert.match(url, /^\.\/assets\/[\w-]+\.(js|css)$/)
    used.add(url.slice(9))
  }
}
for (const asset of [...used]) {
  assert(files.includes(asset), asset)
  const bytes = readFileSync(dist + 'assets/' + asset)
  assert.doesNotMatch(bytes.toString(), /\beval\s*\(|\bnew\s+Function\s*\(|@import\s+["']https?:/)
  console.log(asset, 'bytes [raw, gzip]', [bytes.length, gzipSync(bytes).length])
  for (const m of bytes.toString().matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([\w-]+\.js)["']/g)) used.add(m[1])
}
assert.deepEqual(used, new Set(files))

const helpers = [
  'pinterest-helper-windows-amd64.exe', 'pinterest-helper-linux-amd64',
  'pinterest-helper-macos-arm64', 'pinterest-helper-macos-amd64',
]
for (const h of helpers) assert(existsSync('bin/' + h), 'missing bin/' + h + ' — run npm run build:helper')

for (const name of ['plugin.json', 'README.md', 'LICENSE']) copyFileSync(name, dist + name)
mkdirSync(dist + 'bin', { recursive: true })
mkdirSync(dist + 'icons', { recursive: true })
for (const h of helpers) copyFileSync('bin/' + h, dist + 'bin/' + h)
copyFileSync('icons/icon.png', dist + 'icons/icon.png')

mkdirSync('assets', { recursive: true })
for (const name of files) copyFileSync(dist + 'assets/' + name, 'assets/' + name)
for (const entry of entries) copyFileSync(dist + entry, entry)
for (const name of readdirSync('assets'))
  if (/^[\w-]+-[\w-]{8}\.(js|css)$/.test(name) && !used.has(name)) unlinkSync('assets/' + name)
console.log('release ok:', [...used].join(', '))
