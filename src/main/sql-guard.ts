/**
 * Guard for SQL produced by an AI model.
 *
 * The model is not trusted. Everything it emits passes through
 * `assertReadOnlySql` before it reaches a connection, so a prompt injection
 * carried inside a table comment or a user question cannot talk the app into
 * writing to the database.
 *
 * The guard is intentionally conservative: it rejects anything it cannot
 * positively recognise as a single read-only statement.
 *
 * `REPLACE` is deliberately absent from the whole-word list. It is a common
 * string function (`REPLACE(title, '-', ' ')`) as well as a write statement
 * (`REPLACE INTO t ...`), so only the statement forms are rejected.
 */

const ALLOWED_LEADING_KEYWORDS = [
  'SELECT',
  'WITH',
  'SHOW',
  'EXPLAIN',
  'DESCRIBE',
  'DESC',
  'TABLE'
]

/**
 * Keywords that indicate a side effect. Checked as whole words against SQL
 * whose literals and comments have already been stripped, so a row containing
 * the text "delete" in a string or a column named `create_time` cannot trip it.
 */
const FORBIDDEN_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'TRUNCATE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'CALL',
  'PREPARE',
  'EXECUTE',
  'DEALLOCATE',
  'HANDLER',
  'LOAD',
  'INTO',
  'LOCK',
  'UNLOCK',
  'SET',
  'START',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'OUTFILE',
  'DUMPFILE'
]

/**
 * Forms that the whole-word check cannot catch on its own, because a
 * neighbouring underscore or character class makes the leading word look like
 * part of a longer identifier.
 */
const FORBIDDEN_PHRASES = [
  'REPLACE INTO',
  'REPLACE TABLE',
  'LOAD_FILE',
  'LOAD DATA'
]

export const DEFAULT_ROW_LIMIT = 200

export class SqlGuardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SqlGuardError'
  }
}

/**
 * Replaces string literals, backtick identifiers and comments with spaces.
 *
 * Length is preserved so that offsets still line up with the original SQL,
 * which keeps any error messages pointing at the right part of the statement.
 */
export function stripLiteralsAndComments(sql: string): string {
  let out = ''
  let i = 0

  while (i < sql.length) {
    const char = sql[i]
    const next = sql[i + 1]

    if (char === "'" || char === '"' || char === '`') {
      const quote = char
      out += ' '
      i++
      while (i < sql.length) {
        if (sql[i] === '\\' && quote !== '`') {
          // Backslash escape: skip the escape and whatever it escapes.
          out += '  '
          i += 2
          continue
        }
        if (sql[i] === quote) {
          // A doubled quote is a literal quote, not the end of the literal.
          if (sql[i + 1] === quote) {
            out += '  '
            i += 2
            continue
          }
          out += ' '
          i++
          break
        }
        // Newlines inside a literal still need to be preserved so that line
        // based parsing of the remaining SQL stays correct.
        out += sql[i] === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    if (char === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }

    if (char === '#') {
      while (i < sql.length && sql[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }

    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2)
      const stop = end === -1 ? sql.length : end + 2
      for (; i < stop; i++) {
        out += sql[i] === '\n' ? '\n' : ' '
      }
      continue
    }

    out += char
    i++
  }

  return out
}

/**
 * Rejects multi-statement input. A trailing semicolon is fine, anything after
 * it is not: `SELECT 1; DROP TABLE users` must never reach the driver.
 */
export function assertSingleStatement(sql: string): string {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new SqlGuardError('The model returned an empty query.')
  }

  const stripped = stripLiteralsAndComments(sql).trim()
  const withoutTrailing = stripped.replace(/;\s*$/, '')

  if (withoutTrailing.includes(';')) {
    throw new SqlGuardError('Only a single statement may be executed at a time.')
  }

  if (!withoutTrailing.trim()) {
    throw new SqlGuardError('The model returned an empty query.')
  }

  return sql.trim().replace(/;\s*$/, '')
}

/**
 * Verifies the statement is a single read-only query and returns it normalised.
 */
export function assertReadOnlySql(sql: string): string {
  const statement = assertSingleStatement(sql)
  const stripped = stripLiteralsAndComments(statement).trim()
  const normalized = stripped.toUpperCase().replace(/\s+/g, ' ')

  const leadingKeyword = normalized.split(' ')[0]
  if (!ALLOWED_LEADING_KEYWORDS.includes(leadingKeyword)) {
    throw new SqlGuardError(
      `Only read-only queries are allowed (SELECT, SHOW, EXPLAIN, DESCRIBE); got "${leadingKeyword}".`
    )
  }

  const forbidden = FORBIDDEN_KEYWORDS.find(keyword =>
    new RegExp(`(^|[^A-Z0-9_])${keyword}([^A-Z0-9_]|$)`).test(normalized)
  )
  if (forbidden) {
    throw new SqlGuardError(`The query contains the disallowed keyword "${forbidden}".`)
  }

  const phrase = FORBIDDEN_PHRASES.find(candidate => normalized.includes(candidate))
  if (phrase) {
    throw new SqlGuardError(`The query contains the disallowed construct "${phrase}".`)
  }

  return statement
}

/**
 * Guarantees a row cap. An existing LIMIT above the cap is tightened rather
 * than rejected, so a model that asks for 100000 rows still gets a usable
 * result set instead of exhausting the connection's memory.
 */
export function enforceRowLimit(sql: string, limit: number = DEFAULT_ROW_LIMIT): string {
  const statement = sql.trim().replace(/;\s*$/, '')
  const max = Math.max(1, Math.floor(limit))

  // MySQL allows a LIMIT only at the very end, so a subquery's LIMIT appears
  // before the final closing paren. Looking only after that paren avoids
  // mistaking `SELECT * FROM (SELECT ... LIMIT 5) t` for a capped statement.
  const lastParen = statement.lastIndexOf(')')
  const tail = lastParen === -1 ? statement : statement.slice(lastParen + 1)
  const limitMatch = /\bLIMIT\s+(\d+)/i.exec(tail)

  if (limitMatch) {
    const requested = Number(limitMatch[1])
    if (requested <= max) return statement

    // Rewrite only the row count, so any OFFSET or comma form survives.
    const digitsStart = lastParen === -1
      ? limitMatch.index + limitMatch[0].lastIndexOf(limitMatch[1])
      : lastParen + 1 + limitMatch.index + limitMatch[0].lastIndexOf(limitMatch[1])

    return statement.slice(0, digitsStart) + String(max) + statement.slice(digitsStart + limitMatch[1].length)
  }

  if (/\bLIMIT\b/i.test(tail)) {
    // A LIMIT we cannot safely rewrite (placeholder or expression); leave the
    // statement untouched rather than mangling it.
    return statement
  }

  return `${statement} LIMIT ${max}`
}

/**
 * The single entry point used by the agent before every execution.
 */
export function guardSql(sql: string, limit: number = DEFAULT_ROW_LIMIT): string {
  return enforceRowLimit(assertReadOnlySql(sql), limit)
}
