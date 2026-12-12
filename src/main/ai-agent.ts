import log from 'electron-log'
import { v4 as uuidv4 } from 'uuid'
import { ConnectionManager, SchemaCatalogEntry, SCHEMA_CATALOG_LIMIT } from './connection-manager'
import { SchemaCache } from './schema-cache'
import { guardSql, SqlGuardError, DEFAULT_ROW_LIMIT } from './sql-guard'

/**
 * Natural language to SQL.
 *
 * The loop is deliberately small and schema-driven: the model is given a
 * compact catalog of the target database, asked to describe only the tables it
 * actually needs, and then to run a single read-only query. Every statement it
 * produces passes through the SQL guard before it reaches a connection.
 */

export interface AiConfig {
  baseUrl: string
  model: string
  apiKey: string
}

export interface AiAskRequest {
  question: string
  connectionId: string
  database: string
}

export interface AiStep {
  label: string
  detail: string
}

/**
 * Mutable state for one AI request. `database` is the target that
 * describe_table and run_query use, which switch_database can move mid-loop.
 */
interface AiSession {
  database: string
  // Stable for the whole ask and sent as x-opencode-session. OpenCode Go
  // rejects chat requests without it (MissingSessionID) and uses it to route
  // and cache per conversation.
  providerSessionId: string
}

export interface AiQueryResult {
  columns: string[]
  rows: any[]
  affectedRows: number
}

export interface AiAskResult {
  question: string
  sql: string
  explanation: string
  steps: AiStep[]
  result: AiQueryResult | null
  error: string | null
}

export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_AI_MODEL = 'gpt-4o-mini'
// OpenCode Go asks clients to identify themselves rather than send a generic
// HTTP-library user agent. Keep the version in step with package.json.
const CLIENT_USER_AGENT = 'tup-db-client/0.1.0'

const MAX_ITERATIONS = 10
const MAX_REPAIRS = 1
const MAX_TOKENS = 800
const ROW_LIMIT = DEFAULT_ROW_LIMIT
/** Per-call ceiling for a provider round trip in the ask loop. */
const REQUEST_TIMEOUT_MS = 60000
/** Statement timeout for model-generated queries. */
const QUERY_TIMEOUT_MS = 30000
/** Bounds on what is fed back to the model after a successful query. */
const MODEL_RESULT_MAX_CHARS = 8000
const MODEL_CELL_MAX_CHARS = 200

/**
 * Local providers (Ollama, LM Studio) typically run without an API key, so
 * "no key configured" must not be an error when the base URL is loopback.
 */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const { hostname } = new URL(baseUrl)
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname)
  } catch {
    return false
  }
}

type ChatRole = 'system' | 'user' | 'assistant' | 'tool'
type ChatMessage = { role: ChatRole; content: string | null; tool_calls?: any[]; tool_call_id?: string }

const TOOLS = [
  {
    type: 'function' as const,
    function: {
      name: 'list_databases',
      description:
        'List every database available on the current connection. Use this to find the database that actually holds the data when the tables you need are not in the current one.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'switch_database',
      description:
        'Make another database on this connection the target for describe_table and run_query, and get back its table catalog. Call this when the question needs tables that the current database does not have.',
      parameters: {
        type: 'object',
        properties: {
          database: { type: 'string', description: 'Exact database name, as returned by list_databases' }
        },
        required: ['database']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'find_tables',
      description:
        'Search for tables by name across every database on this connection. Use this when a question spans databases, or when you know roughly what a table is called but not which database holds it. Returns schema-qualified "database.table" names.',
      parameters: {
        type: 'object',
        properties: {
          term: {
            type: 'string',
            description: 'Substring of the table name to search for, e.g. "customer"'
          }
        },
        required: ['term']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'describe_table',
      description:
        'Get the column structure of one table: column name, type, nullability, key. Call this for the few tables you actually need before writing SQL. Pass "database" to describe a table that lives in a different database than the current target.',
      parameters: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, optionally "database.table"' },
          database: {
            type: 'string',
            description: 'Database the table lives in. Defaults to the current target database.'
          }
        },
        required: ['table']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'run_query',
      description:
        'Run one read-only SQL query (SELECT, SHOW, EXPLAIN, DESCRIBE) and get back the rows. Unqualified table names resolve against the current target database; you may also qualify any table as "database.table" to join across databases in a single query. Results are capped, so always add your own sensible LIMIT and aggregate rather than selecting every column of a large table.',
      parameters: {
        type: 'object',
        properties: { sql: { type: 'string', description: 'A single read-only SQL statement' } },
        required: ['sql']
      }
    }
  }
]

function describeCatalog(catalog: SchemaCatalogEntry[]): string {
  const lines = catalog.map(entry => {
    const comment = entry.comment ? ` -- ${entry.comment}` : ''
    const rows = entry.rows > 0 ? `, ~${entry.rows} rows` : ''
    const view = entry.type === 'VIEW' ? ' (view)' : ''
    return `- ${entry.name}${view}${rows}${comment}`
  })

  return lines.length > 0 ? lines.join('\n') : '- (the database reports no tables)'
}

/**
 * Finds the schemas a statement explicitly qualifies, plus the default one.
 *
 * Only `identifiers` before FROM/JOIN/INTO/UPDATE are considered, so a dotted
 * name in a string literal or a two-part alias is not mistaken for a schema.
 */
function collectSchemas(sql: string, fallback: string): string[] {
  const found = new Set<string>()
  const pattern = /(?:FROM|JOIN|INTO|UPDATE)\s+`?([A-Za-z0-9_$]+)`?\s*\.\s*`?([A-Za-z0-9_$]+)`?/gi

  let match: RegExpExecArray | null
  while ((match = pattern.exec(sql)) !== null) {
    found.add(match[1])
  }

  if (found.size === 0) return [fallback]
  return [...found]
}

/**
 * One line for the history list. A single database is shown plainly; several
 * are shown as a count so the entry stays readable.
 */
function formatDatabaseLabel(databases: string[], fallback: string): string {
  const list = databases.length > 0 ? databases : [fallback]
  if (list.length === 1) return list[0]
  return `${list.length} databases: ${list.join(', ')}`
}

function describeTableMatches(matches: (SchemaCatalogEntry & { database: string })[]): string {
  return matches
    .map(entry => {
      const comment = entry.comment ? ` -- ${entry.comment}` : ''
      const rows = entry.rows > 0 ? `, ~${entry.rows} rows` : ''
      const view = entry.type === 'VIEW' ? ' (view)' : ''
      return `- ${entry.database}.${entry.name}${view}${rows}${comment}`
    })
    .join('\n')
}

function buildSystemPrompt(database: string, catalog: SchemaCatalogEntry[]): string {
  const catalogBlock = describeCatalog(catalog)

  return [
    'You translate a natural language question into a single read-only SQL query for a MySQL database.',
    '',
    `The question starts out aimed at the database "${database}". Its tables are:`,
    catalogBlock,
    // The catalog query is capped; without this the model reads a truncated
    // list as complete and confidently looks in the wrong database.
    ...(catalog.length >= SCHEMA_CATALOG_LIMIT
      ? [
          `NOTE: this catalog is truncated at ${SCHEMA_CATALOG_LIMIT} tables. If the table you need is not listed, use find_tables to search by name instead of assuming it does not exist.`,
          ''
        ]
      : []),
    '',
    'How to work:',
    '1. Read the catalog. If the table you need is not listed, call find_tables to search every database on the connection for it, or list_databases to see what exists. The server holds many databases and the starting one is often not the right one, so check rather than assume.',
    '2. Call describe_table for the few tables you will actually reference, so that you use real column names and never invent one. For a table in another database, pass "database.table".',
    '3. Call run_query with one statement. You may make aggregates or a corrected query if the first result is not what the question asked for.',
    '',
    'Working across databases:',
    '- A single query may join tables from different databases. Qualify any table as "database.table" and MySQL will resolve it, for example:',
    '  SELECT c.name, o.total FROM crm.customers c JOIN billing.orders o ON o.customer_id = c.id',
    '- Prefer this over switch_database when the question genuinely spans databases, because one joined query beats fetching rows from each database separately and combining them yourself.',
    '- switch_database is for when you want to work mostly in one database; it changes the default for unqualified names. It is not required in order to read another database.',
    '- Always describe every table you reference, whichever database it is in, so that the columns you join on are real.',
    '',
    'Rules:',
    '- Unqualified table names in run_query resolve against the current target database. After switch_database they follow you.',
    '- Only read-only statements. Never attempt INSERT, UPDATE, DELETE, DDL, or writes of any kind.',
    '- One statement per call. No semicolon separated batches.',
    '- Always include a LIMIT unless the query aggregates to a small result.',
    '- Join only on keys you have seen in describe_table output. Prefer an explicit JOIN over guessing that a matching column name implies a relationship.',
    '- If the question is ambiguous, run the most reasonable interpretation and explain the assumption in your final message.',
    '',
    'When you are done, reply with a short plain-text explanation of what the query does and what it found, and name the databases you touched if you queried more than the starting one. Do not include the SQL in that final message; the app displays the executed statement separately.'
  ].join('\n')
}

async function requestCompletion(
  config: AiConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  sessionId: string = uuidv4()
): Promise<{ message: any; usage?: any }> {
  // Tolerate a pasted full endpoint: requestCompletion appends
  // /chat/completions itself, so strip a trailing one (and slashes) first.
  const base = config.baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')

  // Combine the caller's signal (user cancel / test-config deadline) with our
  // own per-call timeout, so a provider that accepts the connection and then
  // never answers cannot hang the ask loop forever.
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const onAbort = () => controller.abort((signal as any).reason)
  if (signal.aborted) {
    controller.abort((signal as any).reason)
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
  }

  const doFetch = async (payload: Record<string, unknown>): Promise<Response> => {
    try {
      return await globalThis.fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': CLIENT_USER_AGENT,
          'x-opencode-session': sessionId,
          ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {})
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
    } catch (error: any) {
      if (timedOut) {
        throw new Error(
          `The AI provider did not respond within ${Math.round(REQUEST_TIMEOUT_MS / 1000)} seconds.`
        )
      }
      if (error?.name === 'AbortError') throw error
      throw new Error(`Could not reach the AI provider at ${base}: ${error?.message || error}`)
    }
  }

  try {
    let response = await doFetch({
      model: config.model,
      messages,
      tools: TOOLS,
      tool_choice: 'auto',
      temperature: 0,
      max_tokens: MAX_TOKENS
    })

    if (!response.ok && response.status === 400) {
      // Several OpenAI-compatible endpoints (local servers, newer reasoning
      // models) reject tool_choice / temperature / max_tokens outright.
      // Retry once with the bare minimum before surfacing the error.
      response = await doFetch({ model: config.model, messages })
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      if (response.status === 401 || response.status === 403) {
        throw new Error('The AI provider rejected the API key. Check it in Settings.')
      }
      if (response.status === 404) {
        throw new Error(
          `The AI provider has no model named "${config.model}" at ${base}. Check the model name and base URL in Settings.`
        )
      }
      if (response.status === 429) {
        throw new Error('The AI provider is rate limiting this key. Try again in a moment.')
      }
      throw new Error(`The AI provider returned HTTP ${response.status}. ${detail.slice(0, 300)}`)
    }

    const payload = await response.json()
    const choice = payload?.choices?.[0]
    if (!choice?.message) {
      throw new Error('The AI provider returned an unexpected response.')
    }

    return { message: choice.message, usage: payload.usage }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

function truncateCellForModel(value: any, maxChars: number): any {
  if (value instanceof Uint8Array) return `[binary ${value.byteLength} bytes]`
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') {
    return value.length > maxChars ? `${value.slice(0, maxChars)}...` : value
  }
  if (value !== null && typeof value === 'object') {
    const text = JSON.stringify(value)
    return text.length > maxChars ? `${text.slice(0, maxChars)}...` : value
  }
  return value
}

/**
 * Bounds what a successful query feeds back to the model. The UI keeps the
 * full result; without a cap, 200 rows of wide text/blobs would blow up the
 * context (and the bill) on the next iteration.
 */
function describeResultForModel(result: AiQueryResult): string {
  const truncatedRows = result.rows.map(row => {
    const out: Record<string, any> = {}
    for (const [key, value] of Object.entries(row ?? {})) {
      out[key] = truncateCellForModel(value, MODEL_CELL_MAX_CHARS)
    }
    return out
  })

  let rows = truncatedRows
  let text = JSON.stringify({ columns: result.columns, rows })
  while (text.length > MODEL_RESULT_MAX_CHARS && rows.length > 1) {
    rows = rows.slice(0, -1)
    text = JSON.stringify({ columns: result.columns, rows })
  }
  if (text.length > MODEL_RESULT_MAX_CHARS) {
    text = `${text.slice(0, MODEL_RESULT_MAX_CHARS)}...`
  }

  const truncated = rows.length < result.rows.length || text.length > MODEL_RESULT_MAX_CHARS
  return truncated
    ? `${text}\n\n(Note: result truncated for context — showing ${rows.length} of ${result.rows.length} rows, long values shortened. Aggregate or add a tighter filter if you need more.)`
    : text
}

function describeColumns(rows: any[]): string {
  if (!Array.isArray(rows) || rows.length === 0) return '(the table has no columns)'

  return rows
    .map(row => {
      const field = String(row.Field ?? '')
      const type = String(row.Type ?? '')
      const key = row.Key === 'PRI' ? ' primary key' : row.Key ? ` ${String(row.Key)}` : ''
      const nullable = row.Null === 'YES' ? ' nullable' : ' not null'
      const extra = row.Extra && String(row.Extra) !== '' ? ` ${String(row.Extra)}` : ''
      return `- ${field} ${type}${key}${nullable}${extra}`
    })
    .join('\n')
}

export class AiAgent {
  private connectionManager: ConnectionManager
  private schemaCache: SchemaCache
  private inFlight: AbortController | null = null

  constructor(connectionManager: ConnectionManager, schemaCache: SchemaCache) {
    this.connectionManager = connectionManager
    this.schemaCache = schemaCache
  }

  cancel(): void {
    this.inFlight?.abort()
    this.inFlight = null
  }

  async ask(
    request: AiAskRequest,
    config: AiConfig,
    onStep: (step: AiStep) => void = () => {}
  ): Promise<AiAskResult> {
    const steps: AiStep[] = []
    const record = (label: string, detail: string) => {
      steps.push({ label, detail })
      onStep({ label, detail })
    }

    // A new ask supersedes any previous one still in flight; without this,
    // cancel() would only ever abort the most recent controller and the
    // older request would keep running (and emitting progress) unseen.
    this.inFlight?.abort()
    const controller = new AbortController()
    this.inFlight = controller
    const { signal } = controller

    const base: AiAskResult = {
      question: request.question,
      sql: '',
      explanation: '',
      steps,
      result: null,
      error: null
    }

    try {
      if (!request.question.trim()) {
        return { ...base, error: 'Please enter a question.' }
      }
      if (!request.connectionId || !request.database) {
        return { ...base, error: 'Connect to a database before asking a question.' }
      }
      if (!config.apiKey && !isLocalBaseUrl(config.baseUrl)) {
        return { ...base, error: 'No AI API key is configured. Add one in Settings.' }
      }

      // The database the client happened to have open is only the starting
      // point. The model can move the session elsewhere with switch_database,
      // so the target is tracked separately from the request.
      const session: AiSession = { database: request.database, providerSessionId: uuidv4() }

      record('Inspecting schema', session.database)

      const catalog = await this.schemaCache.getCatalog(
        this.connectionManager,
        request.connectionId,
        session.database
      )
      record('Schema ready', `${catalog.length} tables available`)

      const messages: ChatMessage[] = [
        { role: 'system', content: buildSystemPrompt(request.database, catalog) },
        { role: 'user', content: request.question }
      ]

      let finalSql = ''
      let lastAttemptedSql = ''
      let lastTouchedDatabases: string[] = []
      let finalExplanation = ''
      let queryResult: AiQueryResult | null = null
      // Only failed run_query attempts count against the repair budget.
      // Exploratory errors (a hallucinated table in describe_table, a wrong
      // database in switch_database) are the loop working as intended and
      // must not eat the budget for fixing actual SQL.
      let queryFailures = 0

      for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
        const { message } = await requestCompletion(config, messages, signal, session.providerSessionId)
        messages.push({
          role: 'assistant',
          content: message.content ?? null,
          tool_calls: message.tool_calls
        })

        const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []

        if (toolCalls.length === 0) {
          finalExplanation = String(message.content ?? '').trim()
          break
        }

        for (const call of toolCalls) {
          const name = call?.function?.name
          const args = this.parseArguments(call?.function?.arguments)
          const outcome = await this.runTool(name, args, request, session, record)

          if (outcome.queryFailure) {
            queryFailures++
          }
          if (outcome.sql) {
            // Only a query that actually produced rows is the answer. A later
            // attempt that failed must not overwrite the statement the user
            // is being shown.
            finalSql = outcome.sql
          }
          if (outcome.attemptedSql) {
            lastAttemptedSql = outcome.attemptedSql
          }
          if (outcome.sql) {
            // A statement can join tables from several databases, so history
            // records what the SQL actually references rather than whatever the
            // session happened to be pointed at.
            lastTouchedDatabases = collectSchemas(outcome.sql, session.database)
          }
          if (outcome.result) {
            queryResult = outcome.result
          }

          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: outcome.content
          })
        }

        // Stop spending iterations once the repair budget is gone. A query
        // that already succeeded (queryResult) is still returned below — a
        // later failed attempt must not throw away a good result.
        if (queryFailures > MAX_REPAIRS) break
      }

      if (!queryResult && queryFailures > MAX_REPAIRS) {
        return { ...base, sql: lastAttemptedSql || finalSql, steps, error: 'The generated query could not be repaired.' }
      }

      if (!queryResult) {
        // The model described an answer without running a query. Either it
        // believed it could answer from the schema alone, or every statement
        // it tried was rejected. Neither is what the user asked for.
        return {
          ...base,
          sql: lastAttemptedSql,
          explanation: finalExplanation,
          steps,
          error: lastAttemptedSql
            ? 'The query could not be run.'
            : 'The model did not produce a query for this question.'
        }
      }

      this.connectionManager.addQueryHistory(
        request.connectionId,
        formatDatabaseLabel(lastTouchedDatabases, session.database),
        finalSql
      )

      return {
        ...base,
        sql: finalSql,
        explanation: finalExplanation,
        result: queryResult,
        steps
      }
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        return { ...base, steps, error: 'Cancelled.' }
      }
      log.error('AI request failed:', error)
      return { ...base, steps, error: error?.message || 'The AI request failed.' }
    } finally {
      if (this.inFlight === controller) this.inFlight = null
    }
  }

  private parseArguments(raw: unknown): Record<string, any> {
    if (typeof raw !== 'string' || !raw.trim()) return {}
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  private async runTool(
    name: string,
    args: Record<string, any>,
    request: AiAskRequest,
    session: AiSession,
    record: (label: string, detail: string) => void
  ): Promise<{
    content: string
    repairable: boolean
    /** Set only when a run_query attempt failed; drives the repair budget. */
    queryFailure?: boolean
    sql?: string
    attemptedSql?: string
    result?: AiQueryResult
  }> {
    if (name === 'list_databases') {
      record('Listing databases', 'cross-checking the target database')
      try {
        const databases = await this.connectionManager.getDatabases(request.connectionId)
        return {
          content:
            JSON.stringify(databases) +
            `\n\nThe current target is "${session.database}". ` +
            'Call switch_database to move to a different one if that is where your tables live.',
          repairable: false
        }
      } catch (error: any) {
        return { content: `Error: ${error.message}`, repairable: false }
      }
    }

    if (name === 'switch_database') {
      const database = String(args.database ?? '').trim()
      if (!database) {
        return { content: 'Error: switch_database requires a database name.', repairable: true }
      }

      let available: string[]
      try {
        available = await this.connectionManager.getDatabases(request.connectionId)
      } catch (error: any) {
        return { content: `Error: could not list databases: ${error.message}`, repairable: false }
      }

      // Names come from a model, so they are matched against the server's own
      // list before anything is cached or targeted. An exact match is the only
      // accepted form: MySQL is case sensitive on Linux and a near-miss would
      // silently read the wrong schema.
      const target = available.find(name => name === database)
      if (!target) {
        record('Database not found', database)
        return {
          content:
            `Error: there is no database named "${database}" on this connection. ` +
            `Available databases: ${available.join(', ')}.`,
          repairable: true
        }
      }


      if (target === session.database) {
        try {
          return {
            content: `Already on database "${target}". Its tables are:\n${await this.catalogText(request, target)}`,
            repairable: false
          }
        } catch (error: any) {
          return {
            content: `Error: could not read the schema of "${target}": ${error.message}`,
            repairable: false
          }
        }
      }

      record('Switching database', target)
      session.database = target
      record('Inspecting schema', target)

      try {
        const catalog = await this.schemaCache.getCatalog(
          this.connectionManager,
          request.connectionId,
          target
        )
        record('Schema ready', `${catalog.length} tables available`)
        return {
          content:
            `Now querying database "${target}". Its tables are:\n${describeCatalog(catalog)}\n\n` +
            'describe_table and run_query use this database until you switch again. Use unqualified table names for it, and qualify with "database.table" for any other.',
          repairable: false
        }
      } catch (error: any) {
        // The schema could not be read, so leaving the session pointed at a
        // database we cannot describe would only produce confusing errors.
        session.database = request.database
        record('Schema unavailable', error?.message || String(error))
        return {
          content: `Error: could not read the schema of "${target}": ${error.message}. Staying on "${session.database}".`,
          repairable: true
        }
      }
    }

    if (name === 'find_tables') {
      const term = String(args.term ?? '').trim()
      if (!term) {
        return { content: 'Error: find_tables requires a search term.', repairable: true }
      }
      record('Searching tables', term)
      try {
        const matches = await this.connectionManager.findTables(request.connectionId, term)
        if (matches.length === 0) {
          return {
            content: `No table name contains "${term}" on this connection.`,
            repairable: false
          }
        }
        return { content: describeTableMatches(matches), repairable: false }
      } catch (error: any) {
        return { content: `Error: could not search for tables: ${error.message}`, repairable: true }
      }
    }

    if (name === 'describe_table') {
      // Accepts either a bare table name in the current database or an explicit
      // "database.table" pair, so a cross-schema join can be written without
      // moving the whole session first.
      const raw = String(args.table ?? '').trim()
      if (!raw) {
        return { content: 'Error: describe_table requires a table name.', repairable: true }
      }

      let database = String(args.database ?? '').trim()
      let table = raw
      const dot = raw.indexOf('.')
      if (dot !== -1) {
        if (database) {
          return {
            content: 'Error: pass either "database.table" or a separate database argument, not both.',
            repairable: true
          }
        }
        database = raw.slice(0, dot).replace(/^`|`$/g, '').trim()
        table = raw.slice(dot + 1).replace(/`/g, '').trim()
      }

      if (!table) {
        return { content: 'Error: describe_table requires a table name.', repairable: true }
      }

      if (database && database !== session.database) {
        // A model can name any database it likes, so the qualifier is checked
        // against what the server actually exposes before it reaches a query.
        const resolved = await this.resolveDatabase(request, database)
        if ('error' in resolved) {
          record('Database not found', database)
          return { content: `Error: ${resolved.error}`, repairable: true }
        }
        database = resolved.database
      } else {
        database = session.database
      }

      const label = database === session.database ? table : `${database}.${table}`
      record('Describing table', label)
      try {
        const columns = await this.schemaCache.getColumns(
          this.connectionManager,
          request.connectionId,
          database,
          table
        )
        return { content: describeColumns(columns), repairable: false }
      } catch (error: any) {
        // A hallucinated table name is exactly what this tool call is meant to
        // catch, so the model gets a chance to correct itself.
        return { content: `Error: could not describe "${table}": ${error.message}`, repairable: true }
      }
    }

    if (name === 'run_query') {
      const sql = String(args.sql ?? '').trim()
      if (!sql) {
        return { content: 'Error: run_query requires a sql argument.', repairable: true, queryFailure: true }
      }

      let guarded: string
      try {
        guarded = guardSql(sql, ROW_LIMIT)
      } catch (error: any) {
        const message = error instanceof SqlGuardError ? error.message : `Rejected: ${error.message}`
        record('Query rejected', message)
        return { content: `Error: ${message}`, repairable: true, queryFailure: true, attemptedSql: sql }
      }

      record('Running query', guarded)
      try {
        const result = await this.connectionManager.executeQuery(
          request.connectionId,
          session.database,
          guarded,
          { timeoutMs: QUERY_TIMEOUT_MS }
        )
        record('Query finished', `${result.rows.length} rows returned`)

        return {
          content: describeResultForModel(result),
          repairable: false,
          sql: guarded,
          result
        }
      } catch (error: any) {
        record('Query failed', error?.message || String(error))
        return {
          content: `Database error: ${error?.message || error}`,
          repairable: true,
          queryFailure: true,
          attemptedSql: guarded
        }
      }
    }

    return { content: `Error: unknown tool "${name}".`, repairable: true }
  }

  /**
   * Confirms a database name the model produced against the server's own list.
   * Returns the canonical name, or an explanation of what does exist. The two
   * outcomes are kept distinct so a failure can never be mistaken for a name.
   */
  private async resolveDatabase(
    request: AiAskRequest,
    database: string
  ): Promise<{ database: string } | { error: string }> {
    let available: string[]
    try {
      available = await this.connectionManager.getDatabases(request.connectionId)
    } catch (error: any) {
      return { error: `could not list databases: ${error.message}` }
    }

    const match = available.find(name => name === database)
    if (match) return { database: match }

    return {
      error:
        `there is no database named "${database}" on this connection. ` +
        `Available databases: ${available.join(', ')}.`
    }
  }

  private async catalogText(request: AiAskRequest, database: string): Promise<string> {
    const catalog = await this.schemaCache.getCatalog(
      this.connectionManager,
      request.connectionId,
      database
    )
    return describeCatalog(catalog)
  }
}

/**
 * Cheap round trip used by Settings to confirm a base URL, key and model work
 * together before the user commits to them.
 */
export async function testAiConfig(config: AiConfig): Promise<{ success: boolean; error?: string }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)

  try {
    await requestCompletion(
      config,
      [
        { role: 'system', content: 'Reply with the single word: ok' },
        { role: 'user', content: 'ping' }
      ],
      controller.signal
    )
    return { success: true }
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      return { success: false, error: 'The provider did not respond within 15 seconds.' }
    }
    return { success: false, error: error?.message || 'Connection failed.' }
  } finally {
    clearTimeout(timeout)
  }
}
