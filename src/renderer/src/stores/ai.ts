import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export interface AiStep {
  label: string
  detail: string
}

export interface AiConfigView {
  baseUrl: string
  model: string
  hasApiKey: boolean
}

export interface AiAnswer {
  question: string
  sql: string
  explanation: string
  result: { columns: string[]; rows: any[]; affectedRows: number } | null
  error: string | null
}

type AiBridge = Window['api']['ai']

const BRIDGE_MISSING =
  'The AI bridge is not available yet. Quit and restart the app so the preload script reloads.'

export const useAiStore = defineStore('ai', () => {
  const config = ref<AiConfigView>({ baseUrl: '', model: '', hasApiKey: false })
  const question = ref('')
  const asking = ref(false)
  const steps = ref<AiStep[]>([])
  const answer = ref<AiAnswer | null>(null)
  const error = ref('')
  const lastSql = ref('')

  // Held per store instance rather than at module scope, so one instance
  // tearing down its subscription cannot silence another's.
  let unsubscribe: (() => void) | null = null

  // Incremented on every ask/cancel so a superseded request that settles late
  // (after cancel, or after a newer ask started) cannot overwrite state.
  let askGeneration = 0

  // Keyless local providers (Ollama on localhost) need no API key; this
  // mirrors isLocalBaseUrl in the main process.
  function isLocalBaseUrl(baseUrl: string): boolean {
    try {
      const { hostname } = new URL(baseUrl)
      return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname)
    } catch {
      return false
    }
  }

  const isConfigured = computed(
    () => config.value.hasApiKey || isLocalBaseUrl(config.value.baseUrl)
  )

  /**
   * The preload bridge is attached to the window at creation and is not hot
   * reloaded, so a renderer hot reload can leave it behind the running main
   * process. Guarding here turns that into a clear instruction instead of a
   * `Cannot read properties of undefined` TypeError.
   */
  function bridge(): AiBridge | null {
    return window.api?.ai ?? null
  }

  // Progress arrives over IPC while the main process runs its tool loop.
  function listenForProgress(generation: number) {
    stopListening()
    const api = bridge()
    if (!api?.onProgress) return
    unsubscribe = api.onProgress(step => {
      if (generation !== askGeneration || !asking.value) return
      steps.value.push(step)
    })
  }

  function stopListening() {
    unsubscribe?.()
    unsubscribe = null
  }

  async function loadConfig() {
    const api = bridge()
    if (!api) return
    config.value = await api.getConfig()
  }

  async function saveConfig(next: { baseUrl?: string; model?: string; apiKey?: string; clearApiKey?: boolean }) {
    const api = bridge()
    if (!api) return config.value
    config.value = await api.setConfig(next)
    return config.value
  }

  async function testConfig(next: { baseUrl?: string; model?: string; apiKey?: string; clearApiKey?: boolean }) {
    const api = bridge()
    if (!api) return { success: false, error: BRIDGE_MISSING }
    return await api.testConfig(next)
  }

  async function ask(connectionId: string, database: string) {
    if (asking.value) return
    const trimmed = question.value.trim()
    if (!trimmed || !connectionId || !database) return

    const api = bridge()
    if (!api) {
      error.value = BRIDGE_MISSING
      return
    }

    const generation = ++askGeneration
    asking.value = true
    error.value = ''
    steps.value = []
    answer.value = null
    lastSql.value = ''

    listenForProgress(generation)

    try {
      const result = await api.ask({ question: trimmed, connectionId, database })
      // Superseded by a cancel or a newer ask while in flight: drop the late
      // result instead of overwriting the state that replaced it.
      if (generation !== askGeneration) return
      if (result.error) {
        error.value = result.error
      } else {
        answer.value = {
          question: result.question,
          sql: result.sql,
          explanation: result.explanation,
          result: result.result,
          error: null
        }
        lastSql.value = result.sql
      }
    } catch (e: any) {
      if (generation !== askGeneration) return
      error.value = e?.message || 'The AI request failed.'
    } finally {
      if (generation !== askGeneration) return
      asking.value = false
      // The stream stops when the request settles; drop the listener so it
      // cannot leak across questions.
      setTimeout(stopListening, 0)
    }
  }

  async function cancel() {
    const api = bridge()
    askGeneration++
    asking.value = false
    error.value = 'Cancelled.'
    stopListening()
    await api?.cancel()
  }

  function clear() {
    question.value = ''
    answer.value = null
    steps.value = []
    error.value = ''
    lastSql.value = ''
  }

  return {
    config,
    question,
    asking,
    steps,
    answer,
    error,
    lastSql,
    isConfigured,
    loadConfig,
    saveConfig,
    testConfig,
    ask,
    cancel,
    clear,
    stopListening
  }
})
