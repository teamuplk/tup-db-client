import { v4 as uuidv4 } from 'uuid'
import initSqlJs, { Database } from 'sql.js'
import mysql, { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise'
import log from 'electron-log'
import { app, safeStorage } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'

export interface MySQLConnectionConfig {
  id?: string
  name: string
  host: string
  port: number
  user: string
  password: string
  database?: string
  ssl?: boolean
}

interface Connection {
  config: MySQLConnectionConfig
  pool: Pool | null
  connected: boolean
}

export class ConnectionManager {
  private connections: Map<string, Connection> = new Map()
  private localDb: Database | null = null
  private dbPath: string
  private initialized: Promise<void>
  private readonly passwordPrefix = 'enc:v1:'

  constructor() {
    this.dbPath = join(app.getPath('userData'), 'connections.db')
    this.initialized = this.initLocalDb()
  }

  private async initLocalDb(): Promise<void> {
    const SQL = await initSqlJs()
    
    if (existsSync(this.dbPath)) {
      const data = readFileSync(this.dbPath)
      this.localDb = new SQL.Database(data)
    } else {
      this.localDb = new SQL.Database()
    }

    this.localDb.run(`
      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        user TEXT NOT NULL,
        password TEXT NOT NULL,
        database TEXT,
        ssl INTEGER DEFAULT 0
      )
    `)
    
    this.localDb.run(`
      CREATE TABLE IF NOT EXISTS query_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id TEXT,
        database TEXT,
        sql TEXT NOT NULL,
        executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `)
    this.migrateStoredPasswords()
    this.saveToFile()
  }

  private saveToFile(): void {
    if (this.localDb) {
      const data = this.localDb.export()
      const buffer = Buffer.from(data)
      writeFileSync(this.dbPath, buffer)
    }
  }

  async ensureInitialized(): Promise<void> {
    await this.initialized
  }

  async saveConnection(config: MySQLConnectionConfig): Promise<MySQLConnectionConfig> {
    await this.ensureInitialized()
    const id = config.id || uuidv4()
    const storedPassword = this.encodePassword(config.password)
    this.localDb!.run(
      `INSERT OR REPLACE INTO connections (id, name, host, port, user, password, database, ssl) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, config.name, config.host, config.port, config.user, storedPassword, config.database || null, config.ssl ? 1 : 0]
    )
    this.saveToFile()
    return { ...config, id }
  }

  listConnections(): MySQLConnectionConfig[] {
    if (!this.localDb) return []
    this.migrateStoredPasswords()
    const results = this.localDb.exec('SELECT * FROM connections')
    if (results.length === 0) return []
    
    const columns = results[0].columns
    return results[0].values.map(row => {
      const obj: any = {}
      columns.forEach((col, i) => { obj[col] = row[i] })
      return {
        id: obj.id,
        name: obj.name,
        host: obj.host,
        port: obj.port,
        user: obj.user,
        password: '',
        database: obj.database,
        ssl: obj.ssl === 1
      }
    })
  }

  async deleteConnection(id: string): Promise<void> {
    await this.ensureInitialized()
    this.disconnect(id)
    this.localDb!.run('DELETE FROM connections WHERE id = ?', [id])
    this.saveToFile()
  }

  async testConnection(config: MySQLConnectionConfig): Promise<{ success: boolean; error?: string }> {
    let pool: Pool | null = null
    try {
      pool = mysql.createPool({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        ssl: config.ssl ? { rejectUnauthorized: true } : undefined,
        connectTimeout: 5000
      })
      await pool.query('SELECT 1')
      await pool.end()
      return { success: true }
    } catch (error: any) {
      if (pool) await pool.end()
      return { success: false, error: error.message }
    }
  }

  async connect(id: string): Promise<{ success: boolean; error?: string }> {
    await this.ensureInitialized()
    const results = this.localDb!.exec('SELECT * FROM connections WHERE id = ?', [id])
    if (results.length === 0 || results[0].values.length === 0) {
      return { success: false, error: 'Connection not found' }
    }

    const columns = results[0].columns
    const row = results[0].values[0]
    const obj: any = {}
    columns.forEach((col, i) => { obj[col] = row[i] })

    const config: MySQLConnectionConfig = {
      id: obj.id,
      name: obj.name,
      host: obj.host,
      port: obj.port,
      user: obj.user,
      password: this.decodePassword(String(obj.password || '')),
      database: obj.database,
      ssl: obj.ssl === 1
    }

    try {
      const pool = mysql.createPool({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        ssl: config.ssl ? { rejectUnauthorized: true } : undefined,
        waitForConnections: true,
        connectionLimit: 5
      })

      await pool.query('SELECT 1')
      this.connections.set(id, { config, pool, connected: true })
      log.info(`Connected to ${config.name}`)
      return { success: true }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  }

  async disconnect(id: string): Promise<void> {
    const conn = this.connections.get(id)
    if (conn?.pool) {
      await conn.pool.end()
      this.connections.delete(id)
      log.info(`Disconnected from ${conn.config.name}`)
    }
  }

  async getDatabases(connectionId: string): Promise<string[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')
    const [rows] = await conn.pool!.query<RowDataPacket[]>('SHOW DATABASES')
    return rows.map(r => r.Database)
  }

  async getTables(connectionId: string, database: string): Promise<{ name: string; type: string }[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')
    
    if (database) {
      await conn.pool!.query(`USE \`${database}\``)
    }
    
    const [rows] = await conn.pool!.query<RowDataPacket[]>(
      'SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()'
    )
    return rows.map(r => ({ name: r.TABLE_NAME, type: r.TABLE_TYPE }))
  }

  async executeQuery(connectionId: string, database: string, sql: string): Promise<{ columns: string[]; rows: any[]; affectedRows: number }> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')

    if (database) {
      await conn.pool!.query(`USE \`${database}\``)
    }

    const [results, fields] = await conn.pool!.query(sql)
    
    if (!Array.isArray(results)) {
      return { columns: [], rows: [], affectedRows: (results as any).affectedRows || 0 }
    }
    
    const rows = results as RowDataPacket[]
    const columns = fields ? fields.map((f: any) => f.name) : []
    return { columns, rows, affectedRows: 0 }
  }

  async describeTable(connectionId: string, database: string, table: string): Promise<any[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')

    if (database) {
      await conn.pool!.query(`USE \`${database}\``)
    }

    const [rows] = await conn.pool!.query<RowDataPacket[]>(`DESCRIBE \`${table}\``)
    return rows
  }

  closeAll(): void {
    for (const [id] of this.connections) {
      this.disconnect(id)
    }
    if (this.localDb) {
      this.localDb.close()
    }
  }

  getConnection(id: string): Connection | undefined {
    return this.connections.get(id)
  }

  addQueryHistory(connectionId: string, database: string, sql: string): void {
    if (!this.localDb) return
    this.localDb.run(
      'INSERT INTO query_history (connection_id, database, sql) VALUES (?, ?, ?)',
      [connectionId, database, sql]
    )
    this.saveToFile()
  }

  getQueryHistory(connectionId?: string, limit: number = 50): { id: number; connectionId: string; database: string; sql: string; executedAt: string }[] {
    if (!this.localDb) return []
    
    let query = 'SELECT * FROM query_history'
    const params: any[] = []
    
    if (connectionId) {
      query += ' WHERE connection_id = ?'
      params.push(connectionId)
    }
    
    query += ' ORDER BY executed_at DESC LIMIT ?'
    params.push(limit)
    
    const results = this.localDb.exec(query, params)
    if (results.length === 0) return []
    
    const columns = results[0].columns
    return results[0].values.map(row => {
      const obj: any = {}
      columns.forEach((col, i) => { obj[col] = row[i] })
      return {
        id: obj.id,
        connectionId: obj.connection_id,
        database: obj.database,
        sql: obj.sql,
        executedAt: obj.executed_at
      }
    })
  }

  clearQueryHistory(connectionId?: string): void {
    if (!this.localDb) return
    if (connectionId) {
      this.localDb.run('DELETE FROM query_history WHERE connection_id = ?', [connectionId])
    } else {
      this.localDb.run('DELETE FROM query_history')
    }
    this.saveToFile()
  }

  deleteQueryHistoryItem(id: number): void {
    if (!this.localDb) return
    this.localDb.run('DELETE FROM query_history WHERE id = ?', [id])
    this.saveToFile()
  }

  async disconnectAll(): Promise<void> {
    for (const [id, conn] of this.connections) {
      if (conn?.pool) {
        await conn.pool.end()
      }
    }
    this.connections.clear()
    log.info('All connections disconnected')
  }

  private encodePassword(password: string): string {
    if (!password) return ''
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(password)
      return `${this.passwordPrefix}${encrypted.toString('base64')}`
    }

    log.warn('Secure credential storage is unavailable on this system; storing password in plaintext')
    return password
  }

  private decodePassword(storedPassword: string): string {
    if (!storedPassword) return ''
    if (!storedPassword.startsWith(this.passwordPrefix)) {
      return storedPassword
    }

    const encoded = storedPassword.slice(this.passwordPrefix.length)
    const encrypted = Buffer.from(encoded, 'base64')
    return safeStorage.decryptString(encrypted)
  }

  private migrateStoredPasswords(): void {
    if (!this.localDb || !safeStorage.isEncryptionAvailable()) {
      if (this.localDb) {
        log.warn('Secure credential storage is unavailable; existing passwords were not migrated')
      }
      return
    }

    const results = this.localDb.exec('SELECT id, password FROM connections')
    if (results.length === 0 || results[0].values.length === 0) return

    const columns = results[0].columns
    const idIndex = columns.indexOf('id')
    const passwordIndex = columns.indexOf('password')
    let updated = false

    for (const row of results[0].values) {
      const id = String(row[idIndex])
      const storedPassword = String(row[passwordIndex] || '')
      if (!storedPassword || storedPassword.startsWith(this.passwordPrefix)) {
        continue
      }

      const encryptedPassword = this.encodePassword(storedPassword)
      this.localDb.run('UPDATE connections SET password = ? WHERE id = ?', [encryptedPassword, id])
      updated = true
    }

    if (updated) {
      this.saveToFile()
    }
  }
}