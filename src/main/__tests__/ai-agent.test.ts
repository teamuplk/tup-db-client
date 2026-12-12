import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { AiAgent, testAiConfig } from '../ai-agent'
import { SchemaCache } from '../schema-cache'
import type { ConnectionManager } from '../connection-manager'

const CATALOG = [
  { name: 'users', type: 'BASE TABLE', comment: 'App users', rows: 1200, engine: 'InnoDB' },
  { name: 'orders', type: 'BASE TABLE', comment: '', rows: 9000, engine: 'InnoDB' }
]

const USERS_COLUMNS = [
  { Field: 'id', Type: 'int', Null: 'NO', Key: 'PRI', Extra: 'auto_increment' },
  { Field: 'email', Type: 'varchar(255)', Null: 'NO', Key: 'UNI' }
]

function toolCall(id: number, name: string, args: Record<string, unknown>) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id: `call_${id}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }
    ]
  }
}

function finalMessage(text: string) {
  return { role: 'assistant', content: text }
}

function jsonResponse(message: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    text: async () => (ok ? JSON.stringify({}) : 'upstream error'),
    json: async () => ({ choices: [{ message }] })
  }
}

function makeAgent(executeQuery: (sql: string) => Promise<any>) {
  const connectionManager = {
    getSchemaCatalog: vi.fn().mockResolvedValue(CATALOG),
    describeTable: vi.fn().mockResolvedValue(USERS_COLUMNS),
    getDatabases: vi.fn().mockResolvedValue(['shop']),
    executeQuery: vi.fn(async (_c: string, _d: string, sql: string) => executeQuery(sql)),
    addQueryHistory: vi.fn()
  } as unknown as ConnectionManager

  return {
    agent: new AiAgent(connectionManager, new SchemaCache()),
    connectionManager: connectionManager as any
  }
}

const config = { baseUrl: 'https://api.test/v1', model: 'test-model', apiKey: 'sk-test' }
const request = { question: 'show me all users in shop', connectionId: 'conn1', database: 'shop' }

describe('AiAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubFetch(responses: any[]) {
    const fetchMock = vi.fn()
    for (const response of responses) {
      fetchMock.mockResolvedValueOnce(response)
    }
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('describes only the tables it needs, then runs the query', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'describe_table', { table: 'users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('Listed every user in the shop database.'))
    ])

    const { agent, connectionManager } = makeAgent(async () => ({
      columns: ['id', 'email'],
      rows: [{ id: 1, email: 'a@example.com' }],
      affectedRows: 0
    }))

    const result = await agent.ask(request, config)

    expect(result.error).toBeNull()
    expect(result.explanation).toBe('Listed every user in the shop database.')
    expect(result.sql).toBe('SELECT * FROM users LIMIT 200')
    expect(result.result?.rows).toHaveLength(1)
    // orders was never described: the catalog alone was enough to reject it.
    expect(connectionManager.describeTable).toHaveBeenCalledTimes(1)
    expect(connectionManager.describeTable).toHaveBeenCalledWith('conn1', 'shop', 'users')
  })

  it('puts the table catalog in the system prompt and the question in the user turn', async () => {
    const fetchMock = stubFetch([jsonResponse(finalMessage('done'))])

    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    await agent.ask(request, config)

    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    const system = body.messages[0].content

    expect(body.model).toBe('test-model')
    expect(body.temperature).toBe(0)
    expect(system).toContain('users')
    expect(system).toContain('App users')
    expect(system).toContain('orders')
    expect(body.messages[1]).toEqual({ role: 'user', content: request.question })
  })

  it('reuses one provider session id across iterations of an ask, then rotates it', async () => {
    const { agent } = makeAgent(async () => ({
      columns: ['id'],
      rows: [{ id: 1 }],
      affectedRows: 0
    }))

    const first = stubFetch([
      jsonResponse(toolCall(1, 'describe_table', { table: 'users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('done'))
    ])
    await agent.ask(request, config)
    const firstIds = first.mock.calls.map((call: any[]) => call[1].headers['x-opencode-session'])
    expect(firstIds[0]).toBeTruthy()
    expect(new Set(firstIds).size).toBe(1)

    const second = stubFetch([jsonResponse(finalMessage('done again'))])
    await agent.ask(request, config)
    expect(second.mock.calls[0][1].headers['x-opencode-session']).not.toBe(firstIds[0])
  })

  it('rejects a write the model tried to run and lets it recover', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'DELETE FROM users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('Listed the users without modifying anything.'))
    ])

    const { agent, connectionManager } = makeAgent(async () => ({
      columns: ['id'],
      rows: [{ id: 1 }],
      affectedRows: 0
    }))

    const result = await agent.ask(request, config)

    const executed = connectionManager.executeQuery.mock.calls.map((call: any[]) => call[2])
    expect(executed).toEqual(['SELECT * FROM users LIMIT 200'])
    expect(result.sql).toBe('SELECT * FROM users LIMIT 200')
    expect(result.steps.some(s => s.label === 'Query rejected')).toBe(true)
  })

  it('never sends a stacked statement to the database', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT 1; DROP TABLE users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT 1' })),
      jsonResponse(finalMessage('ok'))
    ])

    const { agent, connectionManager } = makeAgent(async () => ({
      columns: ['1'],
      rows: [{ '1': 1 }],
      affectedRows: 0
    }))

    await agent.ask(request, config)

    for (const call of connectionManager.executeQuery.mock.calls) {
      expect(call[2]).not.toMatch(/DROP/i)
    }
  })

  it('feeds a database error back for one self-repair attempt', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT email FROM users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT email FROM accounts' })),
      jsonResponse(finalMessage('The table is named users, not accounts.'))
    ])

    const { agent } = makeAgent(async (sql) => {
      if (sql.includes('accounts')) {
        throw new Error("ER_NO_SUCH_TABLE: Table 'shop.accounts' doesn't exist")
      }
      return { columns: ['email'], rows: [{ email: 'a@example.com' }], affectedRows: 0 }
    })

    const result = await agent.ask(request, config)

    expect(result.error).toBeNull()
    expect(result.sql).toBe('SELECT email FROM users LIMIT 200')
    expect(result.steps.some(s => s.label === 'Query failed')).toBe(true)
  })

  it('reports a helpful error when the query cannot be repaired', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT nope FROM users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT nope FROM also_missing' })),
      jsonResponse(toolCall(3, 'run_query', { sql: 'SELECT nope FROM still_missing' })),
      jsonResponse(finalMessage('I could not find the column.'))
    ])

    const { agent } = makeAgent(async () => {
      throw new Error("ER_BAD_FIELD_ERROR: Unknown column 'nope'")
    })

    const result = await agent.ask(request, config)

    expect(result.error).toContain('could not be repaired')
    expect(result.result).toBeNull()
  })

  it('reports when the model answered without running anything', async () => {
    stubFetch([jsonResponse(finalMessage('I think you want the users table.'))])

    const { agent, connectionManager } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask(request, config)

    expect(result.error).toBe('The model did not produce a query for this question.')
    expect(connectionManager.executeQuery).not.toHaveBeenCalled()
  })

  it('surfaces a rejected API key without leaking the raw response', async () => {
    stubFetch([jsonResponse(null, false, 401)])

    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask(request, config)

    expect(result.error).toContain('rejected the API key')
  })

  it('surfaces an unknown model name', async () => {
    stubFetch([jsonResponse(null, false, 404)])

    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask(request, config)

    expect(result.error).toContain('no model named "test-model"')
  })

  it('surfaces rate limiting', async () => {
    stubFetch([jsonResponse(null, false, 429)])

    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask(request, config)

    expect(result.error).toContain('rate limiting')
  })

  it('refuses to start without an API key', async () => {
    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask(request, { ...config, apiKey: '' })

    expect(result.error).toContain('No AI API key')
  })

  it('allows a keyless local provider', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('ok'))
    ])

    const { agent } = makeAgent(async () => ({ columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 }))
    const result = await agent.ask(request, {
      baseUrl: 'http://localhost:11434/v1',
      model: 'llama3',
      apiKey: ''
    })

    expect(result.error).toBeNull()
    expect(result.result?.rows).toHaveLength(1)
  })

  it('does not spend the repair budget on exploratory tool errors', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'describe_table', { table: 'nope' })),
      jsonResponse(toolCall(2, 'describe_table', { table: 'also_nope' })),
      jsonResponse(toolCall(3, 'run_query', { sql: 'SELECT * FROM accounts' })),
      jsonResponse(toolCall(4, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('ok'))
    ])

    const { agent, connectionManager } = makeAgent(async (sql) => {
      if (sql.includes('accounts')) throw new Error("Table 'shop.accounts' doesn't exist")
      return { columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 }
    })
    // Both describes fail (hallucinated tables); only the one failed
    // run_query may count against MAX_REPAIRS, so the success still stands.
    connectionManager.describeTable.mockRejectedValue(new Error('no such table'))

    const result = await agent.ask(request, config)

    expect(result.error).toBeNull()
    expect(result.sql).toBe('SELECT * FROM users LIMIT 200')
  })

  it('keeps a successful result even if a later attempt fails', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM accounts' })),
      jsonResponse(toolCall(3, 'run_query', { sql: 'SELECT * FROM still_missing' })),
      jsonResponse(toolCall(4, 'run_query', { sql: 'SELECT * FROM nowhere' }))
    ])

    const { agent } = makeAgent(async (sql) => {
      if (sql.includes('users')) return { columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 }
      throw new Error('no such table')
    })

    const result = await agent.ask(request, config)

    expect(result.error).toBeNull()
    expect(result.sql).toBe('SELECT * FROM users LIMIT 200')
  })

  it('truncates large results fed back to the model but keeps the full result for the UI', async () => {
    const fetchMock = stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT bio FROM users' })),
      jsonResponse(finalMessage('ok'))
    ])

    const longRows = Array.from({ length: 50 }, (_, i) => ({ id: i, bio: 'x'.repeat(500) }))
    const { agent } = makeAgent(async () => ({ columns: ['id', 'bio'], rows: longRows, affectedRows: 0 }))

    const result = await agent.ask(request, config)

    expect(result.result?.rows).toHaveLength(50)
    const messages = JSON.parse(fetchMock.mock.calls[1][1].body).messages
    const toolReply = messages.find((m: any) => m.role === 'tool')
    expect(toolReply.content.length).toBeLessThan(9000)
    expect(toolReply.content).toContain('truncated for context')
  })

  it('refuses to start without a selected database', async () => {
    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask({ ...request, database: '' }, config)

    expect(result.error).toContain('Connect to a database')
  })

  it('records the executed statement in query history', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('ok'))
    ])

    const { agent, connectionManager } = makeAgent(async () => ({
      columns: ['id'],
      rows: [],
      affectedRows: 0
    }))

    await agent.ask(request, config)

    expect(connectionManager.addQueryHistory).toHaveBeenCalledWith('conn1', 'shop', 'SELECT * FROM users LIMIT 200')
  })

  it('stops after the iteration cap instead of looping forever', async () => {
    let callCount = 0
    const fetchMock = vi.fn().mockImplementation(async () => {
      callCount += 1
      return jsonResponse(toolCall(callCount, 'describe_table', { table: 'users' }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const { agent } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const result = await agent.ask(request, config)

    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(10)
    expect(result.error).toBeTruthy()
  })

  it('appends the execution steps for the UI as it goes', async () => {
    stubFetch([
      jsonResponse(toolCall(1, 'describe_table', { table: 'users' })),
      jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM users' })),
      jsonResponse(finalMessage('ok'))
    ])

    const { agent } = makeAgent(async () => ({ columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 }))

    const seen: string[] = []
    await agent.ask(request, config, step => seen.push(step.label))

    expect(seen).toEqual([
      'Inspecting schema',
      'Schema ready',
      'Describing table',
      'Running query',
      'Query finished'
    ])
  })

  it('warns the model when the catalog was truncated', async () => {
    const fetchMock = stubFetch([jsonResponse(finalMessage('done'))])

    const { agent, connectionManager } = makeAgent(async () => ({ columns: [], rows: [], affectedRows: 0 }))
    const bigCatalog = Array.from({ length: 300 }, (_, i) => ({
      name: `t${i}`, type: 'BASE TABLE', comment: '', rows: 0, engine: ''
    }))
    connectionManager.getSchemaCatalog.mockResolvedValue(bigCatalog)

    await agent.ask(request, config)

    const system = JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content
    expect(system).toContain('truncated at 300 tables')
    expect(system).toContain('find_tables')
  })

  describe('switch_database', () => {
    // Mirrors the real setup: the client opens whichever database came first
    // from SHOW DATABASES, and the data lives somewhere else entirely.
    const CUSTOMERS = [
      { name: 'customers', type: 'BASE TABLE', comment: '', rows: 40, engine: 'InnoDB' }
    ]

    function makeMultiDbAgent(options: { failCatalogFor?: string } = {}) {
      const connectionManager = {
        getSchemaCatalog: vi.fn(async (_c: string, database: string) => {
          if (options.failCatalogFor === database) throw new Error('access denied for user')
          return database === 'api_hub_db' ? CATALOG : CUSTOMERS
        }),
        describeTable: vi.fn().mockResolvedValue(USERS_COLUMNS),
        getDatabases: vi.fn().mockResolvedValue(['api_hub_db', 'crm']),
        executeQuery: vi.fn(async (_c: string, _d: string, _sql: string) => ({
          columns: ['id'],
          rows: [{ id: 7 }],
          affectedRows: 0
        })),
        addQueryHistory: vi.fn()
      } as unknown as ConnectionManager

      return {
        agent: new AiAgent(connectionManager, new SchemaCache()),
        connectionManager: connectionManager as any
      }
    }

    const startingRequest = {
      question: "show me the customers for admin's organisation",
      connectionId: 'conn1',
      database: 'api_hub_db'
    }

    it('moves the query to the database the model chose', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'list_databases', {})),
        jsonResponse(toolCall(2, 'switch_database', { database: 'crm' })),
        jsonResponse(toolCall(3, 'run_query', { sql: 'SELECT * FROM customers' })),
        jsonResponse(finalMessage('Listed the customers in the crm database.'))
      ])

      const { agent, connectionManager } = makeMultiDbAgent()
      const result = await agent.ask(startingRequest, config)

      expect(result.error).toBeNull()
      // The query ran against crm, not the database the client had open.
      expect(connectionManager.executeQuery).toHaveBeenCalledWith(
        'conn1',
        'crm',
        'SELECT * FROM customers LIMIT 200',
        { timeoutMs: 30000 }
      )
      expect(connectionManager.addQueryHistory).toHaveBeenCalledWith(
        'conn1',
        'crm',
        'SELECT * FROM customers LIMIT 200'
      )
    })

    it('describes tables in the database it switched to', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'switch_database', { database: 'crm' })),
        jsonResponse(toolCall(2, 'describe_table', { table: 'customers' })),
        jsonResponse(toolCall(3, 'run_query', { sql: 'SELECT * FROM customers' })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeMultiDbAgent()
      await agent.ask(startingRequest, config)

      expect(connectionManager.describeTable).toHaveBeenCalledWith('conn1', 'crm', 'customers')
    })

    it('shows the switch in the step timeline', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'switch_database', { database: 'crm' })),
        jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM customers' })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent } = makeMultiDbAgent()
      const seen: string[] = []
      const result = await agent.ask(startingRequest, config, (step) => seen.push(step.label))

      expect(seen).toContain('Switching database')
      const switchStep = result.steps.find(s => s.label === 'Switching database')
      expect(switchStep?.detail).toBe('crm')
    })

    it('refuses a database that does not exist and lists the real ones', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'switch_database', { database: 'crm_v2' })),
        jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM customers' })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeMultiDbAgent()
      await agent.ask(startingRequest, config)

      // A typo must not silently leave the session on the wrong schema.
      const messages = JSON.parse(
        (globalThis.fetch as any).mock.calls[1][1].body
      ).messages
      const toolReply = messages.find((m: any) => m.role === 'tool')
      expect(toolReply.content).toContain('no database named "crm_v2"')
      expect(toolReply.content).toContain('api_hub_db')
      expect(connectionManager.executeQuery).toHaveBeenCalledWith(
        'conn1',
        'api_hub_db',
        'SELECT * FROM customers LIMIT 200',
        { timeoutMs: 30000 }
      )
    })

    it('stays on the original database when the new schema cannot be read', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'switch_database', { database: 'crm' })),
        jsonResponse(toolCall(2, 'run_query', { sql: 'SELECT * FROM users' })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeMultiDbAgent({ failCatalogFor: 'crm' })
      await agent.ask(startingRequest, config)

      expect(connectionManager.executeQuery).toHaveBeenCalledWith(
        'conn1',
        'api_hub_db',
        'SELECT * FROM users LIMIT 200',
        { timeoutMs: 30000 }
      )
    })

    it('tells the model that the target is only a starting point', async () => {
      const fetchMock = stubFetch([jsonResponse(finalMessage('done'))])
      const { agent } = makeMultiDbAgent()
      await agent.ask(startingRequest, config)

      const system = JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content
      expect(system).toContain('switch_database')
      expect(system).toContain('api_hub_db')
    })
  })

  describe('cross-database queries', () => {
    const BILLING = [{ name: 'orders', type: 'BASE TABLE', comment: '', rows: 50, engine: 'InnoDB' }]

    function makeCrossDbAgent() {
      const connectionManager = {
        getSchemaCatalog: vi.fn(async (_c: string, database: string) =>
          database === 'billing' ? BILLING : CATALOG
        ),
        describeTable: vi.fn().mockResolvedValue(USERS_COLUMNS),
        getDatabases: vi.fn().mockResolvedValue(['api_hub_db', 'crm', 'billing']),
        findTables: vi.fn().mockResolvedValue([
          { database: 'crm', name: 'customers', type: 'BASE TABLE', comment: '', rows: 40, engine: '' },
          { database: 'billing', name: 'customer_orders', type: 'BASE TABLE', comment: '', rows: 900, engine: '' }
        ]),
        executeQuery: vi.fn(async (_c: string, _d: string, _sql: string) => ({
          columns: ['name', 'total'],
          rows: [{ name: 'Acme', total: 120 }],
          affectedRows: 0
        })),
        addQueryHistory: vi.fn()
      } as unknown as ConnectionManager

      return {
        agent: new AiAgent(connectionManager, new SchemaCache()),
        connectionManager: connectionManager as any
      }
    }

    const request = {
      question: 'customers and their order totals',
      connectionId: 'conn1',
      database: 'api_hub_db'
    }

    const JOIN_SQL =
      'SELECT c.name, o.total FROM crm.customers c JOIN billing.customer_orders o ON o.customer_id = c.id'

    it('runs a single join across two databases without switching', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'find_tables', { term: 'customer' })),
        jsonResponse(toolCall(2, 'describe_table', { table: 'crm.customers' })),
        jsonResponse(toolCall(3, 'describe_table', { table: 'billing.customer_orders' })),
        jsonResponse(toolCall(4, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('Joined crm and billing.'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      const result = await agent.ask(request, config)

      expect(result.error).toBeNull()
      // No switch: the session stays put and the join does the work.
      expect(result.steps.map(s => s.label)).not.toContain('Switching database')
      expect(connectionManager.executeQuery).toHaveBeenCalledWith(
        'conn1',
        'api_hub_db',
        `${JOIN_SQL} LIMIT 200`,
        { timeoutMs: 30000 }
      )
      expect(result.result?.rows).toHaveLength(1)
    })

    it('describes a table in another database using the dotted form', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'describe_table', { table: 'billing.customer_orders' })),
        jsonResponse(toolCall(2, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      await agent.ask(request, config)

      expect(connectionManager.describeTable).toHaveBeenCalledWith(
        'conn1',
        'billing',
        'customer_orders'
      )
    })

    it('describes a table in another database using the separate argument', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'describe_table', { table: 'customers', database: 'crm' })),
        jsonResponse(toolCall(2, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      await agent.ask(request, config)

      expect(connectionManager.describeTable).toHaveBeenCalledWith('conn1', 'crm', 'customers')
    })

    it('refuses a dotted name whose database does not exist', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'describe_table', { table: 'nope.customers' })),
        jsonResponse(toolCall(2, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      await agent.ask(request, config)

      // A hallucinated schema must not reach describeTable at all.
      expect(connectionManager.describeTable).not.toHaveBeenCalled()
      const messages = JSON.parse((globalThis.fetch as any).mock.calls[1][1].body).messages
      const toolReply = messages.find((m: any) => m.role === 'tool')
      expect(toolReply.content).toContain('no database named "nope"')
    })

    it('rejects a request that names the database twice', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'describe_table', { table: 'crm.customers', database: 'crm' })),
        jsonResponse(toolCall(2, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent } = makeCrossDbAgent()
      await agent.ask(request, config)

      const messages = JSON.parse((globalThis.fetch as any).mock.calls[1][1].body).messages
      const toolReply = messages.find((m: any) => m.role === 'tool')
      expect(toolReply.content).toContain('not both')
    })

    it('searches table names across every database', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'find_tables', { term: 'customer' })),
        jsonResponse(toolCall(2, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      await agent.ask(request, config)

      expect(connectionManager.findTables).toHaveBeenCalledWith('conn1', 'customer')
      const messages = JSON.parse((globalThis.fetch as any).mock.calls[1][1].body).messages
      const toolReply = messages.find((m: any) => m.role === 'tool')
      // Results come back qualified so the model can use them verbatim.
      expect(toolReply.content).toContain('crm.customers')
      expect(toolReply.content).toContain('billing.customer_orders')
    })

    it('records every database a cross-schema join touched in history', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'run_query', { sql: JOIN_SQL })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      await agent.ask(request, config)

      const [connectionId, database, sql] = connectionManager.addQueryHistory.mock.calls[0]
      expect(connectionId).toBe('conn1')
      expect(database).toContain('crm')
      expect(database).toContain('billing')
      // The default database is not claimed when the SQL names its own schemas.
      expect(database).not.toContain('api_hub_db')
      expect(sql).toBe(`${JOIN_SQL} LIMIT 200`)
    })

    it('still records a single database for an unqualified query', async () => {
      stubFetch([
        jsonResponse(toolCall(1, 'run_query', { sql: 'SELECT * FROM users' })),
        jsonResponse(finalMessage('done'))
      ])

      const { agent, connectionManager } = makeCrossDbAgent()
      await agent.ask(request, config)

      expect(connectionManager.addQueryHistory.mock.calls[0][1]).toBe('api_hub_db')
    })

    it('explains cross-database querying in the system prompt', async () => {
      const fetchMock = stubFetch([jsonResponse(finalMessage('done'))])
      const { agent } = makeCrossDbAgent()
      await agent.ask(request, config)

      const system = JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content
      expect(system).toContain('find_tables')
      expect(system).toContain('database.table')
    })
  })
})

describe('testAiConfig', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reports success for a reachable provider', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(finalMessage('ok'))))
    expect(await testAiConfig(config)).toEqual({ success: true })
  })

  it('reports the provider error message on failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(null, false, 401)))
    const result = await testAiConfig(config)

    expect(result.success).toBe(false)
    expect(result.error).toContain('rejected the API key')
  })

  it('retries a 400 with a bare-minimum body for providers that reject tool params', async () => {
    const fetchMock = vi.fn()
    fetchMock
      .mockResolvedValueOnce(jsonResponse(null, false, 400))
      .mockResolvedValueOnce(jsonResponse(finalMessage('ok')))
    vi.stubGlobal('fetch', fetchMock)

    const result = await testAiConfig(config)

    expect(result.success).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(retryBody.tools).toBeUndefined()
    expect(retryBody.max_tokens).toBeUndefined()
    expect(retryBody.model).toBe('test-model')
  })

  it('sends the key as a bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(finalMessage('ok')))
    vi.stubGlobal('fetch', fetchMock)

    await testAiConfig(config)

    const headers = fetchMock.mock.calls[0][1].headers
    expect(headers.Authorization).toBe('Bearer sk-test')
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/v1/chat/completions')
  })

  it('identifies the client and sends a session id OpenCode Go requires', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(finalMessage('ok')))
    vi.stubGlobal('fetch', fetchMock)

    await testAiConfig(config)

    const headers = fetchMock.mock.calls[0][1].headers
    expect(headers['User-Agent']).toMatch(/^tup-db-client\//)
    expect(headers['x-opencode-session']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    )
  })

  it('strips a pasted /chat/completions suffix from the base URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(finalMessage('ok')))
    vi.stubGlobal('fetch', fetchMock)

    await testAiConfig({ ...config, baseUrl: 'https://api.test/v1/chat/completions/' })

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/v1/chat/completions')
  })
})
