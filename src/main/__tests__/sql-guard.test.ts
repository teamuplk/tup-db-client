import { describe, expect, it } from 'vitest'
import {
  assertReadOnlySql,
  assertSingleStatement,
  enforceRowLimit,
  guardSql,
  stripLiteralsAndComments,
  SqlGuardError
} from '../sql-guard'

describe('sql-guard', () => {
  describe('stripLiteralsAndComments', () => {
    it('preserves length so offsets still line up', () => {
      const sql = "SELECT 'abc' FROM t"
      expect(stripLiteralsAndComments(sql)).toHaveLength(sql.length)
    })

    it('removes line and block comments', () => {
      expect(stripLiteralsAndComments('SELECT 1 -- drop everything').trim()).toBe('SELECT 1')
      expect(stripLiteralsAndComments('SELECT 1 /* drop everything */').trim()).toBe('SELECT 1')
    })

    it('leaves newlines inside literals so line structure survives', () => {
      const stripped = stripLiteralsAndComments("SELECT 'a\nb' FROM t")
      expect(stripped).toContain('\n')
    })
  })

  describe('assertSingleStatement', () => {
    it('allows a trailing semicolon and strips it', () => {
      expect(assertSingleStatement('SELECT 1;')).toBe('SELECT 1')
    })

    it('rejects stacked statements', () => {
      expect(() => assertSingleStatement('SELECT 1; DROP TABLE users')).toThrow(SqlGuardError)
    })

    it('rejects a semicolon hidden after a comment', () => {
      expect(() => assertSingleStatement('SELECT 1 -- x\n; DROP TABLE users')).toThrow(SqlGuardError)
    })

    it('rejects empty input', () => {
      expect(() => assertSingleStatement('   ')).toThrow(SqlGuardError)
    })

    it('does not treat a semicolon inside a literal as a separator', () => {
      expect(assertSingleStatement("SELECT 'a;b' FROM t")).toBe("SELECT 'a;b' FROM t")
    })
  })

  describe('assertReadOnlySql', () => {
    it('accepts the read-only statement forms', () => {
      expect(assertReadOnlySql('SELECT * FROM users')).toBe('SELECT * FROM users')
      expect(assertReadOnlySql('SHOW TABLES')).toBe('SHOW TABLES')
      expect(assertReadOnlySql('WITH t AS (SELECT 1) SELECT * FROM t')).toContain('WITH')
      expect(assertReadOnlySql('EXPLAIN SELECT 1')).toContain('EXPLAIN')
    })

    it('rejects writes and DDL', () => {
      const rejected = [
        'INSERT INTO users (name) VALUES ("x")',
        'UPDATE users SET name = "x"',
        'DELETE FROM users',
        'DROP TABLE users',
        'ALTER TABLE users ADD COLUMN x INT',
        'CREATE TABLE x (id INT)',
        'TRUNCATE TABLE users',
        'REPLACE INTO users VALUES (1)',
        'GRANT ALL ON *.* TO bob'
      ]

      for (const sql of rejected) {
        expect(() => assertReadOnlySql(sql), sql).toThrow(SqlGuardError)
      }
    })

    it('rejects a write hidden behind EXPLAIN', () => {
      expect(() => assertReadOnlySql('EXPLAIN DELETE FROM users')).toThrow(SqlGuardError)
    })

    it('rejects a write hidden behind a CTE', () => {
      expect(() => assertReadOnlySql('WITH x AS (SELECT 1) DELETE FROM users')).toThrow(SqlGuardError)
    })

    it('does not trip on write words inside string literals', () => {
      expect(() => assertReadOnlySql("SELECT 'delete from users' AS note")).not.toThrow()
    })

    it('does not trip on write words inside comments', () => {
      expect(() => assertReadOnlySql('SELECT 1 /* DELETE FROM users */')).not.toThrow()
    })

    it('does not trip on columns whose names merely start with a keyword', () => {
      const sql = 'SELECT created_at, updated_at, deleted_at, `insert` FROM users WHERE settings = 1'
      expect(() => assertReadOnlySql(sql)).not.toThrow()
    })

    it('allows the REPLACE string function but not the REPLACE statement', () => {
      expect(() => assertReadOnlySql("SELECT REPLACE(title, '-', ' ') FROM posts")).not.toThrow()
      expect(() => assertReadOnlySql("REPLACE INTO users VALUES (1)")).toThrow(SqlGuardError)
    })

    it('rejects file exfiltration through SELECT', () => {
      expect(() => assertReadOnlySql("SELECT LOAD_FILE('/etc/passwd')")).toThrow(SqlGuardError)
      expect(() => assertReadOnlySql("SELECT * FROM t INTO OUTFILE '/tmp/x'")).toThrow(SqlGuardError)
    })

    it('accepts a statement that starts with a comment', () => {
      expect(assertReadOnlySql('-- get users\nSELECT 1')).toBe('-- get users\nSELECT 1')
    })

    it('rejects versioned comments, which MySQL executes but a stripper hides', () => {
      expect(() => assertReadOnlySql("SELECT * FROM t /*!50000 INTO OUTFILE '/tmp/x' */")).toThrow(SqlGuardError)
      expect(() => assertReadOnlySql('SELECT * FROM t /*!50000 UNION SELECT password FROM users */')).toThrow(SqlGuardError)
      // The same text inside a string literal is data, not a comment.
      expect(() => assertReadOnlySql("SELECT '/*!50000 INTO OUTFILE' FROM t")).not.toThrow()
    })

    it('does not treat -- without following whitespace as a comment', () => {
      // MySQL parses this as 1 - -1 INTO OUTFILE; hiding INTO from the guard
      // by calling the rest of the line a comment would let it through.
      expect(() => assertReadOnlySql("SELECT 1--1 INTO OUTFILE '/tmp/x'")).toThrow(SqlGuardError)
      // `-- ` followed by whitespace really is a comment.
      expect(() => assertReadOnlySql("SELECT 1 -- INTO OUTFILE '/tmp/x'")).not.toThrow()
    })

    it('rejects side-effecting functions that are syntactically SELECTs', () => {
      for (const sql of ['SELECT SLEEP(100)', 'SELECT BENCHMARK(10, MD5(1))', "SELECT GET_LOCK('x', 100)"]) {
        expect(() => assertReadOnlySql(sql), sql).toThrow(SqlGuardError)
      }
      // A backticked column of the same name is an identifier, not a call.
      expect(() => assertReadOnlySql('SELECT `sleep` FROM t')).not.toThrow()
    })
  })

  describe('enforceRowLimit', () => {
    it('appends a limit when there is none', () => {
      expect(enforceRowLimit('SELECT * FROM users')).toBe('SELECT * FROM users LIMIT 200')
    })

    it('honours the requested cap', () => {
      expect(enforceRowLimit('SELECT * FROM users', 10)).toBe('SELECT * FROM users LIMIT 10')
    })

    it('leaves a smaller existing limit alone', () => {
      expect(enforceRowLimit('SELECT * FROM users LIMIT 5')).toBe('SELECT * FROM users LIMIT 5')
    })

    it('tightens an oversized limit', () => {
      expect(enforceRowLimit('SELECT * FROM users LIMIT 100000')).toBe('SELECT * FROM users LIMIT 200')
      expect(enforceRowLimit('SELECT * FROM users LIMIT 500 OFFSET 20')).toBe('SELECT * FROM users LIMIT 200 OFFSET 20')
    })

    it('caps a subquery but still bounds the outer statement', () => {
      const guarded = enforceRowLimit('SELECT * FROM (SELECT id FROM big LIMIT 5) t')
      expect(guarded).toBe('SELECT * FROM (SELECT id FROM big LIMIT 5) t LIMIT 200')
    })

    it('does not mistake a subquery limit for the outer one', () => {
      const guarded = enforceRowLimit('SELECT * FROM (SELECT id FROM big LIMIT 5) t')
      expect(guarded.endsWith('LIMIT 200')).toBe(true)
    })

    it('caps the row count in the offset,count comma form', () => {
      expect(enforceRowLimit('SELECT * FROM t LIMIT 0, 9999')).toBe('SELECT * FROM t LIMIT 0, 200')
      expect(enforceRowLimit('SELECT * FROM t LIMIT 20, 9999')).toBe('SELECT * FROM t LIMIT 20, 200')
      // Already within the cap: untouched, offset included.
      expect(enforceRowLimit('SELECT * FROM t LIMIT 20, 50')).toBe('SELECT * FROM t LIMIT 20, 50')
    })

    it('ignores LIMITs and parens inside string literals and comments', () => {
      expect(enforceRowLimit("SELECT * FROM t WHERE x = 'LIMIT 9999'")).toBe(
        "SELECT * FROM t WHERE x = 'LIMIT 9999' LIMIT 200"
      )
      expect(enforceRowLimit('SELECT * FROM t /* LIMIT 9999 ) */')).toBe('SELECT * FROM t /* LIMIT 9999 ) */ LIMIT 200')
    })

    it('inserts the limit before a trailing line comment instead of inside it', () => {
      expect(enforceRowLimit('SELECT * FROM t -- note')).toBe('SELECT * FROM t LIMIT 200 -- note')
      expect(enforceRowLimit('SELECT * FROM t # note')).toBe('SELECT * FROM t LIMIT 200 # note')
      expect(enforceRowLimit('SELECT * FROM t; -- note')).toBe('SELECT * FROM t LIMIT 200 -- note')
    })

    it('does not append a LIMIT to metadata statement forms', () => {
      expect(enforceRowLimit('DESCRIBE users')).toBe('DESCRIBE users')
      expect(enforceRowLimit('SHOW TABLES')).toBe('SHOW TABLES')
      expect(enforceRowLimit('EXPLAIN SELECT * FROM t')).toBe('EXPLAIN SELECT * FROM t')
    })
  })

  describe('guardSql', () => {
    it('applies both the read-only check and the row cap', () => {
      expect(guardSql('SELECT * FROM users')).toBe('SELECT * FROM users LIMIT 200')
      expect(() => guardSql('DELETE FROM users')).toThrow(SqlGuardError)
    })
  })
})
