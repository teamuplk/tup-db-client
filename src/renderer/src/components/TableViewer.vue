<script setup lang="ts">
import { ref, computed } from 'vue'
import { useConnectionStore } from '../stores/connection'
import FilterBuilder from './FilterBuilder.vue'
import RecordSidePanel from './RecordSidePanel.vue'

const connectionStore = useConnectionStore()

const inlineEdit = ref<{ rowIndex: number; column: string } | null>(null)
const editValue = ref('')
const originalValue = ref('')
const showSidePanel = ref(false)
const sidePanelMode = ref<'add' | 'edit'>('edit')
const selectedRecord = ref<any>(null)

const inlineEditableColumns = computed(() => {
  return connectionStore.tableMetadata
    ?.filter(col => {
      const type = col.Type?.toLowerCase() || ''
      return type.startsWith('varchar') ||
             type.startsWith('char') ||
             type.startsWith('int') ||
             type.startsWith('bigint') ||
             type.startsWith('smallint') ||
             type.startsWith('tinyint') ||
             type.startsWith('mediumint') ||
             type.startsWith('decimal') ||
             type.startsWith('float') ||
             type.startsWith('double') ||
             type.startsWith('bool')
    })
    .map(col => col.Field) || []
})

function isInlineEditable(rowIndex: number, column: string): boolean {
  return inlineEdit.value?.rowIndex === rowIndex && inlineEdit.value?.column === column
}

function startInlineEdit(rowIndex: number, column: string, value: any) {
  if (!inlineEditableColumns.value.includes(column)) return
  inlineEdit.value = { rowIndex, column }
  editValue.value = value === null ? '' : String(value)
  originalValue.value = editValue.value
}

function cancelInlineEdit() {
  inlineEdit.value = null
  editValue.value = ''
  originalValue.value = ''
}

function isDateTimeColumn(column: string): boolean {
  const col = connectionStore.tableMetadata?.find(c => c.Field === column)
  if (!col) return false
  const type = col.Type?.toLowerCase() || ''
  return type.includes('datetime') || type.includes('timestamp')
}

function parseDateTimeValue(value: string): string {
  if (!value) return value
  try {
    const date = new Date(value)
    if (!isNaN(date.getTime())) {
      const y = date.getFullYear()
      const m = String(date.getMonth() + 1).padStart(2, '0')
      const d = String(date.getDate()).padStart(2, '0')
      const h = String(date.getHours()).padStart(2, '0')
      const min = String(date.getMinutes()).padStart(2, '0')
      const s = String(date.getSeconds()).padStart(2, '0')
      return `${y}-${m}-${d} ${h}:${min}:${s}`
    }
  } catch {}
  return value
}

async function saveInlineEdit() {
  if (!inlineEdit.value || !connectionStore.selectedTable) return
  const { rowIndex, column } = inlineEdit.value
  let newValue = editValue.value === '' ? null : editValue.value

  if (newValue && isDateTimeColumn(column)) {
    newValue = parseDateTimeValue(editValue.value)
  }

  const record = connectionStore.tableData.rows[rowIndex]
  const pk = connectionStore.tablePrimaryKey
  if (!pk) {
    cancelInlineEdit()
    return
  }

  try {
    const sql = `UPDATE \`${connectionStore.selectedTable}\` SET \`${column}\` = ${newValue === null ? 'NULL' : `'${String(newValue).replace(/'/g, "''")}'`} WHERE \`${pk}\` = ${typeof record[pk] === 'number' ? record[pk] : `'${record[pk]}'`}`
    await connectionStore.executeQueryNoHistory(
      connectionStore.activeConnection!.config.id!,
      connectionStore.currentDatabase,
      sql
    )
    connectionStore.tableData.rows[rowIndex][column] = editValue.value === '' ? null : editValue.value
    refreshData()
  } catch (e) {
    console.error('Failed to update:', e)
  }

  cancelInlineEdit()
}

function refreshData() {
  if (connectionStore.selectedTable) {
    connectionStore.loadTableData(connectionStore.selectedTable, false)
  }
}

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    saveInlineEdit()
  } else if (e.key === 'Escape') {
    cancelInlineEdit()
  }
}

function openSidePanel(mode: 'add' | 'edit', record?: any) {
  sidePanelMode.value = mode
  selectedRecord.value = record || null
  showSidePanel.value = true
}

function closeSidePanel() {
  showSidePanel.value = false
  selectedRecord.value = null
}

function handleRecordSaved() {
  closeSidePanel()
  refreshData()
}

function handleDelete(rowIndex: number) {
  const record = connectionStore.tableData.rows[rowIndex]
  const pk = connectionStore.tablePrimaryKey
  if (!pk || !confirm(`Delete this record?`)) return

  connectionStore.deleteRecord(rowIndex)
  refreshData()
}
</script>

<template>
  <div v-if="connectionStore.selectedTable" class="table-viewer">
    <FilterBuilder />
    <div class="panel-header">
      <span>Table: {{ connectionStore.selectedTable }}</span>
      <div class="header-actions">
        <button class="btn-add" @click="openSidePanel('add')">+ Add</button>
        <span class="row-count">{{ connectionStore.tableData.rows.length }} rows</span>
        <button 
          v-if="connectionStore.hasMoreRows" 
          class="btn-load-more"
          @click="connectionStore.loadMoreTableData"
        >
          Load More
        </button>
      </div>
    </div>
    <div class="table-container">
      <table class="data-table">
        <thead>
          <tr>
            <th v-for="col in connectionStore.tableData.columns" :key="col">{{ col }}</th>
            <th class="actions-col">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, idx) in connectionStore.tableData.rows" :key="idx" @dblclick="openSidePanel('edit', row)">
            <td 
              v-for="col in connectionStore.tableData.columns" 
              :key="col"
              :class="{ editable: inlineEditableColumns.includes(col) }"
              @click="startInlineEdit(idx, col, row[col])"
            >
              <input
                v-if="isInlineEditable(idx, col)"
                v-model="editValue"
                class="inline-input"
                @blur="saveInlineEdit"
                @keydown="handleKeyDown"
                autofocus
              />
              <span v-else class="cell-value">{{ row[col] === null ? 'NULL' : row[col] }}</span>
            </td>
            <td class="actions-cell">
              <button class="btn-icon" title="Edit" @click.stop="openSidePanel('edit', row)">✎</button>
              <button class="btn-icon btn-delete" title="Delete" @click.stop="handleDelete(idx)">✕</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <RecordSidePanel
      v-if="showSidePanel"
      :mode="sidePanelMode"
      :record="selectedRecord"
      @close="closeSidePanel"
      @saved="handleRecordSaved"
    />
  </div>
</template>

<style scoped>
.table-viewer {
  background: var(--tup-bg-panel);
  border: 1px solid var(--tup-border-strong);
  border-radius: 4px;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  position: relative;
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

.header-actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.btn-add {
  padding: 0.25rem 0.5rem;
  background: var(--tup-accent);
  border: none;
  border-radius: 3px;
  color: white;
  font-size: 0.7rem;
  cursor: pointer;
}

.btn-add:hover {
  background: var(--tup-accent-dim);
}

.row-count {
  font-size: 0.7rem;
  color: #888;
  font-weight: normal;
}

.btn-load-more {
  padding: 0.25rem 0.5rem;
  background: var(--tup-accent);
  border: none;
  border-radius: 3px;
  color: white;
  font-size: 0.7rem;
  cursor: pointer;
}

.btn-load-more:hover {
  background: var(--tup-accent-dim);
}

.table-container {
  flex: 1;
  overflow: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
}

.data-table th, .data-table td {
  padding: 0.4rem 0.6rem;
  text-align: left;
  border-bottom: 1px solid var(--tup-border-strong);
  white-space: nowrap;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.data-table th {
  background: var(--tup-bg-raised);
  font-weight: 600;
  position: sticky;
  top: 0;
}

.data-table tr:hover {
  background: var(--tup-bg-hover);
}

.data-table td {
  cursor: pointer;
}

.data-table td:hover {
  background: #262626;
}

.cell-value {
  display: block;
}

.inline-input {
  width: 100%;
  padding: 0.2rem;
  background: var(--tup-bg);
  border: 1px solid var(--tup-accent);
  border-radius: 2px;
  color: white;
  font-size: 0.8rem;
  outline: none;
  cursor: text;
}

.actions-col {
  width: 80px;
  text-align: center;
}

.actions-cell {
  text-align: center;
  white-space: nowrap;
}

.btn-icon {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 0.9rem;
  padding: 0.2rem 0.3rem;
  opacity: 0.5;
  transition: opacity 0.2s;
}

tr:hover .btn-icon {
  opacity: 1;
}

.btn-icon:hover {
  opacity: 1;
}

.btn-delete:hover {
  color: #f44336;
}
</style>