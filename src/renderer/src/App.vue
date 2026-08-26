<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { useConnectionStore } from './stores/connection'
import { useMcpStore } from './stores/mcp'
import { initThemeSync } from './theme'
import Sidebar from './components/Sidebar.vue'
import QueryEditor from './components/QueryEditor.vue'
import ConnectionModal from './components/ConnectionModal.vue'
import SettingsModal from './components/SettingsModal.vue'
import McpControls from './components/McpControls.vue'
import TableViewer from './components/TableViewer.vue'

const connectionStore = useConnectionStore()
const mcpStore = useMcpStore()
const showConnectionModal = ref(false)
const showSettingsModal = ref(false)
const showTableViewer = ref(true)
const showQueryEditor = ref(true)
let stopThemeSync: (() => void) | null = null

onMounted(async () => {
  await connectionStore.loadConnections()
  mcpStore.loadStatus()
  stopThemeSync = await initThemeSync()
})

onUnmounted(() => {
  stopThemeSync?.()
})

const toggleSection = (section: 'table' | 'query') => {
  if (section === 'table') {
    showTableViewer.value = !showTableViewer.value
    if (!showTableViewer.value) showQueryEditor.value = true
  }
  else {
    showQueryEditor.value = !showQueryEditor.value
    if (!showQueryEditor.value) showTableViewer.value = true
  }
}
</script>

<template>
  <div class="app-container">
    <header class="app-header">
      <div class="header-left">
        <h1>TUP-DB-CLIENT</h1>
      </div>
      <div class="header-right">
        <button class="btn btn-icon" title="Settings" @click="showSettingsModal = true">⚙</button>
        <button class="btn btn-primary" @click="showConnectionModal = true">+ New Connection</button>
        <McpControls />
      </div>
    </header>
    <main class="app-main">
      <Sidebar />
      <div class="content-area">
        <div 
          class="collapsible-section" 
          :style="{ flexGrow: showTableViewer ? 1 : 0 }"
        >
          <div class="section-toggle" @click="toggleSection('table')">
            <span class="toggle-icon">{{ showTableViewer ? '▼' : '▶' }}</span>
            <span>{{ connectionStore.selectedTable ? `Table: ${connectionStore.selectedTable}` : 'Table' }}</span>
          </div>
          <div v-if="connectionStore.selectedTable && showTableViewer" class="section-content">
            <TableViewer />
          </div>
        </div>
        <div 
          class="collapsible-section query-section" 
          :style="{ flexGrow: showQueryEditor ? 1 : 0 }"
        >
          <div class="section-toggle" @click="toggleSection('query')">
            <span class="toggle-icon">{{ showQueryEditor ? '▼' : '▶' }}</span>
            <span>Query Editor</span>
          </div>
          <div v-if="showQueryEditor" class="section-content">
            <QueryEditor />
          </div>
        </div>
      </div>
    </main>
    <ConnectionModal :show="showConnectionModal" @update:show="showConnectionModal = $event" />
    <SettingsModal :show="showSettingsModal" @update:show="showSettingsModal = $event" />
  </div>
</template>

<style>
.app-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--tup-bg);
  color: #e0e0e0;
}

.app-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.75rem 1rem;
  background: var(--tup-bg-panel);
  border-bottom: 1px solid var(--tup-border-strong);
}

.header-left h1 {
  font-size: 1.1rem;
  font-weight: 600;
  margin: 0;
  color: var(--tup-accent);
  letter-spacing: 0.04em;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.btn {
  padding: 0.4rem 0.8rem;
  border: 1px solid var(--tup-border-strong);
  border-radius: 0;
  cursor: pointer;
  font-size: 0.85rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  background: var(--tup-bg-raised);
  color: var(--tup-text);
}

.btn-primary {
  background: var(--tup-accent);
  color: #0c0c0c;
  border-color: var(--tup-accent);
}

.btn-primary:hover {
  background: var(--tup-accent-dim);
  border-color: var(--tup-accent-dim);
}

.btn-icon {
  background: transparent;
  color: #858585;
  font-size: 1.1rem;
  padding: 0.4rem 0.6rem;
}

.btn-icon:hover {
  color: #e0e0e0;
}

.app-main {
  display: flex;
  flex: 1;
  overflow: hidden;
}

.content-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 0.5rem;
  gap: 0.5rem;
  overflow: hidden;
}

.collapsible-section {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-height: 28px;
}

.section-toggle {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem;
  background: var(--tup-bg-raised);
  border: 1px solid var(--tup-border-strong);
  border-radius: 0;
  cursor: pointer;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  flex-shrink: 0;
}

.section-toggle:hover {
  background: #262626;
}

.toggle-icon {
  font-size: 0.7rem;
  color: #858585;
}

.section-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>