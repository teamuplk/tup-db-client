import { describe, expect, it, vi, beforeEach } from 'vitest'
import { McpServer } from '../mcp-server'

describe('McpServer', () => {
  const mockConnectionManager = {
    listConnections: vi.fn().mockReturnValue([{ id: 'c1', name: 'Test Connection' }]),
    getDatabases: vi.fn().mockResolvedValue(['db1', 'db2']),
    getTables: vi.fn().mockResolvedValue([{ name: 'table1', type: 'BASE TABLE' }]),
    describeTable: vi.fn().mockResolvedValue([{ Field: 'id', Type: 'int(11)' }]),
    executeQuery: vi.fn().mockResolvedValue({ columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 })
  }

  let server: McpServer

  beforeEach(() => {
    vi.clearAllMocks()
    server = new McpServer(mockConnectionManager as any)
  })

  it('returns a proper initialize response', async () => {
    const result = await (server as any).executeMethod('initialize')
    expect(result).toHaveProperty('protocolVersion')
    expect(result.serverInfo.name).toBe('mysql-manager-mcp')
  })

  it('returns available tools from tools/list', async () => {
    const result = await (server as any).executeMethod('tools/list')
    expect(result.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'list_connections' }),
      expect.objectContaining({ name: 'execute_query' })
    ]))
  })

  it('calls list_connections through tools/call', async () => {
    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'list_connections',
        arguments: {}
      }
    }

    const response = await (server as any).handleRequest(request)
    expect(response.result.content[0].text).toContain('Test Connection')
    expect(mockConnectionManager.listConnections).toHaveBeenCalled()
  })

  it('routes list_databases to connection manager through executeMethod', async () => {
    const result = await (server as any).executeMethod('list_databases', { connectionId: 'c1' })
    expect(result).toHaveProperty('content')
    expect(JSON.parse(result.content[0].text)).toEqual(['db1', 'db2'])
    expect(mockConnectionManager.getDatabases).toHaveBeenCalledWith('c1')
  })

  it('routes execute_query to connection manager through executeMethod', async () => {
    const result = await (server as any).executeMethod('execute_query', {
      connectionId: 'c1',
      database: 'db1',
      sql: 'SELECT 1'
    })
    expect(result).toHaveProperty('content')
    expect(JSON.parse(result.content[0].text)).toEqual({ columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 })
    expect(mockConnectionManager.executeQuery).toHaveBeenCalledWith('c1', 'db1', 'SELECT 1')
  })
})
