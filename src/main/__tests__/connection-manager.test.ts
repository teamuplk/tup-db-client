import { describe, expect, it, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString()
  }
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
})
