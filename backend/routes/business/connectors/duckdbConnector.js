import fs from 'fs'
import path from 'path'
import { DuckDBInstance } from '@duckdb/node-api'
import { sanitizeAndValidateSelectSql } from '../../../lib/sqlSafety.js'

function validateDuckDbTarget(config) {
  const filePath = String(config?.filePath || config?.filename || '').trim()
  if (!filePath) {
    throw new Error('DuckDB filePath (a .duckdb/.ddb database, .parquet, or .csv path) is required.')
  }
  const resolved = path.resolve(filePath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`DuckDB source file not found: ${resolved}`)
  }
  const ext = path.extname(resolved).toLowerCase()
  if (!['.duckdb', '.ddb', '.parquet', '.csv'].includes(ext)) {
    throw new Error(`Unsupported DuckDB file extension '${ext}'. Use .duckdb, .ddb, .parquet, or .csv.`)
  }
  return { resolved, ext }
}

function escapeSqlLiteral(val) {
  return String(val).replace(/'/g, "''")
}

function quoteDuckIdent(name) {
  return `"${String(name || '').replace(/"/g, '""')}"`
}

async function withDuckDbConnection(config, fn) {
  const { resolved, ext } = validateDuckDbTarget(config)
  const isDbFile = ext === '.duckdb' || ext === '.ddb'
  const instance = await DuckDBInstance.create(
    isDbFile ? resolved : ':memory:',
    isDbFile ? { access_mode: 'READ_ONLY' } : {}
  )
  const conn = await instance.connect()

  try {
    if (!isDbFile) {
      const baseName =
        path
          .basename(resolved, ext)
          .replace(/[^a-zA-Z0-9_]/g, '_')
          .toLowerCase() || 'analytical_data'
      const readerFn = ext === '.parquet' ? 'read_parquet' : 'read_csv_auto'
      await conn.run(
        `CREATE OR REPLACE TEMP VIEW ${quoteDuckIdent(baseName)} AS SELECT * FROM ${readerFn}('${escapeSqlLiteral(resolved)}')`
      )
    }
    return await fn(conn, resolved, ext)
  } finally {
    try { conn.closeSync?.() } catch {}
    try { instance.closeSync?.() } catch {}
  }
}

async function queryDuckRows(conn, sql, params = []) {
  const reader = params && params.length > 0
    ? await conn.runAndReadAll(sql, params)
    : await conn.runAndReadAll(sql)
  return reader.getRowObjectsJson()
}

function classifyDuckType(dataType, colName) {
  const dt = String(dataType || '').toUpperCase()
  const nl = String(colName || '').toLowerCase()
  if (dt.includes('DATE') || dt.includes('TIME') || /(^date$|_date$|_at$|timestamp)/.test(nl)) return 'date'
  if (dt.includes('INT') || dt.includes('DOUBLE') || dt.includes('FLOAT') || dt.includes('DECIMAL') || dt.includes('HUGEINT') || dt.includes('BIGINT') || dt.includes('REAL')) {
    return 'number'
  }
  return 'string'
}

export const duckdbConnector = {
  type: 'duckdb',

  async connect(config) {
    return this.testConnection(config)
  },

  async testConnection(config) {
    const start = Date.now()
    return await withDuckDbConnection(config, async (conn, _resolved, ext) => {
      const verRows = await queryDuckRows(conn, 'SELECT version() AS version')
      const tables = await queryDuckRows(
        conn,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' LIMIT 50`
      )
      const latencyMs = Date.now() - start
      return {
        success: true,
        latencyMs,
        version: verRows?.[0]?.version,
        tablesCount: tables.length,
        message: `Connected to DuckDB ${ext} source (${tables.length} tables/views, ${latencyMs} ms)`
      }
    })
  },

  async discoverSchemas(config) {
    return await withDuckDbConnection(config, async (conn) => {
      const rows = await queryDuckRows(
        conn,
        `SELECT DISTINCT table_schema FROM information_schema.tables ORDER BY table_schema LIMIT 20`
      )
      return rows.map((r) => ({ name: r.table_schema, isDefault: r.table_schema === 'main' }))
    })
  },

  async discoverTables(config, schemaName = 'main', allowedTableNames = null) {
    return await withDuckDbConnection(config, async (conn) => {
      const rows = await queryDuckRows(
        conn,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name LIMIT 50`,
        [schemaName || 'main']
      )
      const allow = Array.isArray(allowedTableNames) && allowedTableNames.length > 0
        ? new Set(allowedTableNames.map(String))
        : null
      return rows.map((r) => r.table_name).filter((n) => !allow || allow.has(n))
    })
  },

  async getSchema(config, tableNames = null) {
    return await this.discoverSchema(config, tableNames)
  },

  async discoverSchema(config, tableNames = null) {
    return await withDuckDbConnection(config, async (conn, resolved) => {
      const tableRows = await queryDuckRows(
        conn,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' ORDER BY table_name LIMIT 25`
      )
      const allow = Array.isArray(tableNames) && tableNames.length > 0
        ? new Set(tableNames.map(String))
        : null

      const tables = []
      for (const tr of tableRows) {
        const tName = tr.table_name
        if (allow && !allow.has(tName)) continue
        const colRows = await queryDuckRows(
          conn,
          `SELECT column_name, data_type, is_nullable
           FROM information_schema.columns
           WHERE table_schema = 'main' AND table_name = ?
           ORDER BY ordinal_position`,
          [tName]
        )

        const columns = colRows.map((c, idx) => ({
          name: c.column_name,
          type: c.data_type || 'VARCHAR',
          pk: /_id$|^id$/i.test(c.column_name) && idx === 0,
          fk: false,
          nullable: c.is_nullable === 'YES'
        }))

        const cntRows = await queryDuckRows(conn, `SELECT COUNT(*) AS cnt FROM ${quoteDuckIdent(tName)}`)
        const sampleRows = await queryDuckRows(conn, `SELECT * FROM ${quoteDuckIdent(tName)} LIMIT 25`)

        tables.push({
          name: tName,
          schema: 'main',
          columns,
          records: Number(cntRows?.[0]?.cnt || sampleRows.length || 0),
          sampleRows
        })
      }

      return { tables, sourceLabel: `DuckDB (${path.basename(resolved)})` }
    })
  },

  async previewData(config, tableName, limit = 50) {
    return await withDuckDbConnection(config, async (conn) => {
      const existing = await queryDuckRows(
        conn,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ?`,
        [tableName]
      )
      if (existing.length === 0) {
        throw new Error(`DuckDB table/view '${tableName}' not found.`)
      }
      const safeLim = Math.max(1, Math.min(200, Number(limit) || 50))
      return await queryDuckRows(conn, `SELECT * FROM ${quoteDuckIdent(tableName)} LIMIT ${safeLim}`)
    })
  },

  async executeReadOnlyQuery(config, rawSql, params = [], defaultLimit = 200) {
    const check = sanitizeAndValidateSelectSql(rawSql, defaultLimit)
    if (!check.valid) {
      throw new Error(check.error || 'Only read-only SELECT queries are permitted on DuckDB.')
    }
    return await withDuckDbConnection(config, async (conn) => {
      return await queryDuckRows(conn, check.sql, params)
    })
  },

  async getTableStatistics(config, tableName, columns = null) {
    return await withDuckDbConnection(config, async (conn) => {
      const colRows = await queryDuckRows(
        conn,
        `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'main' AND table_name = ? ORDER BY ordinal_position`,
        [tableName]
      )
      if (colRows.length === 0) {
        throw new Error(`DuckDB table '${tableName}' not found for profiling.`)
      }
      const cntRows = await queryDuckRows(conn, `SELECT COUNT(*) AS cnt FROM ${quoteDuckIdent(tableName)}`)
      const rowCount = Number(cntRows?.[0]?.cnt || 0)

      const targetCols = Array.isArray(columns) && columns.length > 0
        ? colRows.filter((c) => columns.some((rc) => (rc.name || rc) === c.column_name))
        : colRows

      const colProfiles = []
      for (const c of targetCols.slice(0, 25)) {
        const qc = quoteDuckIdent(c.column_name)
        const semanticType = classifyDuckType(c.data_type, c.column_name)
        const statRows = await queryDuckRows(
          conn,
          `SELECT
             SUM(CASE WHEN ${qc} IS NULL OR TRIM(CAST(${qc} AS VARCHAR)) = '' THEN 1 ELSE 0 END) AS missing_cnt,
             COUNT(DISTINCT ${qc}) AS distinct_cnt
           FROM ${quoteDuckIdent(tableName)}`
        )
        const missingCount = Number(statRows?.[0]?.missing_cnt || 0)
        const distinctCount = Number(statRows?.[0]?.distinct_cnt || 0)

        let stats = {}
        let topValues = []
        if (semanticType === 'number' && rowCount > 0) {
          try {
            const numRow = await queryDuckRows(
              conn,
              `SELECT MIN(TRY_CAST(${qc} AS DOUBLE)) AS min_v, MAX(TRY_CAST(${qc} AS DOUBLE)) AS max_v, AVG(TRY_CAST(${qc} AS DOUBLE)) AS avg_v FROM ${quoteDuckIdent(tableName)}`
            )
            stats = {
              min: numRow?.[0]?.min_v !== null ? Number(Number(numRow[0].min_v).toFixed(2)) : null,
              max: numRow?.[0]?.max_v !== null ? Number(Number(numRow[0].max_v).toFixed(2)) : null,
              avg: numRow?.[0]?.avg_v !== null ? Number(Number(numRow[0].avg_v).toFixed(2)) : null
            }
          } catch {}
        } else if (semanticType === 'date' && rowCount > 0) {
          try {
            const dtRow = await queryDuckRows(
              conn,
              `SELECT MIN(SUBSTR(CAST(${qc} AS VARCHAR),1,10)) AS min_d, MAX(SUBSTR(CAST(${qc} AS VARCHAR),1,10)) AS max_d FROM ${quoteDuckIdent(tableName)} WHERE ${qc} IS NOT NULL`
            )
            stats = { minDate: dtRow?.[0]?.min_d || null, maxDate: dtRow?.[0]?.max_d || null }
          } catch {}
        } else if (rowCount > 0 && distinctCount <= 100) {
          try {
            const tv = await queryDuckRows(
              conn,
              `SELECT CAST(${qc} AS VARCHAR) AS val, COUNT(*) AS cnt FROM ${quoteDuckIdent(tableName)} WHERE ${qc} IS NOT NULL GROUP BY 1 ORDER BY cnt DESC LIMIT 6`
            )
            topValues = tv.map((r) => ({ value: r.val, count: Number(r.cnt) }))
          } catch {}
        }

        colProfiles.push({
          name: c.column_name,
          rawType: c.data_type || 'VARCHAR',
          semanticType,
          pk: /_id$|^id$/i.test(c.column_name),
          missingCount,
          missingPct: rowCount > 0 ? Number(((missingCount / rowCount) * 100).toFixed(2)) : 0,
          distinctCount,
          stats,
          topValues
        })
      }

      let duplicateCount = 0
      const pkCol = colRows.find((c) => /_id$|^id$/i.test(c.column_name))
      if (pkCol && rowCount > 0) {
        try {
          const dupRow = await queryDuckRows(
            conn,
            `SELECT COUNT(*) - COUNT(DISTINCT ${quoteDuckIdent(pkCol.column_name)}) AS dups FROM ${quoteDuckIdent(tableName)}`
          )
          duplicateCount = Math.max(0, Number(dupRow?.[0]?.dups || 0))
        } catch {}
      }

      return {
        tableName,
        rowCount,
        columnCount: colRows.length,
        duplicateCount,
        columns: colProfiles
      }
    })
  },

  async refreshMetadata(config) {
    return this.discoverSchema(config)
  },

  async disconnect() {
    return { success: true }
  }
}
