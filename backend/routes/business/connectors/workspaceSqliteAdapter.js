import { dbAll, getWorkspaceDbPath } from '../../../config/database.js'
import { sanitizeAndValidateSelectSql } from '../../../lib/sqlSafety.js'

function quoteIdent(name) {
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function classifySqliteColumn(colType, samples, colName) {
  const tu = String(colType || '').toUpperCase()
  const nonEmpty = samples.map((r) => r?.[colName]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
  const dateLike =
    nonEmpty.length > 0 &&
    nonEmpty.slice(0, 12).filter((v) => /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim())).length >=
      Math.ceil(Math.min(nonEmpty.length, 12) * 0.7)

  if (tu.includes('DATE') || tu.includes('TIME') || dateLike || /(^date$|_date$|_at$|timestamp)/.test(colName.toLowerCase())) {
    return 'date'
  }
  if (tu.includes('INT') || tu.includes('REAL') || tu.includes('FLOAT') || tu.includes('DOUBLE') || tu.includes('NUM')) {
    return 'number'
  }
  const numLike =
    nonEmpty.length > 0 &&
    nonEmpty.slice(0, 12).filter((v) => typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v).trim())).length >=
      Math.ceil(Math.min(nonEmpty.length, 12) * 0.8)
  return numLike ? 'number' : 'string'
}

export const workspaceSqliteAdapter = {
  type: 'workspace_sqlite',

  async connect(config) {
    return this.testConnection(config)
  },

  async testConnection(config) {
    const start = Date.now()
    const wsId = config?.workspaceId || 'default'
    const rows = await dbAll(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
      [],
      wsId
    )
    return {
      success: true,
      latencyMs: Date.now() - start,
      tablesCount: rows.length,
      message: `Connected to workspace SQLite (${rows.length} table(s), db: ${getWorkspaceDbPath(wsId)})`
    }
  },

  async discoverSchemas(config) {
    return [{ name: 'main', isDefault: true }]
  },

  async discoverTables(config, _schemaName = 'main', allowedTableNames = null) {
    const wsId = config?.workspaceId || 'default'
    const rows = await dbAll(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      [],
      wsId
    )
    const allow = Array.isArray(allowedTableNames) && allowedTableNames.length > 0
      ? new Set(allowedTableNames.map((t) => String(t)))
      : null
    return rows.map((r) => r.name).filter((n) => !allow || allow.has(n))
  },

  async getSchema(config, tableNames = null) {
    const wsId = config?.workspaceId || 'default'
    const names = await this.discoverTables(config, 'main', tableNames)
    const tables = []

    for (const tName of names) {
      const cols = await dbAll(`PRAGMA table_info(${quoteIdent(tName)})`, [], wsId)
      const fks = await dbAll(`PRAGMA foreign_key_list(${quoteIdent(tName)})`, [], wsId)
      const cntRows = await dbAll(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(tName)}`, [], wsId)
      const samples = await dbAll(`SELECT * FROM ${quoteIdent(tName)} LIMIT 25`, [], wsId)

      const fkMap = new Map()
      for (const fk of fks) {
        fkMap.set(fk.from, { table: fk.table, to: fk.to })
      }

      tables.push({
        name: tName,
        schema: 'main',
        records: Number(cntRows?.[0]?.cnt || 0),
        columns: cols.map((c) => ({
          name: c.name,
          type: c.type || 'TEXT',
          pk: c.pk > 0,
          fk: fkMap.has(c.name),
          fkTarget: fkMap.get(c.name) || null,
          nullable: c.notnull === 0
        })),
        foreignKeys: fks.map((fk) => ({
          from_table: tName,
          from_column: fk.from,
          to_table: fk.table,
          to_column: fk.to
        })),
        sampleRows: samples
      })
    }

    return { tables, sourceLabel: `Workspace SQLite (${wsId})` }
  },

  async previewData(config, tableName, limit = 50) {
    const wsId = config?.workspaceId || 'default'
    const valid = await this.discoverTables(config)
    if (!valid.includes(tableName)) {
      throw new Error(`Table '${tableName}' not found in workspace database.`)
    }
    const safeLim = Math.max(1, Math.min(200, Number(limit) || 50))
    return await dbAll(`SELECT * FROM ${quoteIdent(tableName)} LIMIT ?`, [safeLim], wsId)
  },

  async executeReadOnlyQuery(config, rawSql, params = [], defaultLimit = 200) {
    const check = sanitizeAndValidateSelectSql(rawSql, defaultLimit)
    if (!check.valid) {
      throw new Error(check.error || 'Only read-only SELECT queries are permitted.')
    }
    return await dbAll(check.sql, params, config?.workspaceId || 'default')
  },

  async getTableStatistics(config, tableName, columns = null) {
    const wsId = config?.workspaceId || 'default'
    const valid = await this.discoverTables(config)
    if (!valid.includes(tableName)) {
      throw new Error(`Table '${tableName}' not found for profiling.`)
    }

    const pragmaCols = await dbAll(`PRAGMA table_info(${quoteIdent(tableName)})`, [], wsId)
    const targetCols = Array.isArray(columns) && columns.length > 0
      ? columns.filter((c) => pragmaCols.some((p) => p.name === c.name))
      : pragmaCols.map((p) => ({ name: p.name, type: p.type, pk: p.pk > 0 }))

    const samples = await dbAll(`SELECT * FROM ${quoteIdent(tableName)} LIMIT 40`, [], wsId)
    const cntRows = await dbAll(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(tableName)}`, [], wsId)
    const rowCount = Number(cntRows?.[0]?.cnt || 0)

    const colProfiles = []
    for (const col of targetCols.slice(0, 25)) {
      const qc = quoteIdent(col.name)
      const statRow = await dbAll(
        `SELECT
           SUM(CASE WHEN ${qc} IS NULL OR TRIM(CAST(${qc} AS TEXT)) = '' THEN 1 ELSE 0 END) AS missing_cnt,
           COUNT(DISTINCT ${qc}) AS distinct_cnt
         FROM ${quoteIdent(tableName)}`,
        [],
        wsId
      )
      const missingCount = Number(statRow?.[0]?.missing_cnt || 0)
      const distinctCount = Number(statRow?.[0]?.distinct_cnt || 0)
      const semanticType = classifySqliteColumn(col.type, samples, col.name)

      let stats = {}
      let topValues = []
      if (semanticType === 'number' && rowCount > 0) {
        const numRow = await dbAll(
          `SELECT MIN(CAST(${qc} AS REAL)) AS min_v, MAX(CAST(${qc} AS REAL)) AS max_v, AVG(CAST(${qc} AS REAL)) AS avg_v
           FROM ${quoteIdent(tableName)} WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS TEXT)) != ''`,
          [],
          wsId
        )
        stats = {
          min: numRow?.[0]?.min_v !== null ? Number(Number(numRow[0].min_v).toFixed(2)) : null,
          max: numRow?.[0]?.max_v !== null ? Number(Number(numRow[0].max_v).toFixed(2)) : null,
          avg: numRow?.[0]?.avg_v !== null ? Number(Number(numRow[0].avg_v).toFixed(2)) : null
        }
      } else if (semanticType === 'date' && rowCount > 0) {
        const dtRow = await dbAll(
          `SELECT MIN(substr(CAST(${qc} AS TEXT),1,10)) AS min_d, MAX(substr(CAST(${qc} AS TEXT),1,10)) AS max_d
           FROM ${quoteIdent(tableName)} WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS TEXT)) != ''`,
          [],
          wsId
        )
        stats = {
          minDate: dtRow?.[0]?.min_d || null,
          maxDate: dtRow?.[0]?.max_d || null
        }
      } else if (rowCount > 0 && distinctCount <= 100) {
        const tv = await dbAll(
          `SELECT CAST(${qc} AS TEXT) AS val, COUNT(*) AS cnt
           FROM ${quoteIdent(tableName)}
           WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS TEXT)) != ''
           GROUP BY ${qc} ORDER BY cnt DESC LIMIT 6`,
          [],
          wsId
        )
        topValues = tv.map((r) => ({ value: r.val, count: Number(r.cnt) }))
      }

      colProfiles.push({
        name: col.name,
        rawType: col.type || 'TEXT',
        semanticType,
        pk: Boolean(col.pk),
        missingCount,
        missingPct: rowCount > 0 ? Number(((missingCount / rowCount) * 100).toFixed(2)) : 0,
        distinctCount,
        stats,
        topValues
      })
    }

    // Duplicate check (on PK if present, otherwise on first 4 non-empty columns group)
    let duplicateCount = 0
    const pkCol = pragmaCols.find((c) => c.pk > 0)
    if (pkCol && rowCount > 0) {
      const dupRow = await dbAll(
        `SELECT COUNT(*) - COUNT(DISTINCT ${quoteIdent(pkCol.name)}) AS dups FROM ${quoteIdent(tableName)}`,
        [],
        wsId
      )
      duplicateCount = Math.max(0, Number(dupRow?.[0]?.dups || 0))
    } else if (pragmaCols.length > 0 && rowCount > 0 && rowCount <= 100000) {
      const checkCols = pragmaCols.slice(0, 5).map((c) => quoteIdent(c.name)).join(', ')
      const dupRow = await dbAll(
        `SELECT COALESCE(SUM(cnt - 1), 0) AS dups FROM (SELECT COUNT(*) AS cnt FROM ${quoteIdent(tableName)} GROUP BY ${checkCols} HAVING COUNT(*) > 1)`,
        [],
        wsId
      )
      duplicateCount = Math.max(0, Number(dupRow?.[0]?.dups || 0))
    }

    return {
      tableName,
      rowCount,
      columnCount: pragmaCols.length,
      duplicateCount,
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
