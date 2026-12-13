import knex from 'knex'
import {
  testDatabaseConnection,
  extractDatabaseSchema,
  executeDynamicQuery
} from '../../../lib/dbConnector.js'
import { sanitizeAndValidateSelectSql } from '../../../lib/sqlSafety.js'

export function normalizeSqlEngineConfig(config = {}) {
  const rawType = String(config.dbType || config.sourceType || '').trim().toLowerCase()
  let dbType = 'postgresql'
  if (rawType.includes('mysql') || rawType.includes('mariadb')) dbType = 'mysql'
  else if (rawType.includes('sqlite')) dbType = 'sqlite'
  else if (rawType.includes('mongo')) dbType = 'mongodb'
  else if (rawType === 'pg' || rawType.includes('postgres')) dbType = 'postgresql'

  return {
    ...config,
    dbType
  }
}

function quoteForEngine(ident, dbType) {
  const s = String(ident || '')
  if (dbType === 'mysql') return `\`${s.replace(/`/g, '``')}\``
  return `"${s.replace(/"/g, '""')}"`
}

export const externalSqlAdapter = {
  type: 'external_sql',

  async connect(config) {
    return this.testConnection(config)
  },

  async testConnection(config) {
    const start = Date.now()
    const norm = normalizeSqlEngineConfig(config)
    const res = await testDatabaseConnection(norm)
    if (!res?.success) {
      throw new Error(res?.error || `Failed to connect to ${norm.dbType}.`)
    }
    return {
      success: true,
      latencyMs: res.latencyMs || Date.now() - start,
      dialect: norm.dbType,
      message: res.message || `Connected to ${norm.dbType} cleanly.`
    }
  },

  async discoverSchemas(config) {
    const norm = normalizeSqlEngineConfig(config)
    if (norm.dbType === 'postgresql') {
      const rows = await this.executeReadOnlyQuery(
        norm,
        `SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('pg_catalog', 'information_schema') ORDER BY schema_name LIMIT 30`
      )
      return rows.map((r) => ({ name: r.schema_name }))
    }
    return [{ name: norm.dbName || 'default', isDefault: true }]
  },

  async discoverTables(config, _schemaName = null, allowedTableNames = null) {
    const schema = await this.getSchema(config, allowedTableNames)
    return (schema.tables || []).map((t) => t.name)
  },

  async getSchema(config, tableNames = null) {
    const norm = normalizeSqlEngineConfig(config)
    const extracted = await extractDatabaseSchema(norm)
    const allow = Array.isArray(tableNames) && tableNames.length > 0
      ? new Set(tableNames.map((t) => String(t)))
      : null
    const tables = (extracted?.tables || []).filter((t) => !allow || allow.has(t.name))
    return {
      tables,
      sourceLabel: `${norm.dbType} (${norm.dbName || norm.host || 'external'})`
    }
  },

  async previewData(config, tableName, limit = 50) {
    const norm = normalizeSqlEngineConfig(config)
    const valid = await this.discoverTables(norm)
    if (!valid.includes(tableName)) {
      throw new Error(`Table '${tableName}' not found in ${norm.dbType} source.`)
    }
    const safeLim = Math.max(1, Math.min(200, Number(limit) || 50))
    const qTbl = quoteForEngine(tableName, norm.dbType)
    return await this.executeReadOnlyQuery(norm, `SELECT * FROM ${qTbl} LIMIT ${safeLim}`)
  },

  async executeReadOnlyQuery(config, rawSql, params = [], defaultLimit = 200) {
    const check = sanitizeAndValidateSelectSql(rawSql, defaultLimit)
    if (!check.valid) {
      throw new Error(check.error || 'Only read-only SELECT queries are permitted.')
    }
    const norm = normalizeSqlEngineConfig(config)
    if (!params || params.length === 0 || norm.dbType === 'mongodb') {
      return await executeDynamicQuery(norm, check.sql)
    }

    // Use parameterized Knex binding for external PostgreSQL / MySQL / SQLite
    const clientName = norm.dbType === 'postgresql' ? 'pg' : norm.dbType === 'mysql' ? 'mysql2' : 'sqlite3'
    const connCfg =
      clientName === 'sqlite3'
        ? { filename: norm.filename || norm.host || ':memory:' }
        : norm.host && norm.host.includes('://')
        ? norm.host
        : {
            host: norm.host || 'localhost',
            port: Number(norm.port || (clientName === 'pg' ? 5432 : 3306)),
            user: norm.username,
            password: norm.password,
            database: norm.dbName,
            ssl: norm.ssl ? { rejectUnauthorized: false } : false
          }

    const db = knex({
      client: clientName,
      connection: connCfg,
      useNullAsDefault: clientName === 'sqlite3'
    })
    try {
      const res = await db.raw(check.sql, params)
      if (clientName === 'pg') return res.rows || []
      if (clientName === 'mysql2') return res[0] || []
      return res || []
    } finally {
      await db.destroy().catch(() => {})
    }
  },

  async getTableStatistics(config, tableName, columns = null) {
    const norm = normalizeSqlEngineConfig(config)
    const { tables } = await this.getSchema(norm, [tableName])
    const tbl = tables?.[0]
    if (!tbl) {
      throw new Error(`Table '${tableName}' not found for statistics.`)
    }

    const qTbl = quoteForEngine(tableName, norm.dbType)
    if (norm.dbType === 'mongodb') {
      const samples = tbl.sampleRows || []
      return {
        tableName,
        rowCount: Number(tbl.records || samples.length || 0),
        columnCount: (tbl.columns || []).length,
        duplicateCount: 0,
        columns: (tbl.columns || []).slice(0, 20).map((col) => {
          const missingCount = samples.filter((r) => r?.[col.name] === null || r?.[col.name] === undefined || r?.[col.name] === '').length
          return {
            name: col.name,
            rawType: col.type || 'STRING',
            semanticType: /int|dec|num|float/i.test(col.type) ? 'number' : 'string',
            pk: Boolean(col.pk),
            missingCount,
            missingPct: samples.length > 0 ? Number(((missingCount / samples.length) * 100).toFixed(2)) : 0,
            distinctCount: new Set(samples.map((r) => r?.[col.name])).size,
            stats: {},
            topValues: []
          }
        })
      }
    }

    const cntRows = await this.executeReadOnlyQuery(norm, `SELECT COUNT(*) AS cnt FROM ${qTbl}`, [], 1)
    const rowCount = Number(cntRows?.[0]?.cnt ?? cntRows?.[0]?.COUNT ?? 0)
    const targetCols = Array.isArray(columns) && columns.length > 0
      ? tbl.columns.filter((c) => columns.some((reqC) => (reqC.name || reqC) === c.name))
      : tbl.columns

    const colProfiles = []
    for (const col of targetCols.slice(0, 20)) {
      const qc = quoteForEngine(col.name, norm.dbType)
      const semanticType = /date|time/i.test(col.type) || /(date|_at)$/i.test(col.name)
        ? 'date'
        : /int|num|dec|real|float|double/i.test(col.type)
        ? 'number'
        : 'string'

      try {
        const statRows = await this.executeReadOnlyQuery(
          norm,
          `SELECT SUM(CASE WHEN ${qc} IS NULL THEN 1 ELSE 0 END) AS missing_cnt, COUNT(DISTINCT ${qc}) AS distinct_cnt FROM ${qTbl}`,
          [],
          1
        )
        const missingCount = Number(statRows?.[0]?.missing_cnt || 0)
        const distinctCount = Number(statRows?.[0]?.distinct_cnt || 0)
        colProfiles.push({
          name: col.name,
          rawType: col.type || 'VARCHAR',
          semanticType,
          pk: Boolean(col.pk),
          missingCount,
          missingPct: rowCount > 0 ? Number(((missingCount / rowCount) * 100).toFixed(2)) : 0,
          distinctCount,
          stats: {},
          topValues: []
        })
      } catch {
        colProfiles.push({
          name: col.name,
          rawType: col.type || 'VARCHAR',
          semanticType,
          pk: Boolean(col.pk),
          missingCount: 0,
          missingPct: 0,
          distinctCount: 0,
          stats: {},
          topValues: []
        })
      }
    }

    return {
      tableName,
      rowCount,
      columnCount: (tbl.columns || []).length,
      duplicateCount: 0,
      columns: colProfiles
    }
  },

  async refreshMetadata(config) {
    return this.getSchema(config)
  },

  async disconnect() {
    return { success: true }
  }
}
