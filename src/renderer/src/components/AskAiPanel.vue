<script setup lang="ts">
import { computed } from 'vue'
import { useConnectionStore } from '../stores/connection'
import { useAiStore } from '../stores/ai'
import ResultsGrid from './ResultsGrid.vue'

/**
 * Natural language query panel.
 *
 * Sits as a tab inside the Query Editor section, so an AI answer and a
 * hand-written query render through the same results grid and the same export
 * controls.
 */

const emit = defineEmits<{
  'send-to-editor': [sql: string]
}>()

const connectionStore = useConnectionStore()
const aiStore = useAiStore()

const hasContext = computed(
  () => connectionStore.hasActiveConnection && !!connectionStore.currentDatabase
)

const suggestion = computed(() => {
  const database = connectionStore.currentDatabase || 'the selected database'
  if (!connectionStore.hasActiveConnection) return ''
  if (connectionStore.selectedTable) {
    return `e.g. show me the 50 most recent rows in ${connectionStore.selectedTable}`
  }
  return `e.g. which tables in ${database} have the most rows`
})

const submit = async () => {
  if (!hasContext.value || aiStore.asking) return
  await aiStore.ask(connectionStore.activeConnection!.config.id!, connectionStore.currentDatabase)
}

const copySql = async () => {
  if (!aiStore.lastSql) return
  try {
    await navigator.clipboard.writeText(aiStore.lastSql)
  } catch {
    // Clipboard access can be denied; the SQL is still visible and selectable.
  }
}
</script>

<template>
  <div class="ask-panel">
    <div class="editor-panel">
      <div class="panel-header">
        <span>Ask AI</span>
        <div class="panel-actions">
          <button
            v-if="aiStore.asking"
            class="btn btn-stop"
            @click="aiStore.cancel()"
          >
            ■ Stop
          </button>
          <button
            class="btn btn-run"
            :disabled="aiStore.asking || !hasContext || !aiStore.question.trim()"
            @click="submit"
          >
            {{ aiStore.asking ? 'Thinking...' : 'Ask' }}
          </button>
        </div>
      </div>

      <div v-if="!aiStore.isConfigured" class="notice">
        No AI provider is configured yet. Add an API key in
        <strong>Settings → AI</strong> to ask questions in plain language.
      </div>

      <textarea
        v-model="aiStore.question"
        class="ask-input"
        :placeholder="suggestion || 'Connect to a database to ask a question'"
        :disabled="!hasContext || aiStore.asking"
        @keydown.ctrl.enter.prevent="submit"
        @keydown.meta.enter.prevent="submit"
      ></textarea>
    </div>

    <div v-if="aiStore.steps.length" class="steps">
      <div v-for="(step, index) in aiStore.steps" :key="index" class="step">
        <span class="step-label">{{ step.label }}</span>
        <span class="step-detail">{{ step.detail }}</span>
      </div>
    </div>

    <div v-if="aiStore.answer?.sql" class="generated">
      <div class="generated-header">
        <span>Generated SQL</span>
        <div class="panel-actions">
          <button class="btn btn-sm" @click="copySql">Copy</button>
          <button class="btn btn-sm" @click="emit('send-to-editor', aiStore.answer!.sql)">
            Send to SQL editor
          </button>
        </div>
      </div>
      <pre class="generated-sql">{{ aiStore.answer.sql }}</pre>
      <p v-if="aiStore.answer.explanation" class="explanation">{{ aiStore.answer.explanation }}</p>
    </div>

    <ResultsGrid
      :columns="aiStore.answer?.result?.columns || []"
      :rows="aiStore.answer?.result?.rows || []"
      :affected-rows="aiStore.answer?.result?.affectedRows || 0"
      :error="aiStore.error"
      title="AI Results"
      empty-message="Ask a question to see results"
    />
  </div>
</template>

<style scoped>
.ask-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 0.5rem;
  overflow: hidden;
  min-height: 0;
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

.btn-stop {
  background: #c53030;
  color: white;
}

.btn-sm {
  background: #3c3c3c;
  color: #ccc;
}

.btn-sm:hover {
  background: #4a4a4a;
}

.ask-input {
  flex: 1;
  background: #1e1e1e;
  color: #d4d4d4;
  border: none;
  padding: 0.75rem;
  font-family: inherit;
  font-size: 0.85rem;
  resize: none;
}

.ask-input:focus {
  outline: none;
}

.ask-input:disabled {
  color: #666;
}

.notice {
  padding: 0.5rem 0.75rem;
  background: #3c3520;
  color: #d7ba7d;
  font-size: 0.78rem;
  border-bottom: 1px solid #3c3c3c;
}

.steps {
  flex-shrink: 0;
  max-height: 120px;
  overflow-y: auto;
  background: #252526;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  padding: 0.4rem 0.75rem;
}

.step {
  display: flex;
  gap: 0.6rem;
  font-size: 0.75rem;
  padding: 0.15rem 0;
}

.step-label {
  color: #4fc3f7;
  font-weight: 600;
  white-space: nowrap;
}

.step-detail {
  color: #858585;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.generated {
  flex-shrink: 0;
  background: #252526;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  overflow: hidden;
}

.generated-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.5rem 0.75rem;
  background: #2d2d2d;
  border-bottom: 1px solid #3c3c3c;
  font-size: 0.8rem;
  font-weight: 600;
}

.generated-sql {
  margin: 0;
  padding: 0.75rem;
  max-height: 120px;
  overflow: auto;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.8rem;
  color: #9cdcfe;
  white-space: pre-wrap;
  word-break: break-word;
}

.explanation {
  margin: 0;
  padding: 0.5rem 0.75rem 0.75rem;
  font-size: 0.78rem;
  color: #b5b5b5;
  border-top: 1px solid #3c3c3c;
}
</style>
