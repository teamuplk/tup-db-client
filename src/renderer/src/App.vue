<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useConnectionStore } from './stores/connection'
import { useMcpStore } from './stores/mcp'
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

onMounted(async () => {
  await connectionStore.loadConnections()
  // Pins are reconciled after connections so pins for removed connections are
  // dropped on startup, not just when deleted through the UI.
  connectionStore.loadPinnedTables()
  connectionStore.cleanPinnedTables()
  mcpStore.loadStatus()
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
        <h1>Database Manager</h1>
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
  background: #1e1e1e;
  color: #e0e0e0;
}

.app-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.75rem 1rem;
  background: #252526;
  border-bottom: 1px solid #3c3c3c;
}

.header-left h1 {
  font-size: 1.1rem;
  font-weight: 600;
  margin: 0;
  color: #4fc3f7;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.btn {
  padding: 0.4rem 0.8rem;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85rem;
}

.btn-primary {
  background: #0e639c;
  color: white;
}

.btn-primary:hover {
  background: #1177bb;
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
  background: #2d2d2d;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.8rem;
  font-weight: 600;
  flex-shrink: 0;
}

.section-toggle:hover {
  background: #37373d;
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