<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import InputText from 'openvue/inputtext'
import { curio, message } from './curio.ts'
import { normalizeSettings } from './lib/settings.ts'
import { t } from './lib/useT.ts'

const proxy = ref('')
const zoom = ref(30)
const status = ref('')
const ready = ref(false)
let timer: number | undefined

async function init() {
  try {
    const saved = normalizeSettings(await curio.plugin.settings.get())
    proxy.value = saved.proxy
    zoom.value = saved.zoom
  } catch (e) {
    status.value = t('settings.saveFailed', { error: message(e) })
  }
  ready.value = true
}
void init()

watch(proxy, () => {
  if (!ready.value) return
  status.value = t('settings.saving')
  clearTimeout(timer)
  timer = window.setTimeout(async () => {
    try {
      await curio.plugin.settings.set({ values: { proxy: proxy.value.trim() || null, zoom: zoom.value } })
      status.value = t('settings.saved')
    } catch (e) {
      status.value = t('settings.saveFailed', { error: message(e) })
    }
  }, 400)
})
onUnmounted(() => clearTimeout(timer))
</script>

<template>
  <section class="settings">
    <label for="proxy">{{ t('settings.proxy') }}</label>
    <InputText id="proxy" v-model="proxy" placeholder="http://127.0.0.1:7890" spellcheck="false" />
    <p class="hint">{{ t('settings.proxyHint') }}</p>
    <p class="status">{{ status }}</p>
  </section>
</template>

<style scoped>
.settings { height: 100%; overflow-y: auto; box-sizing: border-box; display: flex; flex-direction: column; gap: 8px; padding: 16px; max-width: 520px; }
.settings label { font-weight: 600; }
.hint { margin: 0; color: var(--text-muted); font-size: 13px; line-height: 1.5; }
.status { margin: 0; color: var(--text-muted); font-size: 13px; min-height: 1em; }
</style>
