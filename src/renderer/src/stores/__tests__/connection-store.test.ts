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

  it('saves connection and reloads connection list', async () => {
    const store = useConnectionStore()
    await store.saveConnection({ name: 'Test', host: '127.0.0.1', port: 3306, user: 'root', password: 'secret' })
    expect(mockApi.connection.save).toHaveBeenCalled()
    expect(mockApi.connection.list).toHaveBeenCalled()
  })
})
