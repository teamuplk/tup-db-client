<script setup lang="ts">
import { ref } from 'vue'
import { useMcpStore } from '../stores/mcp'

const mcpStore = useMcpStore()
const showSettings = ref(false)
const portInput = ref(3456)

const toggleMcp = async () => {
  if (mcpStore.isRunning) {
    await mcpStore.stop()
  } else {
    await mcpStore.start(portInput.value)
  }
}

const copyToken = async () => {
  if (!mcpStore.token) return
  await navigator.clipboard.writeText(mcpStore.token)
}
</script>

<template>
  <div class="mcp-controls">
    <div 
      class="mcp-status" 
      :class="{ active: mcpStore.isRunning }"
      @click="showSettings = !showSettings"
    >
      MCP: {{ mcpStore.isRunning ? `Running :${mcpStore.port}` : 'Stopped' }}
    </div>
    <div v-if="showSettings" class="mcp-settings">
      <div class="setting-row">
        <label>Port:</label>
        <input 
          v-model.number="portInput" 
          type="number" 
          :disabled="mcpStore.isRunning"
          min="1024" 
          max="65535"
        />
      </div>
      <div v-if="mcpStore.token" class="token-block">
        <label>Auth Token</label>
        <div class="token-row">
          <input :value="mcpStore.token" readonly />
          <button class="btn-copy" @click="copyToken">Copy</button>
        </div>
        <div class="token-help">Send this as X-MCP-Token or Bearer token.</div>
      </div>
      <button 
        class="btn" 
        :class="mcpStore.isRunning ? 'btn-stop' : 'btn-start'"
        @click="toggleMcp"
      >
        {{ mcpStore.isRunning ? 'Stop' : 'Start' }}
      </button>
      <div v-if="mcpStore.error" class="mcp-error">{{ mcpStore.error }}</div>
    </div>
  </div>
</template>

<style scoped>
.mcp-controls {
  position: relative;
}

.mcp-status {
  padding: 0.3rem 0.6rem;
  border-radius: 4px;
  font-size: 0.75rem;
  background: var(--tup-border-strong);
  cursor: pointer;
}

.mcp-status.active {
  background: #2d5a2d;
  color: #4caf50;
}

.mcp-settings {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 0.5rem;
  background: var(--tup-bg-panel);
  border: 1px solid var(--tup-border-strong);
  border-radius: 4px;
  padding: 0.75rem;
  min-width: 320px;
  z-index: 100;
}

.setting-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.setting-row label {
  font-size: 0.75rem;
  color: #ccc;
}

.setting-row input {
  width: 80px;
  padding: 0.3rem;
  background: var(--tup-bg);
  border: 1px solid var(--tup-border-strong);
  border-radius: 3px;
  color: #d4d4d4;
  font-size: 0.8rem;
}

.setting-row input:disabled {
  color: #666;
}

.token-block {
  margin-bottom: 0.75rem;
}

.token-block label {
  display: block;
  font-size: 0.75rem;
  color: #ccc;
  margin-bottom: 0.35rem;
}

.token-row {
  display: flex;
  gap: 0.4rem;
}

.token-row input {
  flex: 1;
  min-width: 0;
  padding: 0.3rem;
  background: var(--tup-bg);
  border: 1px solid var(--tup-border-strong);
  border-radius: 3px;
  color: #d4d4d4;
  font-size: 0.75rem;
}

.btn-copy {
  padding: 0.3rem 0.5rem;
  border: 1px solid var(--tup-border-strong);
  border-radius: 3px;
  background: var(--tup-bg-raised);
  color: #d4d4d4;
  cursor: pointer;
  font-size: 0.75rem;
}

.btn-copy:hover {
  background: var(--tup-accent-dark);
}

.token-help {
  margin-top: 0.35rem;
  font-size: 0.65rem;
  color: #888;
}

.btn {
  width: 100%;
  padding: 0.4rem;
  border: none;
  border-radius: 3px;
  cursor: pointer;
  font-size: 0.8rem;
}

.btn-start {
  background: #2d5a2d;
  color: #4caf50;
}

.btn-start:hover {
  background: #3d7a3d;
}

.btn-stop {
  background: #5a1d1d;
  color: var(--tup-danger);
}

.btn-stop:hover {
  background: #6d2424;
}

.mcp-error {
  margin-top: 0.5rem;
  font-size: 0.7rem;
  color: var(--tup-danger);
}
</style>