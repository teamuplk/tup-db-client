<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { useConnectionStore } from '../stores/connection'
import QueryHistory from './QueryHistory.vue'

/**
 * The hand written SQL path: the editor, the run button, and the history
 * sidebar. Split out of QueryEditor so the Ask AI tab could take its place
 * without changing how either behaves.
 *
 * The draft is owned by the parent so that switching tabs and back does not
 * discard what the user had typed.
 */

const sql = defineModel<string>({ default: '' })

const emit = defineEmits<{
  results: [payload: { columns: string[]; rows: any[]; affectedRows: number }]
  error: [message: string]
}>()

const connectionStore = useConnectionStore()
const loading = ref(false)

onMounted(async () => {
  if (connectionStore.activeConnection?.config.id) {
    await connectionStore.loadQueryHistory(connectionStore.activeConnection.config.id)
  }
})

watch(() => connectionStore.activeConnection, async (newVal) => {
  if (newVal?.config.id) {
    await connectionStore.loadQueryHistory(newVal.config.id)
  }
})

const run = async (query: string, recordHistory: boolean) => {
  if (!connectionStore.hasActiveConnection) {
    emit('error', 'No active connection')
    return
  }
  if (!query.trim()) {
    emit('error', 'Please enter a SQL query')
    return
  }
  if (!connectionStore.currentDatabase) {
    emit('error', 'Please select a database first')
    return
  }

  loading.value = true

  try {
    const connId = connectionStore.activeConnection!.config.id!
    const db = connectionStore.currentDatabase
    const result = recordHistory
      ? await connectionStore.executeQuery(connId, db, query)
      : await connectionStore.executeQueryNoHistory(connId, db, query)

    emit('results', result)
    emit('error', '')

    if (recordHistory) {
      await connectionStore.loadQueryHistory(connId)
    }
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    loading.value = false
  }
}

const executeQuery = () => {
  run(sql.value, true)
}

const handleSelectSql = (selectedSql: string) => {
  sql.value = selectedSql
}

const handleRunSql = (selectedSql: string) => {
  sql.value = selectedSql
  run(selectedSql, false)
}
</script>

<template>
  <div class="sql-tab">
    <div class="editor-panel">
      <div class="panel-header">
        <span>SQL Query</span>
        <div class="panel-actions">
          <button
            class="btn btn-run"
            :disabled="loading || !connectionStore.hasActiveConnection"
            @click="executeQuery"
          >
            {{ loading ? 'Running...' : '▶ Run' }}
          </button>
        </div>
      </div>
      <textarea
        v-model="sql"
        class="sql-input"
        placeholder="SELECT * FROM table_name"
        spellcheck="false"
        @keydown.ctrl.enter.prevent="executeQuery"
        @keydown.meta.enter.prevent="executeQuery"
      ></textarea>
    </div>

    <QueryHistory @select-sql="handleSelectSql" @run-sql="handleRunSql" />
  </div>
</template>

<style scoped>
.sql-tab {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 0.5rem;
  min-height: 0;
  overflow: hidden;
}

.editor-panel {
  background: #252526;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  display: flex;
  flex-direction: column;
  min-height: 100px;
  max-height: 200px;
  flex-shrink: 0;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.5rem 0.75rem;
  background: #2d2d2d;
  border-bottom: 1px solid #3c3c3c;
  font-size: 0.8rem;
  font-weight: 600;
}

.panel-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.btn {
  padding: 0.3rem 0.6rem;
  border: none;
  border-radius: 3px;
  cursor: pointer;
  font-size: 0.75rem;
}

.btn-run {
  background: #0e639c;
  color: white;
}

.btn-run:hover:not(:disabled) {
  background: #1177bb;
}

.btn-run:disabled {
  background: #444;
  color: #888;
  cursor: not-allowed;
}

.sql-input {
  flex: 1;
  background: #1e1e1e;
  color: #d4d4d4;
  border: none;
  padding: 0.75rem;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.9rem;
  resize: none;
}

.sql-input:focus {
  outline: none;
}
</style>
