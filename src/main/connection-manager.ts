import { v4 as uuidv4 } from 'uuid'
import initSqlJs, { Database } from 'sql.js'
import mysql, { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise'
import log from 'electron-log'
import { app, safeStorage } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'

/** Catalog size sent around; callers that truncate on it must say so. */
export const SCHEMA_CATALOG_LIMIT = 300

/** Ceiling for a connection probe, since the driver only bounds the handshake. */
const PROBE_TIMEOUT_MS = 10000
const POOL_CLOSE_TIMEOUT_MS = 2000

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

export interface SchemaCatalogEntry {
  name: string
  type: string
  comment: string
  rows: number
  engine: string
}

/**
 * Wraps an identifier in backticks, rejecting the characters that could break
 * out of the quoting. Database and table names reach this from user input and
 * from model-generated SQL, so neither is trusted.
 */
export function quoteIdentifier(identifier: string): string {
  if (!identifier || /[`\u0000-\u001f]/.test(identifier)) {
    throw new Error(`Invalid identifier: ${identifier}`)
  }
  return `\`${identifier}\``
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

    this.localDb.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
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
    const target = `${config.host}:${config.port}`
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
      await this.withTimeout(pool.query('SELECT 1'), PROBE_TIMEOUT_MS, this.unreachableMessage(target))
      await this.closePool(pool)
      log.info(`Connection test succeeded for ${target}`)
      return { success: true }
    } catch (error: any) {
      await this.closePool(pool)
      log.warn(`Connection test failed for ${target}: ${error?.message}`)
      return { success: false, error: error?.message || 'Connection failed' }
    }
  }

  /**
   * Bounds a probe that the driver cannot bound on its own.
   *
   * mysql2's `connectTimeout` only covers the TCP connect and handshake. Once
   * those complete the timer is cleared, so a server that accepts a connection
   * and then goes silent — a misconfigured TLS handshake, or a port forward to
   * a container that is not answering — leaves the query pending forever. The
   * UI would then sit on "Testing..." with no way out, so every probe gets an
   * explicit ceiling here.
   */
  private async withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    })

    // The probe keeps running after we stop waiting for it, so make sure a
    // later rejection from it does not become an unhandled rejection.
    promise.catch(() => {})

    try {
      return await Promise.race([promise, timeout])
    } finally {
      clearTimeout(timer!)
    }
  }

  /**
   * Closes a probe pool without letting a wedged socket hold up the reply.
   * A pool that will not close cleanly is abandoned rather than awaited.
   */
  private async closePool(pool: Pool | null): Promise<void> {
    if (!pool) return
    try {
      await this.withTimeout(
        pool.end(),
        POOL_CLOSE_TIMEOUT_MS,
        `the connection pool did not close within ${Math.round(POOL_CLOSE_TIMEOUT_MS / 1000)}s and was abandoned`
      )
    } catch (error: any) {
      log.warn(`Pool did not close cleanly: ${error?.message}`)
    }
  }

  private unreachableMessage(target: string): string {
    return (
      `No response from ${target} after ${Math.round(PROBE_TIMEOUT_MS / 1000)}s. ` +
      'Check the host and port, and that the server is reachable from this machine.'
    )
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

    let pool: Pool | null = null
    try {
      pool = mysql.createPool({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        ssl: config.ssl ? { rejectUnauthorized: true } : undefined,
        waitForConnections: true,
        connectionLimit: 5
      })

      // Same reasoning as testConnection: a server that accepts and then stalls
      // would otherwise leave "Connecting..." on screen indefinitely.
      await this.withTimeout(
        pool.query('SELECT 1'),
        PROBE_TIMEOUT_MS,
        this.unreachableMessage(`${config.host}:${config.port}`)
      )
      this.connections.set(id, { config, pool, connected: true })
      log.info(`Connected to ${config.name}`)
      return { success: true }
    } catch (error: any) {
      // A failed probe must not leak the pool (and its sockets) — the timeout
      // path above is exactly the case most likely to land here.
      await this.closePool(pool)
      log.warn(`Failed to connect to ${config.name}: ${error?.message}`)
      return { success: false, error: error?.message || 'Connection failed' }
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

    // Qualified by schema rather than by a `USE` statement: a pool hands out
    // different sessions per query, so session state cannot be relied on.
    const [rows] = await conn.pool!.query<RowDataPacket[]>(
      database
        ? 'SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?'
        : 'SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()',
      database ? [database] : []
    )
    return rows.map(r => ({ name: r.TABLE_NAME, type: r.TABLE_TYPE }))
  }

  async getSchemaCatalog(connectionId: string, database: string, limit: number = SCHEMA_CATALOG_LIMIT): Promise<SchemaCatalogEntry[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')
    if (!database) throw new Error('A database must be selected')

    const [rows] = await conn.pool!.query<RowDataPacket[]>(
      `SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT, TABLE_ROWS, ENGINE
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME
       LIMIT ${Math.max(1, Math.floor(limit))}`,
      [database]
    )

    return rows.map(r => ({
      name: String(r.TABLE_NAME),
      type: String(r.TABLE_TYPE),
      comment: r.TABLE_COMMENT ? String(r.TABLE_COMMENT) : '',
      rows: Number(r.TABLE_ROWS) || 0,
      engine: r.ENGINE ? String(r.ENGINE) : ''
    }))
  }

  /**
   * Finds tables by name across every database the account can see.
   *
   * A question that spans schemas cannot be answered from one catalog, so the
   * model needs a way to ask "where does a table called customers live" without
   * walking the databases one at a time. The match is case insensitive and the
   * result is capped, because a common substring can match thousands of tables.
   */
  async findTables(
    connectionId: string,
    term: string,
    limit: number = 50
  ): Promise<(SchemaCatalogEntry & { database: string })[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')

    const like = `%${term.replace(/[\\%_]/g, m => `\\${m}`)}%`
    const [rows] = await conn.pool!.query<RowDataPacket[]>(
      `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE, TABLE_COMMENT, TABLE_ROWS
       FROM information_schema.TABLES
       WHERE TABLE_NAME LIKE ? ESCAPE '\\\\'
       ORDER BY TABLE_SCHEMA, TABLE_NAME
       LIMIT ${Math.max(1, Math.floor(limit))}`,
      [like]
    )

    return rows.map(r => ({
      database: String(r.TABLE_SCHEMA),
      name: String(r.TABLE_NAME),
      type: String(r.TABLE_TYPE),
      comment: r.TABLE_COMMENT ? String(r.TABLE_COMMENT) : '',
      rows: Number(r.TABLE_ROWS) || 0,
      engine: ''
    }))
  }

  async executeQuery(
    connectionId: string,
    database: string,
    sql: string,
    options?: { timeoutMs?: number }
  ): Promise<{ columns: string[]; rows: any[]; affectedRows: number }> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')

    // The database is selected on a single checked-out session so that the
    // statement that follows it resolves unqualified table names against the
    // same database. Running `USE` on the pool and the query on the pool
    // separately can land on two different connections.
    const session = await conn.pool!.getConnection()
    try {
      if (database) {
        await session.query(`USE ${quoteIdentifier(database)}`)
      }

      // Callers that must not hang forever (the AI agent) pass a timeout;
      // the manual editor deliberately does not, so long queries still work.
      const [results, fields] = options?.timeoutMs
        ? await session.query({ sql, timeout: options.timeoutMs })
        : await session.query(sql)

      if (!Array.isArray(results)) {
        return { columns: [], rows: [], affectedRows: (results as any).affectedRows || 0 }
      }

      const rows = results as RowDataPacket[]
      const columns = fields ? fields.map((f: any) => f.name) : []
      return { columns, rows, affectedRows: 0 }
    } finally {
      session.release()
    }
  }

  async describeTable(connectionId: string, database: string, table: string): Promise<any[]> {
    const conn = this.connections.get(connectionId)
    if (!conn?.connected) throw new Error('Not connected')

    const target = database
      ? `${quoteIdentifier(database)}.${quoteIdentifier(table)}`
      : quoteIdentifier(table)

    const [rows] = await conn.pool!.query<RowDataPacket[]>(`DESCRIBE ${target}`)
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

  async getSetting(key: string): Promise<string | null> {
    await this.ensureInitialized()
    if (!this.localDb) return null
    const results = this.localDb.exec('SELECT value FROM settings WHERE key = ?', [key])
    if (results.length === 0 || results[0].values.length === 0) return null
    return String(results[0].values[0][0] ?? '')
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.ensureInitialized()
    if (!this.localDb) return
    this.localDb.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value])
    this.saveToFile()
  }

  /**
   * Secrets such as the AI provider API key share the password treatment:
   * encrypted with safeStorage before they ever reach the local database.
   */
  async getSecretSetting(key: string): Promise<string | null> {
    const stored = await this.getSetting(key)
    if (!stored) return null
    return this.decodePassword(stored)
  }

  async setSecretSetting(key: string, value: string): Promise<void> {
    if (!value) {
      await this.setSetting(key, '')
      return
    }
    await this.setSetting(key, this.encodePassword(value))
  }

  private encodePassword(password: string): string {
    if (!password) return ''
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure credential storage is unavailable on this system')
    }

    const encrypted = safeStorage.encryptString(password)
    return `${this.passwordPrefix}${encrypted.toString('base64')}`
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