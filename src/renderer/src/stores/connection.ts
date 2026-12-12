import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

interface ConnectionConfig {
  id?: string
  name: string
  host: string
  port: number
  user: string
  password: string
  database?: string
  ssl?: boolean
}

interface ConnectionState {
  config: ConnectionConfig
  connected: boolean
}

export type FilterOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE' | 'NOT LIKE' | 'IN' | 'IS NULL' | 'IS NOT NULL' | 'BETWEEN'
export type FilterLogic = 'AND' | 'OR'

export interface Filter {
  id: string
  column: string
  operator: FilterOperator
  value: string
  secondValue?: string
  logic: FilterLogic
}

export interface TableColumn {
  Field: string
  Type: string
  Null: string
  Key: string
  Default?: any
  Extra?: string
}

export interface PinnedTable {
  tableName: string
  databaseName: string
  connectionId: string
}

export const useConnectionStore = defineStore('connection', () => {
  const connections = ref<ConnectionConfig[]>([])
  const activeConnection = ref<ConnectionState | null>(null)
  const currentDatabase = ref<string>('')
  const databases = ref<string[]>([])
  const tables = ref<{ name: string; type: string }[]>([])
  const tablesByDb = ref<Map<string, { name: string; type: string }[]>>(new Map())
  const selectedTable = ref<string | null>(null)
  const tableData = ref<{ columns: string[]; rows: any[] }>({ columns: [], rows: [] })
  const tablePage = ref(0)
  const tablePageSize = 100
  const hasMoreRows = ref(false)
  const queryHistory = ref<{ id: number; connectionId: string; database: string; sql: string; executedAt: string }[]>([])
  const filters = ref<Filter[]>([])
  const loading = ref(false)
  const tableMetadata = ref<TableColumn[]>([])
  const tablePrimaryKey = ref<string | null>(null)
  const pinnedTables = ref<PinnedTable[]>([])
  const storageKey = 'tup-db-pinned-tables'

  function loadPinnedTables() {
    try {
      const stored = localStorage.getItem(storageKey)
      if (!stored) return
      const parsed = JSON.parse(stored)
      if (!Array.isArray(parsed)) {
        pinnedTables.value = []
        return
      }
      pinnedTables.value = parsed.filter(
        (p): p is PinnedTable =>
          !!p &&
          typeof p.tableName === 'string' &&
          typeof p.databaseName === 'string' &&
          typeof p.connectionId === 'string'
      )
    } catch (e) {
      console.error('Failed to load pinned tables:', e)
      pinnedTables.value = []
    }
  }

  function savePinnedTables() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(pinnedTables.value))
    } catch (e) {
      console.error('Failed to save pinned tables:', e)
    }
  }

  function pinTable(tableName: string, databaseName: string, connectionId: string) {
    const exists = pinnedTables.value.some(
      p => p.tableName === tableName && p.databaseName === databaseName && p.connectionId === connectionId
    )
    if (!exists) {
      pinnedTables.value.push({ tableName, databaseName, connectionId })
      savePinnedTables()
    }
  }

  function unpinTable(tableName: string, databaseName: string, connectionId: string) {
    pinnedTables.value = pinnedTables.value.filter(
      p => !(p.tableName === tableName && p.databaseName === databaseName && p.connectionId === connectionId)
    )
    savePinnedTables()
  }

  function isPinned(tableName: string, databaseName: string, connectionId: string): boolean {
    return pinnedTables.value.some(
      p => p.tableName === tableName && p.databaseName === databaseName && p.connectionId === connectionId
    )
  }

  function cleanPinnedTables() {
    const before = pinnedTables.value.length
    pinnedTables.value = visiblePinnedTables.value
    if (pinnedTables.value.length !== before) {
      savePinnedTables()
    }
  }

  function unpinAllForConnection(connectionId: string) {
    const next = pinnedTables.value.filter(p => p.connectionId !== connectionId)
    if (next.length === pinnedTables.value.length) return
    pinnedTables.value = next
    savePinnedTables()
  }

  const hasActiveConnection = computed(() => !!activeConnection.value?.connected)

  // Pins whose connection no longer exists can never be opened, so they are
  // never rendered or actionable, whether they are stale on disk or the result
  // of a connection removed by some other path.
  const visiblePinnedTables = computed(() =>
    pinnedTables.value.filter(p => connections.value.some(c => c.id === p.connectionId))
  )

  async function loadConnections() {
    const list = await window.api.connection.list()
    connections.value = list
  }

  async function saveConnection(config: ConnectionConfig) {
    const saved = await window.api.connection.save(config)
    await loadConnections()
    return saved
  }

  async function deleteConnection(id: string) {
    await window.api.connection.delete(id)
    if (activeConnection.value?.config.id === id) {
      activeConnection.value = null
    }
    unpinAllForConnection(id)
    await loadConnections()
    cleanPinnedTables()
  }

  async function testConnection(config: ConnectionConfig) {
    return await window.api.connection.test(config)
  }

  async function connect(id: string) {
    console.log('Store: connect called with id:', id)
    loading.value = true
    try {
      const result = await window.api.connection.connect(id)
      console.log('Store: connect result:', result)
      if (result.success) {
        const conn = connections.value.find(c => c.id === id)
        if (conn) {
          activeConnection.value = { config: conn, connected: true }
          console.log('Store: activeConnection set, loading databases')
          await loadDatabases()
          console.log('Store: databases loaded')
        }
      }
      return result
    } finally {
      loading.value = false
    }
  }

  async function disconnect() {
    if (activeConnection.value?.config.id) {
      await window.api.connection.disconnect(activeConnection.value.config.id)
      activeConnection.value = null
      databases.value = []
      tables.value = []
      currentDatabase.value = ''
    }
  }

  async function loadDatabases() {
    console.log('Store: loadDatabases called')
    if (!activeConnection.value?.config.id) {
      console.log('Store: no active connection id, returning')
      return
    }
    const dbs = await window.api.mysql.databases(activeConnection.value.config.id)
    console.log('Store: got databases:', dbs)
    databases.value = dbs
    if (dbs.length > 0 && !currentDatabase.value) {
      await selectDatabase(dbs[0])
    }
  }

  async function selectDatabase(db: string) {
    if (!activeConnection.value?.config.id) {
      currentDatabase.value = db
      selectedTable.value = null
      tableData.value = { columns: [], rows: [] }
      filters.value = []
      return
    }
    if (tablesByDb.value.has(db)) {
      tables.value = tablesByDb.value.get(db)!
    } else {
      const tbls = await window.api.mysql.tables(activeConnection.value.config.id, db)
      tablesByDb.value.set(db, tbls)
      tables.value = tbls
    }
    currentDatabase.value = db
    selectedTable.value = null
    tableData.value = { columns: [], rows: [] }
    filters.value = []
  }

  async function loadTableData(tableName: string, clearFilters: boolean = true) {
    if (!activeConnection.value?.config.id || !currentDatabase.value) return
    selectedTable.value = tableName
    tablePage.value = 0
    tableData.value = { columns: [], rows: [] }
    hasMoreRows.value = false
    if (clearFilters) {
      filters.value = []
    }

    await loadTableMetadata(activeConnection.value.config.id, currentDatabase.value, tableName)

    try {
      const sql = buildFilteredQuery(tableName) + ` LIMIT ${tablePageSize}`
      const result = await window.api.mysql.query(
        activeConnection.value.config.id,
        currentDatabase.value,
        sql
      )
      tableData.value = { columns: result.columns, rows: result.rows }
      hasMoreRows.value = result.rows.length === tablePageSize
    } catch (e: any) {
      console.error('Failed to load table data:', e)
      selectedTable.value = null
    }
  }

  async function loadMoreTableData() {
    if (!selectedTable.value || !activeConnection.value?.config.id || !currentDatabase.value) return
    if (!hasMoreRows.value) return
    
    tablePage.value++
    const offset = tablePage.value * tablePageSize
    
    try {
      const sql = buildFilteredQuery(selectedTable.value) + ` LIMIT ${tablePageSize} OFFSET ${offset}`
      const result = await window.api.mysql.query(
        activeConnection.value.config.id,
        currentDatabase.value,
        sql
      )
      tableData.value.rows = [...tableData.value.rows, ...result.rows]
      hasMoreRows.value = result.rows.length === tablePageSize
    } catch (e: any) {
      console.error('Failed to load more table data:', e)
    }
  }

  async function executeQuery(connectionId: string, database: string, sql: string) {
    const result = await window.api.mysql.query(connectionId, database, sql)
    await window.api.history.add(connectionId, database, sql)
    const history = await window.api.history.get(connectionId, 50)
    queryHistory.value = history
    return result
  }

  async function executeQueryNoHistory(connectionId: string, database: string, sql: string) {
    return await window.api.mysql.query(connectionId, database, sql)
  }

  async function loadQueryHistory(connectionId?: string, limit: number = 50) {
    queryHistory.value = await window.api.history.get(connectionId, limit)
  }

  async function clearQueryHistory(connectionId?: string) {
    await window.api.history.clear(connectionId)
    queryHistory.value = []
  }

  async function deleteHistoryItem(id: number) {
    await window.api.history.delete(id)
    queryHistory.value = queryHistory.value.filter(h => h.id !== id)
  }

  async function clearAllQueryHistory() {
    await window.api.settings.clearAllHistory()
    queryHistory.value = []
  }

  async function clearAllConnections() {
    await window.api.settings.clearAllPools()
    activeConnection.value = null
    databases.value = []
    tables.value = []
    currentDatabase.value = ''
    // Connections are only disconnected, not deleted, so their pins stay valid.
  }

  function addFilter(filter: Filter) {
    filters.value.push(filter)
  }

  function removeFilter(id: string) {
    filters.value = filters.value.filter(f => f.id !== id)
  }

  function clearFilters() {
    filters.value = []
  }

  async function loadTableMetadata(connectionId: string, database: string, table: string) {
    try {
      const meta = await window.api.mysql.describe(connectionId, database, table)
      tableMetadata.value = meta

      const pk = meta.find((col: TableColumn) => col.Key === 'PRI')
      tablePrimaryKey.value = pk?.Field || null
    } catch (e) {
      console.error('Failed to load metadata:', e)
      tableMetadata.value = []
      tablePrimaryKey.value = null
    }
  }

  async function deleteRecord(rowIndex: number) {
    if (!selectedTable.value || !activeConnection.value?.config.id) return
    if (!tablePrimaryKey.value) {
      console.error('No primary key found')
      return
    }

    const record = tableData.value.rows[rowIndex]
    const pkValue = record[tablePrimaryKey.value]

    if (pkValue === undefined || pkValue === null) {
      console.error('Primary key value not found')
      return
    }

    try {
      const table = selectedTable.value
      const connId = activeConnection.value.config.id
      const db = currentDatabase.value

      const pkVal = typeof pkValue === 'number' ? pkValue : `'${pkValue}'`
      const sql = `DELETE FROM \`${table}\` WHERE \`${tablePrimaryKey.value}\` = ${pkVal}`

      await window.api.mysql.query(connId, db, sql)
      tableData.value.rows.splice(rowIndex, 1)
    } catch (e) {
      console.error('Failed to delete record:', e)
    }
  }

  function buildFilteredQuery(tableName: string, baseQuery?: string): string {
    if (filters.value.length === 0) {
      return baseQuery || `SELECT * FROM \`${tableName}\``
    }

    const whereClauses = filters.value.map((filter, index) => {
      const prefix = index > 0 ? `${filter.logic} ` : ''
      
      if (filter.operator === 'IS NULL' || filter.operator === 'IS NOT NULL') {
        return `${prefix}\`${filter.column}\` ${filter.operator}`
      }
      
      if (filter.operator === 'BETWEEN' && filter.secondValue) {
        return `${prefix}\`${filter.column}\` BETWEEN ${escapeValue(filter.value)} AND ${escapeValue(filter.secondValue)}`
      }
      
      if (filter.operator === 'IN') {
        return `${prefix}\`${filter.column}\` IN (${filter.value})`
      }
      
      return `${prefix}\`${filter.column}\` ${filter.operator} ${escapeValue(filter.value)}`
    }).join(' ')

    if (baseQuery && baseQuery.toLowerCase().includes('where')) {
      return `${baseQuery} AND ${whereClauses}`
    }
    
    return `SELECT * FROM \`${tableName}\` WHERE ${whereClauses}`
  }

  function escapeValue(value: string): string {
    if (!value) return "''"
    const escaped = value.replace(/'/g, "''")
    return `'${escaped}'`
  }

  return {
    connections,
    activeConnection,
    currentDatabase,
    databases,
    tables,
    tablesByDb,
    selectedTable,
    tableData,
    hasMoreRows,
    queryHistory,
    filters,
    loading,
    tableMetadata,
    tablePrimaryKey,
    pinnedTables,
    visiblePinnedTables,
    hasActiveConnection,
    loadConnections,
    saveConnection,
    deleteConnection,
    testConnection,
    connect,
    disconnect,
    loadDatabases,
    selectDatabase,
    loadTableData,
    loadMoreTableData,
    executeQuery,
    executeQueryNoHistory,
    loadQueryHistory,
    clearQueryHistory,
    deleteHistoryItem,
    clearAllQueryHistory,
    clearAllConnections,
    addFilter,
    removeFilter,
    clearFilters,
    buildFilteredQuery,
    loadTableMetadata,
    deleteRecord,
    loadPinnedTables,
    pinTable,
    unpinTable,
    isPinned,
    cleanPinnedTables,
    unpinAllForConnection
  }
})

declare global {
  interface Window {
    api: {
      connection: {
        save: (config: ConnectionConfig) => Promise<ConnectionConfig>
        list: () => Promise<ConnectionConfig[]>
        delete: (id: string) => Promise<void>
        test: (config: ConnectionConfig) => Promise<{ success: boolean; error?: string }>
        connect: (id: string) => Promise<{ success: boolean; error?: string }>
        disconnect: (id: string) => Promise<void>
      }
      mysql: {
        databases: (connectionId: string) => Promise<string[]>
        tables: (connectionId: string, database: string) => Promise<{ name: string; type: string }[]>
        query: (connectionId: string, database: string, sql: string) => Promise<{ columns: string[]; rows: any[]; affectedRows: number }>
        describe: (connectionId: string, database: string, table: string) => Promise<any[]>
      }
      mcp: {
        start: (port?: number) => Promise<{ success: boolean; port?: number; error?: string }>
        stop: () => Promise<{ success: boolean }>
        status: () => Promise<{ running: boolean; port?: number; token?: string }>
      }
      ai: {
        getConfig: () => Promise<{ baseUrl: string; model: string; hasApiKey: boolean }>
        setConfig: (config: { baseUrl?: string; model?: string; apiKey?: string; clearApiKey?: boolean }) =>
          Promise<{ baseUrl: string; model: string; hasApiKey: boolean }>
        testConfig: (config: { baseUrl?: string; model?: string; apiKey?: string; clearApiKey?: boolean }) =>
          Promise<{ success: boolean; error?: string }>
        ask: (request: { question: string; connectionId: string; database: string }) => Promise<{
          question: string
          sql: string
          explanation: string
          steps: { label: string; detail: string }[]
          result: { columns: string[]; rows: any[]; affectedRows: number } | null
          error: string | null
        }>
        cancel: () => Promise<{ success: boolean }>
        onProgress: (callback: (step: { label: string; detail: string }) => void) => () => void
      }
      history: {
        add: (connectionId: string, database: string, sql: string) => Promise<void>
        get: (connectionId?: string, limit?: number) => Promise<{ id: number; connectionId: string; database: string; sql: string; executedAt: string }[]>
        delete: (id: number) => Promise<void>
        clear: (connectionId?: string) => Promise<void>
      }
      settings: {
        clearAllHistory: () => Promise<{ success: boolean }>
        clearAllPools: () => Promise<{ success: boolean }>
      }
    }
  }
}