import { createServer, Server, IncomingMessage, ServerResponse } from 'http'
import { randomBytes } from 'crypto'
import { parse } from 'url'
import log from 'electron-log'
import { ConnectionManager } from './connection-manager'

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: any
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: string | number
  result?: any
  error?: {
    code: number
    message: string
    data?: any
  }
}

export class McpServer {
  private server: Server | null = null
  private port: number = 3456
  private running: boolean = false
  private authToken: string = ''
  private connectionManager: ConnectionManager

  constructor(connectionManager: ConnectionManager) {
    this.connectionManager = connectionManager
  }

  start(port: number = 3456): { success: boolean; port?: number; token?: string; error?: string } {
    if (this.running) {
      return { success: false, error: 'MCP server already running' }
    }

    this.port = port
    this.authToken = randomBytes(32).toString('hex')
    this.server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      if (!this.isAuthorized(req)) {
        this.rejectUnauthorized(res)
        return
      }

      const parsedUrl = parse(req.url || '', true)
      const pathname = parsedUrl.pathname || '/'
      
      if (req.method === 'GET' && (pathname === '/' || pathname === '/mcp')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ 
          name: 'DB Manager MCP', 
          version: '1.0.0',
          status: 'running' 
        }))
        return
      }

      if (req.method === 'POST' && (pathname === '/' || pathname === '/mcp')) {
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.on('end', async () => {
          try {
            const request: JsonRpcRequest = JSON.parse(body)
            const response = await this.handleRequest(request)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(response))
          } catch (e: any) {
            const errorResponse: JsonRpcResponse = {
              jsonrpc: '2.0',
              error: { code: -32700, message: 'Parse error' }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(errorResponse))
          }
        })
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Not found' }))
    })

    this.server.on('error', (err: any) => {
      log.error('MCP server error:', err)
      this.running = false
    })

    try {
      this.server.listen(this.port, '127.0.0.1', () => {
        log.info(`MCP server started on port ${this.port}`)
        this.running = true
      })
      return { success: true, port: this.port, token: this.authToken }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  }

  stop(): { success: boolean } {
    if (this.server) {
      this.server.close()
      this.server = null
      this.running = false
      this.authToken = ''
      log.info('MCP server stopped')
    }
    return { success: true }
  }

  isRunning(): boolean {
    return this.running
  }

  getStatus(): { running: boolean; port?: number; token?: string } {
    return {
      running: this.running,
      port: this.running ? this.port : undefined,
      token: this.running ? this.authToken : undefined
    }
  }

  getPort(): number {
    return this.port
  }

  private isAuthorized(req: IncomingMessage): boolean {
    if (!this.authToken) {
      return false
    }

    const headerToken = req.headers['x-mcp-token']
    const authorization = req.headers.authorization

    const providedToken = Array.isArray(headerToken)
      ? headerToken[0]
      : headerToken || (authorization?.startsWith('Bearer ') ? authorization.slice(7) : '')

    return providedToken === this.authToken
  }

  private rejectUnauthorized(res: ServerResponse): void {
    res.writeHead(401, {
      'Content-Type': 'application/json',
      'WWW-Authenticate': 'Bearer'
    })
    res.end(JSON.stringify({ error: 'Unauthorized' }))
  }

  private async handleRequest(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    try {
      const result = await this.executeMethod(request.method, request.params)
      return {
        jsonrpc: '2.0',
        id: request.id,
        result
      }
    } catch (error: any) {
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32600,
          message: error.message || 'Internal error'
        }
      }
    }
  }

  private async executeMethod(method: string, params?: any): Promise<any> {
    const { connectionId, database, table, sql, data, where } = params || {}

    switch (method) {
      case 'initialize': {
        return {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: {},
            resources: {}
          },
          serverInfo: {
            name: 'db-manager-mcp',
            version: '1.0.0'
          }
        }
      }

      case 'tools/list': {
        return {
          tools: [
            {
              name: 'list_connections',
              description: 'List all saved connections',
              inputSchema: { type: 'object', properties: {} }
            },
            {
              name: 'list_databases',
              description: 'List all databases in a connection',
              inputSchema: { 
                type: 'object', 
                properties: { connectionId: { type: 'string' } },
                required: ['connectionId']
              }
            },
            {
              name: 'list_tables',
              description: 'List all tables in a database',
              inputSchema: { 
                type: 'object', 
                properties: { connectionId: { type: 'string' }, database: { type: 'string' } },
                required: ['connectionId', 'database']
              }
            },
            {
              name: 'describe_table',
              description: 'Get table structure (columns, types)',
              inputSchema: { 
                type: 'object', 
                properties: { connectionId: { type: 'string' }, database: { type: 'string' }, table: { type: 'string' } },
                required: ['connectionId', 'database', 'table']
              }
            },
            {
              name: 'execute_query',
              description: 'Execute a SQL query on a database',
              inputSchema: { 
                type: 'object', 
                properties: { connectionId: { type: 'string' }, database: { type: 'string' }, sql: { type: 'string' } },
                required: ['connectionId', 'database', 'sql']
              }
            }
          ]
        }
      }

      case 'tools/call': {
        const { name, arguments: args } = params || {}
        if (!name) throw new Error('Missing tool name')
        
        const result = await this.executeMethod(name, args)
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        }
      }

      case 'list_connections': {
        const conns = this.connectionManager.listConnections().map(c => ({ id: c.id, name: c.name, type: c.type || 'mysql' }))
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(conns, null, 2)
            }
          ]
        }
      }

      case 'list_databases': {
        if (!connectionId) throw new Error('Missing connectionId parameter')
        const dbs = await this.connectionManager.getDatabases(connectionId)
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(dbs, null, 2)
            }
          ]
        }
      }

      case 'list_tables': {
        if (!connectionId || !database) throw new Error('Missing required parameters')
        const tables = await this.connectionManager.getTables(connectionId, database)
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(tables, null, 2)
            }
          ]
        }
      }

      case 'describe_table': {
        if (!connectionId || !database || !table) throw new Error('Missing required parameters')
        const info = await this.connectionManager.describeTable(connectionId, database, table)
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(info, null, 2)
            }
          ]
        }
      }

      case 'execute_query': {
        if (!connectionId || !database || !sql) throw new Error('Missing required parameters')
        const result = await this.connectionManager.executeQuery(connectionId, database, sql)
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        }
      }

      default:
        throw new Error(`Unknown method: ${method}`)
    }
  }
}