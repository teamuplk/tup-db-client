import { describe, expect, it, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString()
  }
}))
vi.mock('mysql2/promise', () => ({
  default: { createPool: vi.fn() }
}))
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    default: actual,
    existsSync: vi.fn().mockReturnValue(false),
    readFileSync: vi.fn(),
    writeFileSync: vi.fn()
  }
})
vi.mock('sql.js', () => {
  class FakeDb {
    private rows = new Map<string, any>()

    run(sql: string, params?: any[]) {
      if (sql.includes('INSERT OR REPLACE INTO connections')) {
        const [id, name, host, port, user, password, database, ssl] = params || []
        this.rows.set(id, { id, name, host, port, user, password, database, ssl })
      }
      if (sql.startsWith('DELETE FROM connections')) {
        const [id] = params || []
        this.rows.delete(id)
      }
    }

    exec(sql: string, params?: any[]) {
      if (sql.startsWith('SELECT * FROM connections WHERE id = ?')) {
        const [id] = params || []
        const row = this.rows.get(id)
        if (!row) return []
        return [{ columns: ['id', 'name', 'host', 'port', 'user', 'password', 'database', 'ssl'], values: [[row.id, row.name, row.host, row.port, row.user, row.password, row.database, row.ssl]] }]
      }
      if (sql.startsWith('SELECT * FROM connections')) {
        const values = Array.from(this.rows.values()).map((row) => [row.id, row.name, row.host, row.port, row.user, row.password, row.database, row.ssl])
        return [{ columns: ['id', 'name', 'host', 'port', 'user', 'password', 'database', 'ssl'], values }]
      }
      return []
    }

    export() {
      return new Uint8Array()
    }

    close() {
      return
    }
  }

  return {
    __esModule: true,
    default: vi.fn(async () => ({ Database: FakeDb })),
    initSqlJs: vi.fn(async () => ({ Database: FakeDb }))
  }
})

import { ConnectionManager } from '../connection-manager'
import mysql from 'mysql2/promise'

describe('ConnectionManager', () => {
  let manager: ConnectionManager

  beforeEach(async () => {
    manager = new ConnectionManager()
    await manager.ensureInitialized()
  })

  it('stores and lists connections without exposing passwords', async () => {
    const config = {
      name: 'Local MySQL',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: 'secret',
      database: 'test',
      ssl: false
    }

    const saved = await manager.saveConnection(config)
    expect(saved.id).toBeDefined()
    expect(saved.password).toBe('secret')

    const connections = manager.listConnections()
    expect(connections).toHaveLength(1)
    expect(connections[0]).toEqual(expect.objectContaining({
      id: saved.id,
      name: 'Local MySQL',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: '',
      database: 'test',
      ssl: false
    }))
  })

  it('deletes a connection successfully', async () => {
    const saved = await manager.saveConnection({
      name: 'Delete Test',
      host: '127.0.0.1',
      port: 3306,
      user: 'user',
      password: 'secret',
      database: 'test',
      ssl: false
    })

    await manager.deleteConnection(saved.id!)
    expect(manager.listConnections()).toHaveLength(0)
  })

  describe('connection probes', () => {
    const config = {
      name: 'Probe',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: '',
      database: '',
      ssl: false
    }

    const stubPool = (query: () => Promise<unknown>, end: () => Promise<void> = async () => {}) => {
      const pool = { query: vi.fn(query), end: vi.fn(end) }
      ;(mysql.createPool as any).mockReturnValue(pool)
      return pool
    }

    // Runs a probe to completion under fake timers, so the ten second ceiling
    // costs the test no wall clock.
    const runProbe = async (start: () => Promise<any>, ms: number) => {
      vi.useFakeTimers()
      try {
        const pending = start()
        await vi.advanceTimersByTimeAsync(ms)
        return await pending
      } finally {
        vi.useRealTimers()
      }
    }

    it('returns a timeout error when the server accepts but never answers', async () => {
      // This is what a port forward to a stalled container looks like:
      // mysql2 has already cleared connectTimeout by this point, so nothing
      // but an explicit ceiling can rescue the UI from a permanent "Testing...".
      stubPool(() => new Promise(() => {}))

      const result = await runProbe(() => manager.testConnection(config), 10000)

      expect(result.success).toBe(false)
      expect(result.error).toContain('No response from 127.0.0.1:3306')
    })

    it('still returns when the pool refuses to close', async () => {
      stubPool(
        () => Promise.resolve([{ 1: 1 }]),
        () => new Promise(() => {})
      )

      const result = await runProbe(() => manager.testConnection(config), 12000)

      expect(result).toEqual({ success: true })
    })

    it('reports a driver error and closes the pool', async () => {
      const pool = stubPool(() => Promise.reject(new Error('ER_ACCESS_DENIED_ERROR')))

      const result = await runProbe(() => manager.testConnection(config), 10000)

      expect(result).toEqual({ success: false, error: 'ER_ACCESS_DENIED_ERROR' })
      expect(pool.end).toHaveBeenCalled()
    })

    it('bounds connect() as well, so it cannot hang either', async () => {
      const saved = await manager.saveConnection(config)
      stubPool(() => new Promise(() => {}))

      const result = await runProbe(() => manager.connect(saved.id!), 10000)

      expect(result.success).toBe(false)
      expect(result.error).toContain('No response from')
    })

    it('closes the probe pool when connect() fails, so it does not leak', async () => {
      const saved = await manager.saveConnection(config)
      const pool = stubPool(() => Promise.reject(new Error('ER_ACCESS_DENIED_ERROR')))

      const result = await manager.connect(saved.id!)

      expect(result.success).toBe(false)
      expect(pool.end).toHaveBeenCalled()
    })
  })

  describe('findTables', () => {
    const config = {
      name: 'Search',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: '',
      database: '',
      ssl: false
    }

    // Reaches into the live connection map so that findTables runs against a
    // real pool interface without going through connect() and its probes.
    const withPool = (query: any) => {
      const pool = { query: vi.fn(query), end: vi.fn(async () => {}) }
      ;(manager as any).connections.set('conn1', { connected: true, pool, config: { id: 'conn1' } })
      return pool
    }

    it('returns schema-qualified matches across databases', async () => {
      const pool = withPool(async () => [
        [
          { TABLE_SCHEMA: 'crm', TABLE_NAME: 'customers', TABLE_TYPE: 'BASE TABLE', TABLE_COMMENT: '', TABLE_ROWS: 40 },
          { TABLE_SCHEMA: 'billing', TABLE_NAME: 'customer_orders', TABLE_TYPE: 'BASE TABLE', TABLE_COMMENT: 'Orders', TABLE_ROWS: 900 }
        ],
        []
      ])

      const results = await manager.findTables('conn1', 'customer')

      expect(results).toEqual([
        { database: 'crm', name: 'customers', type: 'BASE TABLE', comment: '', rows: 40, engine: '' },
        { database: 'billing', name: 'customer_orders', type: 'BASE TABLE', comment: 'Orders', rows: 900, engine: '' }
      ])
      // The search is not scoped to one schema, unlike getSchemaCatalog.
      expect(pool.query.mock.calls[0][0]).not.toContain('TABLE_SCHEMA = ?')
    })

    it('escapes LIKE wildcards so a term cannot match everything', async () => {
      const pool = withPool(async () => [[], []])

      await manager.findTables('conn1', '100%_off')

      const [sql, params] = pool.query.mock.calls[0] as [string, any[]]
      expect(params[0]).toBe('%100\\%\\_off%')
      expect(sql).toContain("ESCAPE '\\\\'")
    })

    it('refuses to search a connection that is not connected', async () => {
      await expect(manager.findTables('missing', 'customer')).rejects.toThrow('Not connected')
    })
  })
})
