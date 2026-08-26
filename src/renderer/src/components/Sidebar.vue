<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useConnectionStore } from '../stores/connection'

const connectionStore = useConnectionStore()

const expandedDbs = ref<Set<string>>(new Set())
const searchQuery = ref('')

const filteredDatabases = computed(() => {
  if (!searchQuery.value) return connectionStore.databases
  const query = searchQuery.value.toLowerCase()
  
  return connectionStore.databases.filter(db => {
    if (db.toLowerCase().includes(query)) return true
    const dbTables = connectionStore.tablesByDb.get(db)
    if (dbTables) {
      return dbTables.some(table => table.name.toLowerCase().includes(query))
    }
    if (db === connectionStore.currentDatabase) {
      return connectionStore.tables.some(table => table.name.toLowerCase().includes(query))
    }
    return false
  })
})

const filteredTables = computed(() => (db: string) => {
  const dbTables = connectionStore.tablesByDb.get(db) || connectionStore.tables
  if (!searchQuery.value) return dbTables
  const query = searchQuery.value.toLowerCase()
  return dbTables.filter(table => table.name.toLowerCase().includes(query))
})

const loadTablesForDb = async (db: string) => {
  if (!connectionStore.activeConnection?.config.id) return
  const tbls = await window.api.mysql.tables(connectionStore.activeConnection.config.id, db)
  connectionStore.tablesByDb.set(db, tbls)
}

onMounted(() => {
  connectionStore.loadPinnedTables()
})

const loadPinnedTable = async (pinned: { tableName: string; databaseName: string; connectionId: string }) => {
  const conn = connectionStore.connections.find(c => c.id === pinned.connectionId)
  if (!conn) return
  
  if (connectionStore.activeConnection?.config.id !== pinned.connectionId) {
    expandedDbs.value.clear()
    expandedDbs.value.add(pinned.databaseName)
    await connectionStore.connect(pinned.connectionId)
  } else {
    expandedDbs.value.clear()
    expandedDbs.value.add(pinned.databaseName)
  }
  await connectionStore.selectDatabase(pinned.databaseName)
  await connectionStore.loadTableData(pinned.tableName)
}

const togglePinTable = (tableName: string, databaseName: string, event: Event) => {
  event.stopPropagation()
  const connId = connectionStore.activeConnection?.config.id
  if (!connId) return
  
  if (connectionStore.isPinned(tableName, databaseName, connId)) {
    connectionStore.unpinTable(tableName, databaseName, connId)
  } else {
    connectionStore.pinTable(tableName, databaseName, connId)
  }
}

const isDbExpanded = (db: string) => expandedDbs.value.has(db)

const toggleDb = (db: string) => {
  if (expandedDbs.value.has(db)) {
    expandedDbs.value.delete(db)
  } else {
    expandedDbs.value.add(db)
    if (connectionStore.currentDatabase !== db) {
      connectionStore.selectDatabase(db)
    }
  }
}

const connectTo = async (id: string) => {
  console.log('Sidebar: connectTo called with id:', id)
  try {
    const result = await connectionStore.connect(id)
    console.log('Sidebar: connect result:', result)
  } catch (e) {
    console.error('Sidebar: connect error:', e)
  }
}

const deleteConnection = async (id: string, event: Event) => {
  event.stopPropagation()
  if (confirm('Delete this connection?')) {
    await connectionStore.deleteConnection(id)
  }
}

const disconnect = async () => {
  await connectionStore.disconnect()
}
</script>

<template>
  <aside class="sidebar">
    <div class="sidebar-section connections-section">
      <div class="section-header">Connections</div>
      <div class="connection-list">
        <div 
          v-for="conn in connectionStore.connections" 
          :key="conn.id"
          class="connection-item"
          :class="{ active: connectionStore.activeConnection?.config.id === conn.id }"
          @click="connectTo(conn.id!)"
        >
          <span class="conn-icon">◉</span>
          <span class="conn-name">{{ conn.name }}</span>
          <span 
            v-if="connectionStore.activeConnection?.config.id === conn.id" 
            class="conn-status connected"
          >●</span>
          <button class="delete-btn" @click="deleteConnection(conn.id!, $event)" title="Delete">×</button>
        </div>
        <div v-if="connectionStore.connections.length === 0" class="empty-state">
          No connections
        </div>
      </div>
    </div>

    <div v-if="connectionStore.hasActiveConnection && connectionStore.pinnedTables.length > 0" class="sidebar-section pinned-section">
      <div class="section-header">
        <span>★ Pinned</span>
        <button class="clear-pinned-btn" @click="connectionStore.clearPinnedTables()" title="Remove all pinned tables">Clear All</button>
      </div>
      <div class="pinned-list">
        <div 
          v-for="pinned in connectionStore.pinnedTables" 
          :key="`${pinned.connectionId}.${pinned.databaseName}.${pinned.tableName}`"
          class="pinned-item"
          :class="{ active: connectionStore.selectedTable === pinned.tableName && connectionStore.currentDatabase === pinned.databaseName }"
          @click="loadPinnedTable(pinned)"
        >
          <span class="pinned-icon">▤</span>
          <span class="pinned-table-name">{{ pinned.tableName }}</span>
          <span class="pinned-db-name">{{ pinned.databaseName }}</span>
          <button 
            class="unpin-btn" 
            @click.stop="connectionStore.unpinTable(pinned.tableName, pinned.databaseName, pinned.connectionId)"
            title="Remove pin"
          >✕</button>
        </div>
      </div>
    </div>

    <div v-if="connectionStore.hasActiveConnection" class="databases-section">
      <div class="section-header">
        <span>Databases</span>
        <span class="db-count">{{ connectionStore.databases.length }}</span>
      </div>
      <div class="search-box">
        <input 
          v-model="searchQuery" 
          type="text" 
          placeholder="Search databases & tables..." 
          class="search-input"
        />
      </div>
      <div class="db-list">
        <div 
          v-for="db in filteredDatabases" 
          :key="db"
          class="db-item"
          :class="{ active: connectionStore.currentDatabase === db }"
        >
          <div class="db-header" @click="toggleDb(db)">
            <span class="expand-icon">{{ isDbExpanded(db) ? '▼' : '▶' }}</span>
            <span class="db-icon">▣</span>
            <span class="db-name">{{ db }}</span>
          </div>
          <div v-if="isDbExpanded(db)" class="table-list">
            <div 
              v-for="table in filteredTables(db)" 
              :key="table.name"
              class="table-item"
              :class="{ active: connectionStore.selectedTable === table.name }"
              @click="connectionStore.loadTableData(table.name)"
            >
              <span class="table-icon">{{ table.type === 'VIEW' ? '◈' : '▤' }}</span>
              <span class="table-name">{{ table.name }}</span>
              <button 
                class="pin-btn" 
                @click="togglePinTable(table.name, db, $event)"
                :title="connectionStore.isPinned(table.name, db, connectionStore.activeConnection?.config.id || '') ? 'Unpin' : 'Pin'"
              >{{ connectionStore.isPinned(table.name, db, connectionStore.activeConnection?.config.id || '') ? '★' : '☆' }}</button>
            </div>
          </div>
        </div>
      </div>
      <button 
        v-if="connectionStore.hasActiveConnection" 
        class="btn-disconnect"
        @click="disconnect"
      >
        Disconnect
      </button>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 240px;
  min-width: 200px;
  background: var(--tup-bg-panel);
  border-right: 1px solid var(--tup-border-strong);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.connections-section {
  padding: 0.5rem;
  border-bottom: 1px solid var(--tup-border-strong);
}

.pinned-section {
  background: var(--tup-bg-raised);
  border-bottom: 1px solid var(--tup-border-strong);
}

.pinned-list {
  max-height: 120px;
  overflow-y: auto;
}

.pinned-item {
  display: flex;
  align-items: center;
  padding: 0.3rem 0.5rem;
  cursor: pointer;
  border-radius: 3px;
  gap: 0.3rem;
}

.pinned-item:hover {
  background: var(--tup-bg-hover);
}

.pinned-item.active {
  background: var(--tup-accent-dark);
}

.pinned-icon {
  font-size: 0.8rem;
}

.pinned-table-name {
  flex: 1;
  font-size: 0.8rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pinned-db-name {
  font-size: 0.7rem;
  color: #666;
}

.pin-btn {
  opacity: 0;
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1rem;
  padding: 0 0.25rem;
  color: var(--tup-text);
}

.unpin-btn {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1rem;
  padding: 0 0.25rem;
  color: var(--tup-text);
}

.table-item:hover .pin-btn {
  opacity: 1;
}

.pin-btn:hover, .unpin-btn:hover {
  transform: scale(1.1);
  color: var(--tup-accent);
}

.unpin-btn:hover {
  color: var(--tup-danger);
}

.clear-pinned-btn {
  background: none;
  border: 1px solid var(--tup-border-strong);
  border-radius: 3px;
  color: #999;
  font-size: 0.65rem;
  padding: 0.1rem 0.4rem;
  cursor: pointer;
}

.clear-pinned-btn:hover {
  color: var(--tup-danger);
  border-color: #6d2424;
}

.connections-section .connection-list {
  max-height: 150px;
  overflow-y: auto;
}

.databases-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 0.5rem;
  min-height: 0;
  overflow: hidden;
}

.databases-section .section-header {
  flex-shrink: 0;
}

.databases-section .db-list {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}

.search-box {
  padding: 0.25rem 0.5rem;
}

.search-input {
  width: 100%;
  padding: 0.3rem 0.5rem;
  background: var(--tup-border-strong);
  border: 1px solid var(--tup-border-strong);
  border-radius: 3px;
  color: #e0e0e0;
  font-size: 0.8rem;
}

.search-input::placeholder {
  color: #666;
}

.search-input:focus {
  outline: none;
  border-color: var(--tup-accent);
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  color: #858585;
  padding: 0.4rem 0.5rem;
}

.db-count {
  font-weight: normal;
  color: #666;
}

.connection-list {
  max-height: 120px;
  overflow-y: auto;
}

.connection-item {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.4rem 0.5rem;
  cursor: pointer;
  border-radius: 3px;
  gap: 0.5rem;
}

.connection-item:hover {
  background: var(--tup-bg-hover);
}

.connection-item.active {
  background: var(--tup-accent-dark);
}

.conn-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1rem;
  font-size: 1rem;
  padding-bottom: 2px;
}

.conn-name {
  flex: 1;
  font-size: 0.85rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.conn-status {
  font-size: 0.6rem;
}

.conn-status.connected {
  color: #4caf50;
}

.db-item {
  padding-left: 0.5rem;
}

.db-header {
  display: flex;
  align-items: center;
  padding: 0.3rem 0.4rem;
  cursor: pointer;
  gap: 0.3rem;
}

.db-header:hover {
  background: var(--tup-bg-hover);
}

.expand-icon {
  font-size: 0.6rem;
  width: 12px;
  color: #858585;
}

.db-icon, .table-icon {
  font-size: 0.8rem;
}

.db-name, .table-name {
  font-size: 0.85rem;
}

.table-list {
  padding-left: 1.8rem;
}

.table-item {
  display: flex;
  align-items: center;
  padding: 0.2rem 0.3rem 0.2rem 0.5rem;
  gap: 0.3rem;
  font-size: 0.8rem;
  cursor: pointer;
}

.table-item:hover {
  background: var(--tup-bg-hover);
}

.empty-state {
  padding: 0.5rem;
  font-size: 0.8rem;
  color: #666;
  text-align: center;
}

.sidebar-footer {
  margin-top: auto;
  padding: 0.5rem;
  border-top: 1px solid var(--tup-border-strong);
}

.btn-disconnect {
  width: 100%;
  padding: 0.4rem;
  background: #5a1d1d;
  border: none;
  border-radius: 3px;
  color: var(--tup-danger);
  cursor: pointer;
  font-size: 0.8rem;
  flex-shrink: 0;
  margin-top: 0.5rem;
}

.btn-disconnect:hover {
  background: #6d2424;
}

.delete-btn {
  background: none;
  border: none;
  color: var(--tup-text);
  cursor: pointer;
  font-size: 1.15rem;
  padding: 0 0.25rem;
  line-height: 1;
}

.delete-btn:hover {
  color: var(--tup-danger);
}
</style>
