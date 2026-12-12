import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { SchemaCache } from '../schema-cache'
import type { ConnectionManager } from '../connection-manager'

const catalog = [
  { name: 'users', type: 'BASE TABLE', comment: 'App users', rows: 1200, engine: 'InnoDB' }
]

function fakeManager(overrides: Partial<Record<string, any>> = {}) {
  return {
    getSchemaCatalog: vi.fn().mockResolvedValue(catalog),
    describeTable: vi.fn().mockResolvedValue([{ Field: 'id', Type: 'int', Null: 'NO', Key: 'PRI' }]),
    ...overrides
  } as unknown as ConnectionManager
}

describe('SchemaCache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('caches the catalog so a repeat question costs no extra query', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache()

    await cache.getCatalog(manager, 'conn1', 'shop')
    await cache.getCatalog(manager, 'conn1', 'shop')

    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(1)
  })

  it('keys the cache by connection and database together', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache()

    await cache.getCatalog(manager, 'conn1', 'shop')
    await cache.getCatalog(manager, 'conn1', 'billing')
    await cache.getCatalog(manager, 'conn2', 'shop')

    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(3)
  })

  it('caches described columns separately per table', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache()

    await cache.getColumns(manager, 'conn1', 'shop', 'users')
    await cache.getColumns(manager, 'conn1', 'shop', 'users')
    expect(manager.describeTable).toHaveBeenCalledTimes(1)

    await cache.getColumns(manager, 'conn1', 'shop', 'orders')
    expect(manager.describeTable).toHaveBeenCalledTimes(2)
  })

  it('refetches once the entry has expired', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache(1000)

    await cache.getCatalog(manager, 'conn1', 'shop')
    vi.advanceTimersByTime(1001)
    await cache.getCatalog(manager, 'conn1', 'shop')

    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(2)
  })

  it('still serves a cached entry before the ttl elapses', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache(1000)

    await cache.getCatalog(manager, 'conn1', 'shop')
    vi.advanceTimersByTime(999)
    await cache.getCatalog(manager, 'conn1', 'shop')

    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(1)
  })

  it('evicts the least recently used entry when full', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache(60000, 2)

    await cache.getCatalog(manager, 'conn1', 'a')
    await cache.getCatalog(manager, 'conn1', 'b')
    // Touching 'a' makes 'b' the coldest entry.
    await cache.getCatalog(manager, 'conn1', 'a')
    await cache.getCatalog(manager, 'conn1', 'c')

    await cache.getCatalog(manager, 'conn1', 'b')

    // 'a' and 'c' survived, 'b' was evicted and had to be refetched.
    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(4)
  })

  it('drops everything for a deleted connection', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache()

    await cache.getCatalog(manager, 'conn1', 'shop')
    await cache.getColumns(manager, 'conn1', 'shop', 'users')
    expect(cache.size).toBe(2)

    cache.invalidate('conn1')
    expect(cache.size).toBe(0)
  })

  it('leaves other connections alone when one is invalidated', async () => {
    const manager = fakeManager()
    const cache = new SchemaCache()

    await cache.getCatalog(manager, 'conn1', 'shop')
    await cache.getCatalog(manager, 'conn2', 'shop')
    cache.invalidate('conn1')

    expect(cache.size).toBe(1)
    await cache.getCatalog(manager, 'conn2', 'shop')
    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(2)
  })

  it('does not cache a failed lookup', async () => {
    const manager = fakeManager({
      getSchemaCatalog: vi.fn().mockRejectedValue(new Error('not connected'))
    })
    const cache = new SchemaCache()

    await expect(cache.getCatalog(manager, 'conn1', 'shop')).rejects.toThrow('not connected')
    await expect(cache.getCatalog(manager, 'conn1', 'shop')).rejects.toThrow('not connected')

    expect(manager.getSchemaCatalog).toHaveBeenCalledTimes(2)
  })
})
