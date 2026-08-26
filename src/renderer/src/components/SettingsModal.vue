<script setup lang="ts">
import { ref } from 'vue'
import { useConnectionStore } from '../stores/connection'

defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

const connectionStore = useConnectionStore()
const loading = ref(false)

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
  background: var(--tup-bg-panel);
  border: 1px solid var(--tup-border-strong);
  border-radius: 8px;
  width: 400px;
  max-width: 90vw;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem;
  border-bottom: 1px solid var(--tup-border-strong);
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
}

.setting-section {
  margin-bottom: 1.5rem;
}

.setting-section h3 {
  margin: 0 0 0.5rem;
  font-size: 0.95rem;
  color: var(--tup-accent);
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
</style>