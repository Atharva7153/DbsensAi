import snowflake from 'snowflake-sdk'
import { sanitizeAndValidateSelectSql } from '../../../lib/sqlSafety.js'

function createSnowflakeConnection(config) {
  const { account, username, password, warehouse, database, schema, role, authenticator } = config || {}
  if (!account || !username || (!password && !authenticator)) {
    throw new Error('Snowflake requires account, username, and password (or authenticator).')
  }

  return snowflake.createConnection({
    account: String(account).trim(),
    username: String(username).trim(),
    password: password ? String(password) : undefined,
    warehouse: warehouse ? String(warehouse).trim() : undefined,
    database: database ? String(database).trim() : undefined,
    schema: schema ? String(schema).trim() : 'PUBLIC',
    role: role ? String(role).trim() : undefined,
    authenticator: authenticator ? String(authenticator).trim() : undefined,
    clientSessionKeepAlive: false
  })
}

function connectAsync(conn) {
  return new Promise((resolve, reject) => {
    conn.connect((err, c) => (err ? reject(err) : resolve(c)))
  })
}

function destroyAsync(conn) {
  return new Promise((resolve) => {
    try {
      conn.destroy(() => resolve())
    } catch {
      resolve()
    }
  })
}

function executeAsync(conn, sqlText, binds = []) {
  return new Promise((resolve, reject) => {
    conn.execute({
      sqlText,
      binds,
      complete: (err, _stmt, rows) => (err ? reject(err) : resolve(rows || []))
    })
  })
}

function quoteIdent(ident) {
  return `"${String(ident || '').replace(/"/g, '""')}"`
}

export const snowflakeConnector = {
  type: 'snowflake',

  async connect(config) {
    return this.testConnection(config)
  },

  async testConnection(config) {
    const start = Date.now()
    const conn = createSnowflakeConnection(config)
    try {
      await connectAsync(conn)
      const rows = await executeAsync(conn, 'SELECT CURRENT_VERSION() AS version, CURRENT_DATABASE() AS db, CURRENT_SCHEMA() AS schema_name')
      const latencyMs = Date.now() - start
      return {
        success: true,
        latencyMs,
        details: rows[0] || {},
        message: `Connected to Snowflake account '${config.account}' (${latencyMs} ms)`
      }
    } finally {
      await destroyAsync(conn)
    }
  },

  async discoverSchema(config) {
    const conn = createSnowflakeConnection(config)
    try {
      await connectAsync(conn)
      const dbName = String(config.database || '').trim()
      const schemaName = String(config.schema || 'PUBLIC').trim()

      const colRows = await executeAsync(
        conn,
        `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = COALESCE(NULLIF(?, ''), CURRENT_SCHEMA())
         ORDER BY TABLE_NAME, ORDINAL_POSITION
         LIMIT 2000`,
        [schemaName]
      )

      const tableMap = new Map()
      for (const r of colRows) {
        const tName = r.TABLE_NAME
        if (!tableMap.has(tName)) {
          tableMap.set(tName, {
            name: tName,
            schema: r.TABLE_SCHEMA,
            database: dbName,
            columns: [],
            sampleRows: [],
            records: 0
          })
        }
        tableMap.get(tName).columns.push({
          name: r.COLUMN_NAME,
          type: r.DATA_TYPE || 'VARCHAR',
          pk: /_id$|^id$/i.test(r.COLUMN_NAME) && tableMap.get(tName).columns.length === 0,
          fk: false,
          nullable: r.IS_NULLABLE === 'YES'
        })
      }

      const tables = Array.from(tableMap.values()).slice(0, 25)
      for (const t of tables) {
        try {
          const sampleSql = `SELECT * FROM ${quoteIdent(t.schema)}.${quoteIdent(t.name)} LIMIT 15`
          const samples = await executeAsync(conn, sampleSql)
          t.sampleRows = samples
          const cntRows = await executeAsync(conn, `SELECT COUNT(*) AS cnt FROM ${quoteIdent(t.schema)}.${quoteIdent(t.name)}`)
          t.records = Number(cntRows?.[0]?.CNT ?? cntRows?.[0]?.cnt ?? samples.length)
        } catch {
          t.sampleRows = []
        }
      }

      return { tables, sourceLabel: `${dbName || 'Snowflake'}.${schemaName}` }
    } finally {
      await destroyAsync(conn)
    }
  },

  async discoverSchemas(config) {
    const conn = createSnowflakeConnection(config)
    try {
      await connectAsync(conn)
      const rows = await executeAsync(
        conn,
        `SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME != 'INFORMATION_SCHEMA' ORDER BY SCHEMA_NAME LIMIT 30`
      )
      return rows.map((r) => ({ name: r.SCHEMA_NAME }))
    } finally {
      await destroyAsync(conn)
    }
  },

  async discoverTables(config, schemaName = null, allowedTableNames = null) {
    const conn = createSnowflakeConnection(config)
    try {
      await connectAsync(conn)
      const targetSchema = String(schemaName || config.schema || 'PUBLIC').trim()
      const rows = await executeAsync(
        conn,
        `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = COALESCE(NULLIF(?, ''), CURRENT_SCHEMA()) ORDER BY TABLE_NAME LIMIT 50`,
        [targetSchema]
      )
      const allow = Array.isArray(allowedTableNames) && allowedTableNames.length > 0
        ? new Set(allowedTableNames.map(String))
        : null
      return rows.map((r) => r.TABLE_NAME).filter((n) => !allow || allow.has(n))
    } finally {
      await destroyAsync(conn)
    }
  },

  async getSchema(config, tableNames = null) {
    const discovered = await this.discoverSchema(config)
    const allow = Array.isArray(tableNames) && tableNames.length > 0
      ? new Set(tableNames.map(String))
      : null
    return {
      ...discovered,
      tables: (discovered.tables || []).filter((t) => !allow || allow.has(t.name))
    }
  },

  async previewData(config, tableName, limit = 50) {
    const schemaName = String(config.schema || 'PUBLIC').trim()
    const valid = await this.discoverTables(config, schemaName)
    if (!valid.includes(tableName)) {
      throw new Error(`Snowflake table '${tableName}' not found in schema '${schemaName}'.`)
    }
    const safeLim = Math.max(1, Math.min(200, Number(limit) || 50))
    return await this.executeReadOnlyQuery(
      config,
      `SELECT * FROM ${quoteIdent(schemaName)}.${quoteIdent(tableName)} LIMIT ${safeLim}`
    )
  },

  async getTableStatistics(config, tableName, columns = null) {
    const schemaName = String(config.schema || 'PUBLIC').trim()
    const { tables } = await this.getSchema(config, [tableName])
    const tbl = tables?.[0]
    if (!tbl) throw new Error(`Snowflake table '${tableName}' not found for profiling.`)

    const fqTable = `${quoteIdent(tbl.schema || schemaName)}.${quoteIdent(tbl.name)}`
    const cntRows = await this.executeReadOnlyQuery(config, `SELECT COUNT(*) AS CNT FROM ${fqTable}`, [], 1)
    const rowCount = Number(cntRows?.[0]?.CNT ?? cntRows?.[0]?.cnt ?? 0)
    const targetCols = Array.isArray(columns) && columns.length > 0
      ? tbl.columns.filter((c) => columns.some((rc) => (rc.name || rc) === c.name))
      : tbl.columns

    const colProfiles = []
    for (const c of targetCols.slice(0, 15)) {
      const qc = quoteIdent(c.name)
      try {
        const sRows = await this.executeReadOnlyQuery(
          config,
          `SELECT SUM(CASE WHEN ${qc} IS NULL THEN 1 ELSE 0 END) AS MISSING_CNT, COUNT(DISTINCT ${qc}) AS DISTINCT_CNT FROM ${fqTable}`,
          [],
          1
        )
        const missingCount = Number(sRows?.[0]?.MISSING_CNT ?? sRows?.[0]?.missing_cnt ?? 0)
        const distinctCount = Number(sRows?.[0]?.DISTINCT_CNT ?? sRows?.[0]?.distinct_cnt ?? 0)
        colProfiles.push({
          name: c.name,
          rawType: c.type || 'VARCHAR',
          semanticType: /NUMBER|INT|FLOAT|DOUBLE|DECIMAL/i.test(c.type) ? 'number' : /DATE|TIME/i.test(c.type) ? 'date' : 'string',
          pk: Boolean(c.pk),
          missingCount,
          missingPct: rowCount > 0 ? Number(((missingCount / rowCount) * 100).toFixed(2)) : 0,
          distinctCount,
          stats: {},
          topValues: []
        })
      } catch {
        colProfiles.push({
          name: c.name,
          rawType: c.type || 'VARCHAR',
          semanticType: 'string',
          pk: Boolean(c.pk),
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
      columnCount: tbl.columns.length,
      duplicateCount: 0,
      columns: colProfiles
    }
  },

  async refreshMetadata(config) {
    return this.discoverSchema(config)
  },

  async disconnect() {
    return { success: true }
  },

  async executeReadOnlyQuery(config, rawSql, binds = [], defaultLimit = 200) {
    const check = sanitizeAndValidateSelectSql(rawSql, defaultLimit)
    if (!check.valid) {
      throw new Error(check.error || 'Only read-only SELECT queries are permitted on Snowflake.')
    }
    const conn = createSnowflakeConnection(config)
    try {
      await connectAsync(conn)
      await executeAsync(conn, 'ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 30')
      return await executeAsync(conn, check.sql, binds)
    } finally {
      await destroyAsync(conn)
    }
  }
}
