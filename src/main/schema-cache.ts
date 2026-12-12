import { ConnectionManager, SchemaCatalogEntry } from './connection-manager'
import log from 'electron-log'

/**
 * Short lived cache for schema metadata.
 *
 * Schema discovery is the expensive part of an AI question and its result is
 * stable within a session, so it is cached per connection and database. A
 * bounded LRU with a TTL keeps a long editing session from pinning an
 * arbitrarily large number of described tables in memory.
 */

const DEFAULT_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_ENTRIES = 40

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

export class SchemaCache {
  private catalog = new Map<string, CacheEntry<SchemaCatalogEntry[]>>()
  private columns = new Map<string, CacheEntry<any[]>>()
  private ttlMs: number
  private maxEntries: number

  constructor(ttlMs: number = DEFAULT_TTL_MS, maxEntries: number = DEFAULT_MAX_ENTRIES) {
    this.ttlMs = ttlMs
    this.maxEntries = maxEntries
  }

  private key(connectionId: string, database: string, table?: string): string {
    return table ? `${connectionId}:${database}:${table}` : `${connectionId}:${database}`
  }

  private read<T>(store: Map<string, CacheEntry<T>>, key: string): T | undefined {
    const entry = store.get(key)
    if (!entry) return undefined

    if (entry.expiresAt <= Date.now()) {
      store.delete(key)
      return undefined
    }

    // Refresh recency so eviction drops genuinely cold entries.
    store.delete(key)
    store.set(key, entry)
    return entry.value
  }

  private write<T>(store: Map<string, CacheEntry<T>>, key: string, value: T): void {
    store.delete(key)
    store.set(key, { value, expiresAt: Date.now() + this.ttlMs })

    while (store.size > this.maxEntries) {
      const oldest = store.keys().next()
      if (oldest.done) break
      store.delete(oldest.value)
    }
  }

  async getCatalog(
    connectionManager: ConnectionManager,
    connectionId: string,
    database: string
  ): Promise<SchemaCatalogEntry[]> {
    const key = this.key(connectionId, database)
    const cached = this.read(this.catalog, key)
    if (cached) return cached

    const catalog = await connectionManager.getSchemaCatalog(connectionId, database)
    this.write(this.catalog, key, catalog)
    log.info(`Schema cache: catalog for ${key} (${catalog.length} tables)`)
    return catalog
  }

  async getColumns(
    connectionManager: ConnectionManager,
    connectionId: string,
    database: string,
    table: string
  ): Promise<any[]> {
    const key = this.key(connectionId, database, table)
    const cached = this.read(this.columns, key)
    if (cached) return cached

    const columns = await connectionManager.describeTable(connectionId, database, table)
    this.write(this.columns, key, columns)
    return columns
  }

  invalidate(connectionId?: string): void {
    if (!connectionId) {
      this.catalog.clear()
      this.columns.clear()
      return
    }

    const prefix = `${connectionId}:`
    for (const store of [this.catalog, this.columns]) {
      for (const key of store.keys()) {
        if (key.startsWith(prefix)) store.delete(key)
      }
    }
  }

  get size(): number {
    return this.catalog.size + this.columns.size
  }
}
