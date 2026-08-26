<script setup lang="ts">
import { useConnectionStore } from '../stores/connection'

const connectionStore = useConnectionStore()

const emit = defineEmits<{
  'select-sql': [sql: string]
  'run-sql': [sql: string]
}>()

const selectSql = (sql: string) => {
  emit('select-sql', sql)
}

const runSql = (sql: string, event: Event) => {
  event.stopPropagation()
  emit('run-sql', sql)
}

const deleteItem = (id: number, event: Event) => {
  event.stopPropagation()
  connectionStore.deleteHistoryItem(id)
}
</script>

<template>
  <div class="query-history">
    <div class="history-header">
      <span>Query History</span>
      <button 
        v-if="connectionStore.queryHistory.length > 0"
        class="btn-clear"
        @click="connectionStore.clearQueryHistory()"
      >
        Clear
      </button>
    </div>
    <div class="history-list">
      <div 
        v-for="item in connectionStore.queryHistory" 
        :key="item.id"
        class="history-item"
        @click="selectSql(item.sql)"
      >
        <div class="history-sql">{{ item.sql }}</div>
        <div class="history-meta">
          <span>{{ item.database }}</span>
          <span>{{ new Date(item.executedAt).toLocaleString() }}</span>
        </div>
        <div class="history-actions">
          <button class="btn-run-item" @click="runSql(item.sql, $event)">▶</button>
          <button class="btn-delete-item" @click="deleteItem(item.id, $event)">×</button>
        </div>
      </div>
      <div v-if="connectionStore.queryHistory.length === 0" class="empty-history">
        No query history
      </div>
    </div>
  </div>
</template>

<style scoped>
.query-history {
  background: var(--tup-bg-panel);
  border: 1px solid var(--tup-border-strong);
  border-radius: 4px;
  display: flex;
  flex-direction: column;
  max-height: 200px;
}

.history-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.5rem 0.75rem;
  background: var(--tup-bg-raised);
  border-bottom: 1px solid var(--tup-border-strong);
  font-size: 0.8rem;
  font-weight: 600;
}

.btn-clear {
  padding: 0.2rem 0.4rem;
  background: #5a1d1d;
  border: none;
  border-radius: 3px;
  color: var(--tup-danger);
  font-size: 0.7rem;
  cursor: pointer;
}

.btn-clear:hover {
  background: #6d2424;
}

.history-list {
  flex: 1;
  overflow-y: auto;
}

.history-item {
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--tup-border-strong);
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.history-item:hover {
  background: var(--tup-bg-hover);
}

.history-item:hover .history-actions {
  opacity: 1;
}

.history-sql {
  flex: 1;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.75rem;
  color: #d4d4d4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.history-meta {
  display: flex;
  gap: 0.75rem;
  font-size: 0.65rem;
  color: #666;
}

.history-actions {
  display: flex;
  gap: 0.25rem;
  opacity: 1;
}

.btn-run-item {
  padding: 0.25rem 0.5rem;
  background: var(--tup-accent);
  border: none;
  border-radius: 3px;
  color: #0c0c0c;
  font-size: 0.8rem;
  cursor: pointer;
}

.btn-run-item:hover {
  background: var(--tup-accent-dim);
}

.btn-delete-item {
  padding: 0.2rem 0.4rem;
  background: #5a1d1d;
  border: none;
  border-radius: 3px;
  color: var(--tup-danger);
  font-size: 0.65rem;
  cursor: pointer;
}

.btn-delete-item:hover {
  background: #6d2424;
}

.empty-history {
  padding: 1rem;
  text-align: center;
  color: #666;
  font-size: 0.8rem;
}
</style>