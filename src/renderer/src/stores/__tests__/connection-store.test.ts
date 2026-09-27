import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useConnectionStore } from '../connection'

describe('Connection Store', () => {
  const mockApi = {
    connection: {
      list: vi.fn().mockResolvedValue([]),
      save: vi.fn().mockResolvedValue({ id: 'abc', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }),
      delete: vi.fn().mockResolvedValue(undefined),
      test: vi.fn().mockResolvedValue({ success: true }),
      connect: vi.fn().mockResolvedValue({ success: true }),
      disconnect: vi.fn().mockResolvedValue(undefined)
    },
    mysql: {
      databases: vi.fn().mockResolvedValue(['db1', 'db2']),
      tables: vi.fn().mockResolvedValue([{ name: 'table1', type: 'BASE TABLE' }]),
      query: vi.fn().mockResolvedValue({ columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 }),
      describe: vi.fn().mockResolvedValue([])
    },
    history: {
      add: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined)
    },
    settings: {
      clearAllHistory: vi.fn().mockResolvedValue(undefined),
      clearAllPools: vi.fn().mockResolvedValue(undefined)
    }
  }

  beforeEach(() => {
    const win = globalThis.window as any
    win.api = mockApi
    setActivePinia(createPinia())
    win.localStorage.clear()
    vi.clearAllMocks()
  })

  it('pins and unpins tables correctly', () => {
    const store = useConnectionStore()
    store.pinTable('users', 'testdb', 'conn1')
    expect(store.isPinned('users', 'testdb', 'conn1')).toBe(true)

    store.unpinTable('users', 'testdb', 'conn1')
    expect(store.isPinned('users', 'testdb', 'conn1')).toBe(false)
  })

  it('does not duplicate pinned tables', () => {
    const store = useConnectionStore()
    store.pinTable('users', 'testdb', 'conn1')
    store.pinTable('users', 'testdb', 'conn1')

    expect(store.pinnedTables).toHaveLength(1)
  })

  it('cleans pinned tables when connection is removed', () => {
    const store = useConnectionStore()
    store.connections = [{ id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }]
    store.pinTable('users', 'testdb', 'conn1')

    store.connections = []
    store.cleanPinnedTables()
    expect(store.pinnedTables).toHaveLength(0)
  })

  it('drops pinned tables for a connection when that connection is deleted', async () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    mockApi.connection.list.mockResolvedValue([conn])
    store.connections = [conn]
    store.pinTable('users', 'testdb', 'conn1')

    mockApi.connection.list.mockResolvedValue([])
    await store.deleteConnection('conn1')

    expect(store.pinnedTables).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem('tup-db-pinned-tables')!)).toHaveLength(0)
  })

  it('removes pins for the deleted connection even if the list is stale', async () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    mockApi.connection.list.mockResolvedValue([conn])
    store.connections = [conn]
    store.pinTable('users', 'testdb', 'conn1')
    store.pinTable('orders', 'testdb', 'conn1')

    // The deleted connection is still returned by the (stale) list mock; the
    // pins must be dropped anyway because the id is known to be gone.
    await store.deleteConnection('conn1')

    expect(store.pinnedTables).toHaveLength(0)
  })

  it('keeps pins belonging to other connections when one is deleted', async () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    const other = { id: 'conn2', name: 'Other', host: '127.0.0.2', port: 3306, user: 'root', password: 'secret' }
    mockApi.connection.list.mockResolvedValue([other])
    store.connections = [conn, other]
    store.pinTable('users', 'testdb', 'conn1')
    store.pinTable('logs', 'other', 'conn2')

    await store.deleteConnection('conn1')

    expect(store.pinnedTables).toHaveLength(1)
    expect(store.pinnedTables[0].connectionId).toBe('conn2')
  })

  it('keeps pinned tables when all connections are disconnected', async () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    mockApi.connection.list.mockResolvedValue([conn])
    store.connections = [conn]
    store.pinTable('users', 'testdb', 'conn1')

    await store.clearAllConnections()

    expect(store.pinnedTables).toHaveLength(1)
    expect(store.connections).toHaveLength(1)
  })

  it('hides pins whose connection no longer exists', () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    store.connections = [conn]
    store.pinTable('users', 'testdb', 'conn1')
    store.pinTable('orders', 'testdb', 'gone')

    expect(store.pinnedTables).toHaveLength(2)
    expect(store.visiblePinnedTables).toHaveLength(1)
    expect(store.visiblePinnedTables[0].tableName).toBe('users')
  })

  it('removes all pins for a connection without touching other pins', () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    store.connections = [conn]
    store.pinTable('users', 'testdb', 'conn1')
    store.pinTable('orders', 'testdb', 'conn1')
    store.pinTable('logs', 'other', 'conn2')

    store.unpinAllForConnection('conn1')

    expect(store.pinnedTables).toHaveLength(1)
    expect(store.pinnedTables[0].connectionId).toBe('conn2')
  })

  it('ignores malformed pinned table data on load', () => {
    const store = useConnectionStore()
    localStorage.setItem('tup-db-pinned-tables', JSON.stringify([
      { tableName: 'users', databaseName: 'testdb', connectionId: 'conn1' },
      { tableName: 'broken' },
      null,
      'nonsense'
    ]))

    store.loadPinnedTables()

    expect(store.pinnedTables).toHaveLength(1)
    expect(store.pinnedTables[0].tableName).toBe('users')
  })

  it('recovers from corrupt pinned table storage', () => {
    const store = useConnectionStore()
    localStorage.setItem('tup-db-pinned-tables', '{not json')

    store.loadPinnedTables()

    expect(store.pinnedTables).toHaveLength(0)
  })

  it('cleans orphaned pins on startup reconciliation', () => {
    const store = useConnectionStore()
    localStorage.setItem('tup-db-pinned-tables', JSON.stringify([
      { tableName: 'users', databaseName: 'testdb', connectionId: 'conn1' },
      { tableName: 'orders', databaseName: 'testdb', connectionId: 'deleted-conn' }
    ]))
    store.connections = [{ id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }]

    store.loadPinnedTables()
    store.cleanPinnedTables()

    expect(store.pinnedTables).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('tup-db-pinned-tables')!)).toHaveLength(1)
  })

  it('does not rewrite storage when there is nothing to clean', () => {
    const store = useConnectionStore()
    const conn = { id: 'conn1', name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' }
    store.connections = [conn]
    store.pinTable('users', 'testdb', 'conn1')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')

    store.cleanPinnedTables()

    expect(setItem).not.toHaveBeenCalled()
    setItem.mockRestore()
  })

  it('saves connection and reloads connection list', async () => {
    const store = useConnectionStore()
    await store.saveConnection({ name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' })
    expect(mockApi.connection.save).toHaveBeenCalled()
    expect(mockApi.connection.list).toHaveBeenCalled()
  })
})
