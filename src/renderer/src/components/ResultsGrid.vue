<script setup lang="ts">
import { ref, computed, nextTick, watch } from 'vue'

/**
 * Virtualised results table shared by the SQL and Ask AI tabs.
 *
 * The SQL editor already had this; it was pulled out so that a generated query
 * renders through exactly the same component, including export and the windowed
 * row rendering that keeps large result sets responsive.
 */

const props = withDefaults(defineProps<{
  columns: string[]
  rows: any[]
  affectedRows?: number
  error?: string
  title?: string
  emptyMessage?: string
}>(), {
  affectedRows: 0,
  error: '',
  title: 'Results',
  emptyMessage: 'Execute a query to see results'
})

const viewport = ref<HTMLDivElement | null>(null)
const rowHeight = 32
const overscanRows = 10
const scrollTop = ref(0)
const viewportHeight = ref(0)

const hasResults = computed(() => props.rows.length > 0 || props.affectedRows > 0)
const visibleRowCount = computed(() => {
  const estimatedRows = Math.ceil(viewportHeight.value / rowHeight)
  return Math.max(estimatedRows + overscanRows * 2, 40)
})
const startIndex = computed(() => Math.max(0, Math.floor(scrollTop.value / rowHeight) - overscanRows))
const endIndex = computed(() => Math.min(props.rows.length, startIndex.value + visibleRowCount.value))
const visibleRows = computed(() => props.rows.slice(startIndex.value, endIndex.value))
const topSpacerHeight = computed(() => startIndex.value * rowHeight)
const bottomSpacerHeight = computed(() => Math.max(0, (props.rows.length - endIndex.value) * rowHeight))

const updateViewportMetrics = () => {
  if (!viewport.value) return
  viewportHeight.value = viewport.value.clientHeight
  scrollTop.value = viewport.value.scrollTop
}

const handleScroll = () => {
  if (!viewport.value) return
  scrollTop.value = viewport.value.scrollTop
}

const resetScroll = async () => {
  await nextTick()
  if (!viewport.value) return
  viewport.value.scrollTop = 0
  updateViewportMetrics()
}

// A new result set always starts at the top, whether it came from the SQL
// editor or from an AI answer.
watch(() => props.rows, () => {
  scrollTop.value = 0
  resetScroll()
})

defineExpose({ resetScroll })

const exportResults = (format: 'csv' | 'json') => {
  if (format === 'csv') {
    const header = props.columns.join(',')
    const body = props.rows.map(row => props.columns.map(col => JSON.stringify(row[col] ?? '')).join(','))
    download([header, ...body].join('\n'), 'results.csv', 'text/csv')
  } else {
    download(JSON.stringify(props.rows, null, 2), 'results.json', 'application/json')
  }
}

const download = (content: string, filename: string, type: string) => {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div class="results-panel">
    <div class="panel-header">
      <span>{{ title }}</span>
      <div v-if="hasResults" class="panel-actions">
        <span class="result-info">
          {{ affectedRows > 0 ? `${affectedRows} rows affected` : `${rows.length} rows` }}
        </span>
        <button class="btn btn-sm" @click="exportResults('csv')">CSV</button>
        <button class="btn btn-sm" @click="exportResults('json')">JSON</button>
      </div>
    </div>

    <div v-if="error" class="error-message">{{ error }}</div>

    <div v-else-if="hasResults" class="results-table-container">
      <div class="results-summary">
        Showing {{ visibleRows.length }} of {{ rows.length }} rows
      </div>
      <div ref="viewport" class="results-viewport" @scroll="handleScroll">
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
              <td v-for="col in columns" :key="col" :title="String(row[col] ?? '')">{{ row[col] }}</td>
            </tr>
            <tr v-if="bottomSpacerHeight > 0" aria-hidden="true" class="spacer-row">
              <td :colspan="columns.length" :style="{ height: `${bottomSpacerHeight}px` }"></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-else class="empty-results">{{ emptyMessage }}</div>
  </div>
</template>

<style scoped>
.results-panel {
  flex: 1;
  overflow: hidden;
  background: #252526;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  display: flex;
  flex-direction: column;
  min-height: 0;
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

.btn-sm {
  background: #3c3c3c;
  color: #ccc;
}

.btn-sm:hover {
  background: #4a4a4a;
}

.result-info {
  font-size: 0.7rem;
  color: #888;
}

.error-message {
  padding: 0.75rem;
  background: #3c1f1f;
  color: #f48771;
  font-size: 0.85rem;
}

.results-table-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
}

.results-summary {
  padding: 0.35rem 0.75rem;
  border-bottom: 1px solid #3c3c3c;
  color: #888;
  font-size: 0.7rem;
  background: #252526;
}

.results-viewport {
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
  border-bottom: 1px solid #3c3c3c;
  white-space: nowrap;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.results-table th {
  background: #2d2d2d;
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
  background: #2a2d2e;
}

.empty-results {
  padding: 2rem;
  text-align: center;
  color: #666;
  font-size: 0.85rem;
}
</style>
