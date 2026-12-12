<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useConnectionStore } from '../stores/connection'
import { useAiStore } from '../stores/ai'
import SqlEditorTab from './SqlEditorTab.vue'
import AskAiPanel from './AskAiPanel.vue'
import ResultsGrid from './ResultsGrid.vue'

/**
 * The Query Editor section now offers two tabs: the hand written SQL editor
 * and the natural language Ask AI panel. Both render their rows through the
 * same ResultsGrid component, so windowing, scrolling and export behave
 * identically whichever way a query was produced.
 */

const connectionStore = useConnectionStore()
const aiStore = useAiStore()

type Tab = 'sql' | 'ai'
const tab = ref<Tab>('sql')

const results = ref<{ columns: string[]; rows: any[]; affectedRows: number }>({
  columns: [],
  rows: [],
  affectedRows: 0
})
const sqlError = ref('')

// Owned here rather than inside SqlEditorTab so the draft survives a tab
// switch, and so a generated query can be dropped straight into it.
const draftSql = ref('')

onMounted(() => {
  aiStore.loadConfig()
})

const showResults = () => results.value.rows.length > 0 || results.value.affectedRows > 0

// Handing a generated query to the SQL editor keeps one execution path and one
// history entry for the same statement.
const sendToEditor = (sql: string) => {
  draftSql.value = sql
  tab.value = 'sql'
}

const onResults = (next: { columns: string[]; rows: any[]; affectedRows: number } | null) => {
  if (next) {
    results.value = next
    sqlError.value = ''
  }
}

const onError = (message: string) => {
  sqlError.value = message
}
</script>

<template>
  <div class="query-editor">
    <div class="tab-bar">
      <button :class="['tab', { active: tab === 'sql' }]" @click="tab = 'sql'">SQL</button>
      <button :class="['tab', { active: tab === 'ai' }]" @click="tab = 'ai'">Ask AI</button>
    </div>

    <div class="tab-body">
      <SqlEditorTab
        v-if="tab === 'sql'"
        v-model="draftSql"
        @results="onResults"
        @error="onError"
      />
      <AskAiPanel v-else @send-to-editor="sendToEditor" />
    </div>

    <ResultsGrid
      v-if="tab === 'sql'"
      :columns="results.columns"
      :rows="results.rows"
      :affected-rows="results.affectedRows"
      :error="sqlError"
    />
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
  min-height: 0;
}

.tab-bar {
  display: flex;
  gap: 0.25rem;
  flex-shrink: 0;
}

.tab {
  padding: 0.35rem 0.9rem;
  background: transparent;
  color: #858585;
  border: 1px solid transparent;
  border-radius: 4px 4px 0 0;
  cursor: pointer;
  font-size: 0.8rem;
  font-weight: 600;
}

.tab:hover {
  color: #e0e0e0;
}

.tab.active {
  background: #252526;
  color: #4fc3f7;
  border-color: #3c3c3c;
  border-bottom-color: #252526;
}

.tab-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.tab-body > * {
  flex: 1;
  min-height: 0;
}
</style>
