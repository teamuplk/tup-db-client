import { v4 as uuidv4 } from 'uuid'
import initSqlJs, { Database } from 'sql.js'
import mysql, { Pool as MysqlPool, RowDataPacket } from 'mysql2/promise'
import { Pool as PgPool } from 'pg'
import log from 'electron-log'
import { app, safeStorage } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'

export type DatabaseType = 'mysql' | 'postgresql'

export interface DbConnectionConfig {
  id?: string
  name: string
  type?: DatabaseType
  host: string
  port: number
  user: string
  password: string
  database?: string
  schema?: string
  ssl?: boolean
}

interface Connection {
  config: DbConnectionConfig
  pool: MysqlPool | PgPool | null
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
        type TEXT NOT NULL DEFAULT 'mysql',
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        user TEXT NOT NULL,
        password TEXT NOT NULL,
        database TEXT,
        schema TEXT,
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
    this.ensureConnectionSchema()
    this.migrateStoredPasswords()
    this.saveToFile()
  }

  private ensureConnectionSchema(): void {
    const res = this.localDb!.exec('PRAGMA table_info(connections)')
    if (!res.length) return

    const columns = res[0].values.map((row: any[]) => String(row[1]))
    if (!columns.includes('type')) {
      this.localDb!.run(`ALTER TABLE connections ADD COLUMN type TEXT NOT NULL DEFAULT 'mysql'`)
    }
    if (!columns.includes('schema')) {
      this.localDb!.run('ALTER TABLE connections ADD COLUMN schema TEXT')
    }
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

  private async createPool(config: DbConnectionConfig): Promise<MysqlPool | PgPool> {
    if ((config.type || 'mysql') === 'postgresql') {
      return new PgPool({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database || undefined,
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
        options: config.schema ? `-c search_path=${config.schema}` : undefined,
        ssl: config.ssl ? { rejectUnauthorized: true } : undefined
      })
    }

    return mysql.createPool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      ssl: config.ssl ? { rejectUnauthorized: true } : undefined,
      waitForConnections: true,
      connectionLimit: 5
    })
  }

  async saveConnection(config: DbConnectionConfig): Promise<DbConnectionConfig> {
    await this.ensureInitialized()
    const id = config.id || uuidv4()
    const type = config.type || 'mysql'
    const storedPassword = this.encodePassword(config.password)
    this.localDb!.run(
      `INSERT OR REPLACE INTO connections (id, name, type, host, port, user, password, database, schema, ssl) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, config.name, type, config.host, config.port, config.user, storedPassword, config.database || null, config.schema || null, config.ssl ? 1 : 0]
    )
    this.saveToFile()
    return { ...config, id, type }
  }

  listConnections(): DbConnectionConfig[] {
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
        type: obj.type || 'mysql',
        host: obj.host,
        port: obj.port,
        user: obj.user,
        password: '',
        database: obj.database,
        schema: obj.schema || undefined,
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

  async testConnection(config: DbConnectionConfig): Promise<{ success: boolean; error?: string }> {
    let pool: MysqlPool | PgPool | null = null
    try {
      pool = await this.createPool({ ...config, type: config.type || 'mysql' })
      await (pool as any).query('SELECT 1')
      await (pool as any).end()
      return { success: true }
    } catch (error: any) {
      if (pool) await (pool as any).end()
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

    const config: DbConnectionConfig = {
      id: obj.id,
      name: obj.name,
      type: obj.type || 'mysql',
      host: obj.host,
      port: obj.port,
      user: obj.user,
      password: this.decodePassword(String(obj.password || '')),
      database: obj.database,
      schema: obj.schema || undefined,
      ssl: obj.ssl === 1
    }

    try {
      const pool = await this.createPool({ ...config, type: config.type || 'mysql' })
      await (pool as any).query('SELECT 1')
      this.connections.set(id, { config, pool, connected: true })
      log.info(`Connected to ${config.name} (${config.type || 'mysql'})`)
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

    if (conn.config.type === 'postgresql') {
      const result = await (conn.pool as PgPool).query<RowDataPacket[]>(
        'SELECT datname AS database FROM pg_database WHERE datistemplate = false AND datallowconn = true ORDER BY datname'
      )
      return result.rows.map((r: any) => r.database)
    }

    const [rows] = await (conn.pool as MysqlPool).query<RowDataPacket[]>('SHOW DATABASES')
    return rows.map(r => r.Database)
  }

  async getTables(connectionId: string, database: string): Promise<{ name: string; type: string }[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')
    
    if (conn.config.type === 'postgresql') {
      const schema = conn.config.schema || 'public'
      const result = await (conn.pool as PgPool).query<RowDataPacket[]>(
        `SELECT table_name AS name,
                CASE WHEN table_type = 'VIEW' THEN 'VIEW' ELSE 'BASE TABLE' END AS type
         FROM information_schema.tables
         WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW')
         ORDER BY table_name`,
        [schema]
      )
      return result.rows.map((r: any) => ({ name: r.name, type: r.type }))
    }

    if (database) {
      await (conn.pool as MysqlPool).query(`USE \`${database}\``)
    }
    
    const [rows] = await (conn.pool as MysqlPool).query<RowDataPacket[]>(
      'SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()'
    )
    return rows.map(r => ({ name: r.TABLE_NAME, type: r.TABLE_TYPE }))
  }

  async executeQuery(connectionId: string, database: string, sql: string): Promise<{ columns: string[]; rows: any[]; affectedRows: number }> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')

    if (conn.config.type === 'postgresql') {
      const client = await (conn.pool as PgPool).connect()
      try {
        const schema = conn.config.schema || 'public'
        await client.query(`SET search_path TO ${this.quotePgIdent(schema)}`)
        const result = await client.query(sql)
        const columns = result.fields ? result.fields.map(f => f.name) : []
        if (columns.length > 0) {
          return { columns, rows: result.rows, affectedRows: 0 }
        }
        return { columns: [], rows: [], affectedRows: result.rowCount ?? 0 }
      } finally {
        client.release()
      }
    }

    if (database) {
      await (conn.pool as MysqlPool).query(`USE \`${database}\``)
    }

    const [results, fields] = await (conn.pool as MysqlPool).query(sql)
    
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

    if (conn.config.type === 'postgresql') {
      const schema = conn.config.schema || 'public'
      const client = await (conn.pool as PgPool).connect()
      try {
        const [colResult, pkResult] = await Promise.all([
          client.query(
            `SELECT column_name, data_type, udt_name, character_maximum_length, is_nullable, column_default
             FROM information_schema.columns
             WHERE table_schema = $1 AND table_name = $2
             ORDER BY ordinal_position`,
            [schema, table]
          ),
          client.query(
            `SELECT kcu.column_name
             FROM information_schema.table_constraints tc
             JOIN information_schema.key_column_usage kcu
               ON tc.constraint_name = kcu.constraint_name
              AND tc.table_schema = kcu.table_schema
             WHERE tc.constraint_type = 'PRIMARY KEY'
               AND tc.table_schema = $1
               AND tc.table_name = $2`,
            [schema, table]
          )
        ])

        const pkSet = new Set(pkResult.rows.map((r: any) => r.column_name))
        return colResult.rows.map((c: any) => ({
          Field: c.column_name,
          Type: c.character_maximum_length
            ? `${c.udt_name}(${c.character_maximum_length})`
            : c.udt_name,
          Null: c.is_nullable === 'YES' ? 'YES' : 'NO',
          Key: pkSet.has(c.column_name) ? 'PRI' : '',
          Default: c.column_default,
          Extra: ''
        }))
      } finally {
        client.release()
      }
    }

    if (database) {
      await (conn.pool as MysqlPool).query(`USE \`${database}\``)
    }

    const [rows] = await (conn.pool as MysqlPool).query<RowDataPacket[]>(`DESCRIBE \`${table}\``)
    return rows
  }

  private quotePgIdent(value: string): string {
    return `"${value.replace(/"/g, '""')}"`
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