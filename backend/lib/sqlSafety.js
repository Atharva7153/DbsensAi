/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
const FORBIDDEN_KEYWORDS = [
  'insert',
  'update',
  'delete',
  'drop',
  'alter',
  'truncate',
  'grant',
  'revoke',
  'attach',
  'detach',
  'pragma',
  'create',
  'replace',
  'vacuum',
  'reindex',
  'load_extension',
  'copy',
  'exec',
  'execute',
  'call',
  'merge'
]

/**
 * Validate and normalize an LLM-generated SQL query into a safe read-only SELECT/WITH query.
 */
export function sanitizeAndValidateSelectSql(rawSql, defaultLimit = 200) {
  if (!rawSql || typeof rawSql !== 'string') {
    return { valid: false, noSql: false, sql: '', error: 'Empty SQL query.' }
  }

  let cleaned = rawSql
    .replace(/```sql/gi, '')
    .replace(/```/g, '')
    .trim()

  if (!cleaned || cleaned === 'NO_SQL' || /^NO_SQL\b/i.test(cleaned)) {
    return { valid: false, noSql: true, sql: '', error: 'No database query required.' }
  }

  // Strip SQL comments so keyword checks cannot be bypassed with inline comments
  cleaned = cleaned
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .trim()

  // Preserve WITH CTEs as well as SELECT
  const withIdx = cleaned.search(/\bWITH\b/i)
  const selectIdx = cleaned.search(/\bSELECT\b/i)

  if (selectIdx === -1) {
    return { valid: false, noSql: false, sql: '', error: 'Query must be a read-only SELECT statement.' }
  }

  const startIdx = withIdx !== -1 && withIdx < selectIdx ? withIdx : selectIdx
  cleaned = cleaned.substring(startIdx).trim()

  // Reject multi-statement queries (trailing single semicolon is allowed)
  const withoutTrailingSemi = cleaned.replace(/;+\s*$/, '').trim()
  if (withoutTrailingSemi.includes(';')) {
    return { valid: false, noSql: false, sql: '', error: 'Multiple SQL statements are not allowed.' }
  }
  cleaned = withoutTrailingSemi

  // Reject forbidden/destructive/meta keywords
  for (const kw of FORBIDDEN_KEYWORDS) {
    const regex = new RegExp(`\\b${kw}\\b`, 'i')
    if (regex.test(cleaned)) {
      return {
        valid: false,
        noSql: false,
        sql: '',
        error: `Query contains unauthorized keyword '${kw.toUpperCase()}' and was blocked.`
      }
    }
  }

  if (/\bINTO\s+(OUTFILE|DUMPFILE|TEMP|TEMPORARY)\b/i.test(cleaned)) {
    return { valid: false, noSql: false, sql: '', error: 'INTO OUTFILE/TEMP clauses are blocked.' }
  }

  // Enforce LIMIT if missing on top-level query
  if (!/\bLIMIT\s+\d+/i.test(cleaned)) {
    cleaned = `${cleaned} LIMIT ${defaultLimit}`
  }

  return { valid: true, noSql: false, sql: cleaned, error: null }
}
