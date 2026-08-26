<script setup lang="ts">
import { ref, computed, nextTick, onMounted, watch } from 'vue'
import { useConnectionStore } from '../stores/connection'
import QueryHistory from './QueryHistory.vue'

const connectionStore = useConnectionStore()
const sql = ref('')
const results = ref<any[]>([])
const columns = ref<string[]>([])
const affectedRows = ref(0)
const loading = ref(false)
const error = ref('')
const resultsViewport = ref<HTMLDivElement | null>(null)
const rowHeight = 32
const overscanRows = 10
const scrollTop = ref(0)
const viewportHeight = ref(0)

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

const hasResults = computed(() => results.value.length > 0 || affectedRows.value > 0)
const hasActive = computed(() => connectionStore.hasActiveConnection)
const visibleRowCount = computed(() => {
  const estimatedRows = Math.ceil(viewportHeight.value / rowHeight)
  return Math.max(estimatedRows + overscanRows * 2, 40)
})
const startIndex = computed(() => Math.max(0, Math.floor(scrollTop.value / rowHeight) - overscanRows))
const endIndex = computed(() => Math.min(results.value.length, startIndex.value + visibleRowCount.value))
const visibleRows = computed(() => results.value.slice(startIndex.value, endIndex.value))
const topSpacerHeight = computed(() => startIndex.value * rowHeight)
const bottomSpacerHeight = computed(() => Math.max(0, (results.value.length - endIndex.value) * rowHeight))

const updateViewportMetrics = () => {
  if (!resultsViewport.value) return
  viewportHeight.value = resultsViewport.value.clientHeight
  scrollTop.value = resultsViewport.value.scrollTop
}

const handleResultsScroll = () => {
  if (!resultsViewport.value) return
  scrollTop.value = resultsViewport.value.scrollTop
}

const resetResultsScroll = async () => {
  await nextTick()
  if (!resultsViewport.value) return
  resultsViewport.value.scrollTop = 0
  updateViewportMetrics()
}

const executeQuery = async () => {
  if (!connectionStore.hasActiveConnection) {
    error.value = 'No active connection'
    return
  }
  if (!sql.value.trim()) {
    error.value = 'Please enter a SQL query'
    return
  }
  if (!connectionStore.currentDatabase) {
    error.value = 'Please select a database first'
    return
  }
  
  loading.value = true
  error.value = ''
  
  try {
    const connId = connectionStore.activeConnection!.config.id!
    const db = connectionStore.currentDatabase
    const result = await connectionStore.executeQuery(connId, db, sql.value)
    columns.value = result.columns
    results.value = result.rows
    affectedRows.value = result.affectedRows
    
    await connectionStore.loadQueryHistory(connId)
    await resetResultsScroll()
  } catch (e: any) {
    error.value = e.message
    results.value = []
    columns.value = []
    affectedRows.value = 0
  } finally {
    loading.value = false
  }
}

const handleSelectSql = (selectedSql: string) => {
  sql.value = selectedSql
}

const handleRunSql = async (selectedSql: string) => {
  if (!connectionStore.hasActiveConnection) {
    error.value = 'No active connection'
    return
  }
  if (!connectionStore.currentDatabase) {
    error.value = 'Please select a database first'
    return
  }
  
  sql.value = selectedSql
  loading.value = true
  error.value = ''
  
  try {
    const connId = connectionStore.activeConnection!.config.id!
    const db = connectionStore.currentDatabase
    const result = await connectionStore.executeQueryNoHistory(connId, db, sql.value)
    columns.value = result.columns
    results.value = result.rows
    affectedRows.value = result.affectedRows
    await resetResultsScroll()
  } catch (e: any) {
    error.value = e.message
    results.value = []
    columns.value = []
    affectedRows.value = 0
  } finally {
    loading.value = false
  }
}

const exportResults = (format: 'csv' | 'json') => {
  if (format === 'csv') {
    const header = columns.value.join(',')
    const rows = results.value.map(row => columns.value.map(col => JSON.stringify(row[col] ?? '')).join(','))
    const csv = [header, ...rows].join('\n')
    downloadFile(csv, 'results.csv', 'text/csv')
  } else {
    const json = JSON.stringify(results.value, null, 2)
    downloadFile(json, 'results.json', 'application/json')
  }
}

const downloadFile = (content: string, filename: string, type: string) => {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div class="query-editor">
    <div class="editor-panel">
      <div class="panel-header">
        <span>SQL Query</span>
        <div class="panel-actions">
          <button class="btn btn-run" @click="executeQuery" :disabled="loading || !hasActive">
            {{ loading ? 'Running...' : '▶ Run' }}
          </button>
        </div>
      </div>
      <textarea 
        v-model="sql" 
        class="sql-input"
        placeholder="SELECT * FROM table_name"
      ></textarea>
    </div>

    <QueryHistory @select-sql="handleSelectSql" @run-sql="handleRunSql" />

    <div class="results-panel">
      <div class="panel-header">
        <span>Results</span>
        <div v-if="hasResults" class="panel-actions">
          <span class="result-info">{{ affectedRows > 0 ? `${affectedRows} rows affected` : `${results.length} rows` }}</span>
          <button class="btn btn-sm" @click="exportResults('csv')">CSV</button>
          <button class="btn btn-sm" @click="exportResults('json')">JSON</button>
        </div>
      </div>
      
      <div v-if="error" class="error-message">{{ error }}</div>
      
      <div v-else-if="hasResults" class="results-table-container">
        <div class="results-summary">
          Showing {{ visibleRows.length }} of {{ results.length }} rows
        </div>
        <div ref="resultsViewport" class="results-viewport" @scroll="handleResultsScroll">
          <table class="results-table">
          <thead>
            <tr>
              <th v-for="col in columns" :key="col">{{ col }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="topSpacerHeight > 0" aria-hidden="true" class="spacer-row">
              <td :colspan="columns.length" :style="{ height: `${topSpacerHeight}px` }"></td>
            </tr>
            <tr v-for="(row, idx) in visibleRows" :key="startIndex + idx">
              <td v-for="col in columns" :key="col">{{ row[col] }}</td>
            </tr>
            <tr v-if="bottomSpacerHeight > 0" aria-hidden="true" class="spacer-row">
              <td :colspan="columns.length" :style="{ height: `${bottomSpacerHeight}px` }"></td>
            </tr>
          </tbody>
          </table>
        </div>
      </div>
      
      <div v-else class="empty-results">
        Execute a query to see results
      </div>
    </div>
  </div>
</template>

<style scoped>
.query-editor {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 0.5rem;
  gap: 0.5rem;
  overflow: hidden;
}

.editor-panel, .results-panel {
  background: var(--tup-bg-panel);
  border: 1px solid var(--tup-border-strong);
  border-radius: 4px;
  display: flex;
  flex-direction: column;
}

.editor-panel {
  min-height: 100px;
  max-height: 200px;
}

.results-panel {
  flex: 1;
  overflow: hidden;
}

.results-summary {
  padding: 0.35rem 0.75rem;
  border-bottom: 1px solid var(--tup-border-strong);
  color: #888;
  font-size: 0.7rem;
  background: var(--tup-bg-panel);
}

.results-viewport {
  flex: 1;
  overflow: auto;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.5rem 0.75rem;
  background: var(--tup-bg-raised);
  border-bottom: 1px solid var(--tup-border-strong);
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
  background: var(--tup-accent);
  color: white;
}

.btn-run:hover:not(:disabled) {
  background: var(--tup-accent-dim);
}

.btn-run:disabled {
  background: #444;
  color: #888;
  cursor: not-allowed;
}

.btn-sm {
  background: var(--tup-border-strong);
  color: #ccc;
}

.btn-sm:hover {
  background: #4a4a4a;
}

.result-info {
  font-size: 0.7rem;
  color: #888;
}

.sql-input {
  flex: 1;
  background: var(--tup-bg);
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

.sql-input:disabled {
  color: #666;
}

.error-message {
  padding: 0.75rem;
  background: #3c1f1f;
  color: var(--tup-danger);
  font-size: 0.85rem;
}

.results-table-container {
  flex: 1;
  overflow: auto;
}

.results-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
  table-layout: fixed;
}

.results-table th, .results-table td {
  padding: 0.4rem 0.6rem;
  text-align: left;
  border-bottom: 1px solid var(--tup-border-strong);
  white-space: nowrap;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.results-table th {
  background: var(--tup-bg-raised);
  font-weight: 600;
  position: sticky;
  top: 0;
}

.results-table tr {
  height: 32px;
}

.spacer-row td {
  padding: 0;
  border-bottom: none;
  background: transparent;
}

.results-table tr:hover {
  background: var(--tup-bg-hover);
}

.empty-results {
  padding: 2rem;
  text-align: center;
  color: #666;
  font-size: 0.85rem;
}
</style>