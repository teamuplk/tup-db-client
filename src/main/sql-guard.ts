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
  'DUMPFILE',
  // Functions that are syntactically SELECTs but have side effects or can
  // stall a session indefinitely, which a statement timeout would otherwise
  // be the only defence against. Whole-word checks mean a backticked column
  // named `sleep` is unaffected (identifiers are stripped before checking).
  'SLEEP',
  'BENCHMARK',
  'GET_LOCK',
  'RELEASE_LOCK',
  'IS_FREE_LOCK',
  'IS_USED_LOCK'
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

    // MySQL only treats `--` as a comment when whitespace (or a control
    // character) follows the second dash; `--1` is arithmetic, not a comment.
    // Treating it as one here would hide the rest of the line from the checks
    // below while MySQL still executes it.
    if (
      char === '-' &&
      next === '-' &&
      (i + 2 >= sql.length || /[\s\u0000-\u001f]/.test(sql[i + 2]))
    ) {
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

/** Returns the index just past the quoted run starting at `i` (a quote char). */
function skipQuoted(sql: string, i: number): number {
  const quote = sql[i]
  i++
  while (i < sql.length) {
    if (sql[i] === '\\' && quote !== '`') {
      i += 2
      continue
    }
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2
        continue
      }
      return i + 1
    }
    i++
  }
  return i
}

function isLineCommentStart(sql: string, i: number): boolean {
  if (sql[i] === '#') return true
  return (
    sql[i] === '-' &&
    sql[i + 1] === '-' &&
    (i + 2 >= sql.length || /[\s\u0000-\u001f]/.test(sql[i + 2]))
  )
}

/**
 * Rejects MySQL versioned comments (`/*!50000 ... *\/`), which the stripper
 * above blanks out but the server executes when its version qualifies. That
 * divergence lets a statement hide `INTO OUTFILE` etc. inside a "comment"
 * the guard never sees, so the only safe answer is to refuse them outright.
 * A `/*!` inside a string literal is data, not a comment, and is left alone.
 */
export function assertNoVersionedComments(sql: string): void {
  let i = 0
  while (i < sql.length) {
    const char = sql[i]
    if (char === "'" || char === '"' || char === '`') {
      i = skipQuoted(sql, i)
      continue
    }
    if (char === '/' && sql[i + 1] === '*') {
      if (sql[i + 2] === '!') {
        throw new SqlGuardError(
          'Versioned comments (/*! ... */) are not allowed in generated queries.'
        )
      }
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
      continue
    }
    if (isLineCommentStart(sql, i)) {
      const end = sql.indexOf('\n', i)
      i = end === -1 ? sql.length : end
      continue
    }
    i++
  }
}

/**
 * Index of a trailing line comment (`-- ...` / `# ...` with no newline after
 * it), or -1. Appending a LIMIT after such a comment would comment the LIMIT
 * out, so callers insert before this index instead of at end of string.
 */
function findTrailingLineCommentStart(sql: string): number {
  let i = 0
  while (i < sql.length) {
    const char = sql[i]
    if (char === "'" || char === '"' || char === '`') {
      i = skipQuoted(sql, i)
      continue
    }
    if (char === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
      continue
    }
    if (isLineCommentStart(sql, i)) {
      const end = sql.indexOf('\n', i)
      if (end === -1) return i
      // The comment ends at the newline; anything after it is real SQL again,
      // so a later comment may still be the trailing one.
      i = end
      continue
    }
    i++
  }
  return -1
}

/**
 * Rejects multi-statement input. A trailing semicolon is fine, anything after
 * it is not: `SELECT 1; DROP TABLE users` must never reach the driver.
 */
export function assertSingleStatement(sql: string): string {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new SqlGuardError('The model returned an empty query.')
  }

  assertNoVersionedComments(sql)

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

  // Search the stripped form, whose offsets line up 1:1 with the original:
  // a LIMIT inside a string literal or comment must not be found (rewriting
  // it would corrupt data), and a paren inside a literal must not be taken
  // for the end of a subquery.
  const stripped = stripLiteralsAndComments(statement)

  // MySQL allows a LIMIT only at the very end, so a subquery's LIMIT appears
  // before the final closing paren. Looking only after that paren avoids
  // mistaking `SELECT * FROM (SELECT ... LIMIT 5) t` for a capped statement.
  const lastParen = stripped.lastIndexOf(')')
  const tailStart = lastParen === -1 ? 0 : lastParen + 1
  const tail = stripped.slice(tailStart)

  // Both forms: `LIMIT row_count` and `LIMIT offset, row_count`. In the
  // comma form the *second* number is the cap that matters — checking only
  // the first would let `LIMIT 0, 9999` through untouched.
  const limitMatch = /\bLIMIT\s+(\d+)(?:\s*,\s*(\d+))?/i.exec(tail)

  if (limitMatch) {
    const countGroup = limitMatch[2] !== undefined ? 2 : 1
    const requested = Number(limitMatch[countGroup])
    if (requested <= max) return statement

    const digits = limitMatch[countGroup]
    const digitsStart = tailStart + limitMatch.index + limitMatch[0].lastIndexOf(digits)

    return statement.slice(0, digitsStart) + String(max) + statement.slice(digitsStart + digits.length)
  }

  if (/\bLIMIT\b/i.test(tail)) {
    // A LIMIT we cannot safely rewrite (placeholder or expression); leave the
    // statement untouched rather than mangling it.
    return statement
  }

  // Only row-returning statement forms take a LIMIT. Appending one to
  // DESCRIBE/SHOW/EXPLAIN/TABLE is at best ignored and at worst a syntax
  // error, so those pass through uncapped (they return bounded metadata).
  const leading = stripped.trim().split(/\s+/)[0]?.toUpperCase() ?? ''
  if (leading !== 'SELECT' && leading !== 'WITH') return statement

  // Insert before a trailing line comment so the LIMIT is not commented out,
  // and drop a semicolon stranded before that comment (`SELECT 1; -- x`).
  const commentStart = findTrailingLineCommentStart(statement)
  const core = (commentStart === -1 ? statement : statement.slice(0, commentStart))
    .trim()
    .replace(/;\s*$/, '')
  const comment = commentStart === -1 ? '' : ` ${statement.slice(commentStart).trim()}`

  return `${core} LIMIT ${max}${comment}`
}

/**
 * The single entry point used by the agent before every execution.
 */
export function guardSql(sql: string, limit: number = DEFAULT_ROW_LIMIT): string {
  return enforceRowLimit(assertReadOnlySql(sql), limit)
}
