<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useConnectionStore } from '../stores/connection'
import { useAiStore } from '../stores/ai'

defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

const connectionStore = useConnectionStore()
const aiStore = useAiStore()
const loading = ref(false)

const baseUrl = ref('')
const model = ref('')
// Write only: the stored key is never sent to the renderer, so the field stays
// blank and a filled value here replaces whatever is already saved.
const apiKey = ref('')
const aiStatus = ref<'idle' | 'testing' | 'ok' | 'failed'>('idle')
const aiError = ref('')

// The preload bridge is not hot reloaded, so a renderer-only update can leave
// the app without the AI namespace until it is fully restarted.
const aiBridgeAvailable = computed(() => !!window.api?.ai)

onMounted(async () => {
  try {
    await aiStore.loadConfig()
  } catch {
    // Leave the fields blank; saveConfig reports the missing bridge.
  }
  baseUrl.value = aiStore.config.baseUrl
  model.value = aiStore.config.model
})

const clearHistory = async () => {
  if (!confirm('Are you sure you want to clear all query history?')) return
  loading.value = true
  try {
    await connectionStore.clearAllQueryHistory()
    emit('update:show', false)
  } finally {
    loading.value = false
  }
}

const clearConnections = async () => {
  if (!confirm('Are you sure you want to close all database connections? This will disconnect any active connections.')) return
  loading.value = true
  try {
    await connectionStore.clearAllConnections()
    emit('update:show', false)
  } finally {
    loading.value = false
  }
}

const saveAiConfig = async () => {
  aiStatus.value = 'testing'
  aiError.value = ''

  const payload = {
    baseUrl: baseUrl.value.trim(),
    model: model.value.trim(),
    ...(apiKey.value.trim() ? { apiKey: apiKey.value.trim() } : {})
  }

  try {
    // Saving first means the connection test runs against what was persisted,
    // so a key typed here is validated exactly as it will be used.
    await aiStore.saveConfig(payload)
    apiKey.value = ''

    const result = await aiStore.testConfig(payload)
    if (result.success) {
      aiStatus.value = 'ok'
    } else {
      aiStatus.value = 'failed'
      aiError.value = result.error || 'The provider could not be reached.'
    }
  } catch (e: any) {
    // Without this the button stays on "Testing..." with nothing on screen.
    // Encrypting the key throws outright when the OS keychain is unavailable.
    aiStatus.value = 'failed'
    aiError.value = e?.message || 'The AI settings could not be saved.'
  }
}

const removeAiKey = async () => {
  aiStatus.value = 'idle'
  aiError.value = ''
  try {
    await aiStore.saveConfig({ clearApiKey: true })
    apiKey.value = ''
  } catch (e: any) {
    aiStatus.value = 'failed'
    aiError.value = e?.message || 'The saved API key could not be removed.'
  }
}
</script>

<template>
  <div v-if="show" class="modal-overlay" @click.self="emit('update:show', false)">
    <div class="modal">
      <div class="modal-header">
        <h2>Settings</h2>
        <button class="close-btn" @click="emit('update:show', false)">&times;</button>
      </div>
      <div class="modal-body">
        <div class="setting-section">
          <h3>Query History</h3>
          <p>Clear all stored query history across all connections.</p>
          <button class="btn btn-danger" :disabled="loading" @click="clearHistory">
            Clear All History
          </button>
        </div>
        <div class="setting-section">
          <h3>Connection Cache</h3>
          <p>Close all active database connections. You'll need to reconnect to use database features.</p>
          <button class="btn btn-danger" :disabled="loading" @click="clearConnections">
            Clear All Connections
          </button>
        </div>
        <div class="setting-section">
          <h3>AI</h3>
          <p>
            Ask questions in plain language from the Query Editor. Any OpenAI
            compatible provider works — OpenAI, Groq, OpenRouter, or a local
            Ollama or LM Studio instance (a local base URL needs no key). The
            key is encrypted on this machine and is never sent anywhere but
            the provider you name here. Note that your question, the table
            schema, and query result rows are sent to that provider when you
            ask a question.
          </p>
          <label class="field">
            <span>Base URL</span>
            <input v-model="baseUrl" type="text" placeholder="https://api.openai.com/v1" spellcheck="false" />
          </label>
          <label class="field">
            <span>Model</span>
            <input v-model="model" type="text" placeholder="gpt-4o-mini" spellcheck="false" />
          </label>
          <label class="field">
            <span>API Key</span>
            <input
              v-model="apiKey"
              type="password"
              :placeholder="aiStore.config.hasApiKey ? 'Saved — type a new key to replace it' : 'Paste your API key'"
              spellcheck="false"
              autocomplete="off"
            />
          </label>
          <button class="btn btn-primary" :disabled="aiStatus === 'testing'" @click="saveAiConfig">
            {{ aiStatus === 'testing' ? 'Testing...' : 'Save and Test' }}
          </button>
          <button
            v-if="aiStore.config.hasApiKey"
            class="btn btn-danger"
            :disabled="aiStatus === 'testing'"
            @click="removeAiKey"
          >
            Remove Saved Key
          </button>
          <p v-if="aiStatus === 'ok'" class="ai-ok">Connected. Ask AI is ready.</p>
          <p v-if="aiStatus === 'failed'" class="ai-error">{{ aiError }}</p>
          <p v-if="!aiBridgeAvailable" class="ai-error">
            The AI settings need a full app restart. Close the window entirely
            (⌘Q) and reopen the app, then try again.
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.modal {
  background: #252526;
  border: 1px solid #3c3c3c;
  border-radius: 8px;
  width: 400px;
  max-width: 90vw;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem;
  border-bottom: 1px solid #3c3c3c;
}

.modal-header h2 {
  margin: 0;
  font-size: 1.1rem;
  color: #e0e0e0;
}

.close-btn {
  background: none;
  border: none;
  color: #858585;
  font-size: 1.5rem;
  cursor: pointer;
  line-height: 1;
}

.close-btn:hover {
  color: #e0e0e0;
}

.modal-body {
  padding: 1rem;
  overflow-y: auto;
}

.setting-section {
  margin-bottom: 1.5rem;
}

.setting-section h3 {
  margin: 0 0 0.5rem;
  font-size: 0.95rem;
  color: #4fc3f7;
}

.setting-section p {
  margin: 0 0 0.75rem;
  font-size: 0.8rem;
  color: #858585;
}

.btn {
  padding: 0.5rem 1rem;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85rem;
}

.btn-danger {
  background: #c53030;
  color: white;
}

.btn-danger:hover {
  background: #e53e3e;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background: #0e639c;
  color: white;
}

.btn-primary:hover:not(:disabled) {
  background: #1177bb;
}

.field {
  display: block;
  margin-bottom: 0.6rem;
}

.field span {
  display: block;
  font-size: 0.75rem;
  color: #858585;
  margin-bottom: 0.2rem;
}

.field input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.4rem 0.5rem;
  background: #1e1e1e;
  color: #d4d4d4;
  border: 1px solid #3c3c3c;
  border-radius: 3px;
  font-size: 0.8rem;
}

.field input:focus {
  outline: none;
  border-color: #0e639c;
}

.ai-ok {
  color: #6fbf73;
  font-size: 0.75rem;
}

.ai-error {
  color: #f48771;
  font-size: 0.75rem;
  white-space: pre-wrap;
}
</style>