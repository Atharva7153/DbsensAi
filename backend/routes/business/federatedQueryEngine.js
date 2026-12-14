import { DuckDBInstance } from '@duckdb/node-api'
import { sanitizeAndValidateSelectSql } from '../../lib/sqlSafety.js'
import { getBusinessSource, listBusinessSources } from './businessDb.js'
import { resolveExecutionTarget, executeReadOnlyForTarget } from './connectors/connectorRegistry.js'
import { discoverRelationshipsFromTables, validateMultiSourceSelection } from './analysisEngine.js'
import { buildWorkspaceSemanticModel } from './semanticModelEngine.js'

function quoteIdent(name, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `\`${String(name || '').replace(/`/g, '``')}\``
  if (String(dialect).includes('BigQuery')) {
    return String(name || '').split('.').map((p) => `\`${p.replace(/`/g, '')}\``).join('.')
  }
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function sanitizeTableAlias(name) {
  const s = String(name || 'tbl').replace(/[^a-zA-Z0-9_]/g, '_')
  return /^\d/.test(s) ? `t_${s}` : s
}

function inferDuckTypeFromValue(val) {
  if (typeof val === 'number') return Number.isInteger(val) ? 'BIGINT' : 'DOUBLE'
  if (typeof val === 'boolean') return 'BOOLEAN'
  return 'VARCHAR'
}

/**
 * Load all tables from an array of sources into an ephemeral in-memory DuckDB federation session
 * so cross-source joins (e.g., PostgreSQL Orders + Excel Expenses) run seamlessly in SQL.
 */
async function createFederatedDuckTarget({ workspaceId, userId, sourceIds }) {
  const sourceTargets = []
  const allTables = []
  const relationships = []

  for (const sid of sourceIds) {
    const tgt = await resolveExecutionTarget({ workspaceId, userId, sourceId: sid })
    const schema = await tgt.adapter.getSchema(tgt.config, tgt.source?.selected_tables || null)
    const tbls = schema?.tables || []
    sourceTargets.push({ sourceId: sid, target: tgt, tables: tbls })
    if (Array.isArray(tgt.source?.relationships)) {
      relationships.push(...tgt.source.relationships)
    }
  }

  const instance = await DuckDBInstance.create(':memory:')
  const conn = await instance.connect()
  const usedNames = new Set()

  try {
    for (const st of sourceTargets) {
      for (const tbl of st.tables.slice(0, 12)) {
        const baseName = sanitizeTableAlias(tbl.name)
        const uniqueName = usedNames.has(baseName)
          ? sanitizeTableAlias(`${baseName}_${String(st.sourceId).slice(-4)}`)
          : baseName
        usedNames.add(uniqueName)

        const qSrc = quoteIdent(tbl.name, st.target.dialect || 'SQLite')
        const rows = await executeReadOnlyForTarget(st.target, `SELECT * FROM ${qSrc} LIMIT 25000`, [], 25000)

        const cols = tbl.columns?.length
          ? tbl.columns
          : Object.keys(rows[0] || { id: 1 }).map((name) => ({ name, type: inferDuckTypeFromValue(rows[0]?.[name]) }))

        const colDefs = cols
          .map((c) => {
            const tu = String(c.type || '').toUpperCase()
            const dt = tu.includes('INT')
              ? 'BIGINT'
              : tu.includes('REAL') || tu.includes('FLOAT') || tu.includes('DOUBLE') || tu.includes('NUM') || tu.includes('DEC')
              ? 'DOUBLE'
              : 'VARCHAR'
            return `${quoteIdent(c.name, 'DuckDB SQL')} ${dt}`
          })
          .join(', ')

        await conn.run(`CREATE TABLE ${quoteIdent(uniqueName, 'DuckDB SQL')} (${colDefs})`)

        if (rows.length > 0) {
          const batchSize = 250
          const colNamesSql = cols.map((c) => quoteIdent(c.name, 'DuckDB SQL')).join(', ')
          for (let i = 0; i < rows.length; i += batchSize) {
            const chunk = rows.slice(i, i + batchSize)
            const valuesSql = chunk
              .map((r) => {
                const literals = cols.map((c) => {
                  const v = r?.[c.name]
                  if (v === null || v === undefined || v === '') return 'NULL'
                  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
                  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
                  return `'${String(v).replace(/'/g, "''")}'`
                })
                return `(${literals.join(', ')})`
              })
              .join(', ')
            await conn.run(`INSERT INTO ${quoteIdent(uniqueName, 'DuckDB SQL')} (${colNamesSql}) VALUES ${valuesSql}`)
          }
        }

        allTables.push({
          ...tbl,
          name: uniqueName,
          originalName: tbl.name,
          sourceId: st.sourceId,
          records: rows.length,
          sampleRows: rows.slice(0, 15)
        })
      }
    }

    const discoveredRels = discoverRelationshipsFromTables(allTables, relationships)

    const federatedTarget = {
      kind: 'duckdb_federated',
      sourceType: 'federated',
      dialect: 'DuckDB SQL',
      source: { sourceId: sourceIds.join('+'), sourceName: `Federated (${sourceTargets.length} sources)`, relationships: discoveredRels },
      config: { workspaceId },
      adapter: {
        async getSchema() {
          return { tables: allTables, sourceLabel: `Federated (${sourceIds.length} sources)` }
        },
        async executeReadOnlyQuery(_cfg, sql, params = [], defaultLimit = 200) {
          const check = sanitizeAndValidateSelectSql(sql, defaultLimit)
          if (!check.valid) throw new Error(check.error || 'Only read-only SELECT queries are permitted.')
          const reader = params?.length ? await conn.runAndReadAll(check.sql, params) : await conn.runAndReadAll(check.sql)
          return reader.getRowObjectsJson()
        }
      },
      async close() {
        try { conn.closeSync?.() } catch {}
        try { instance.closeSync?.() } catch {}
      }
    }

    return { target: federatedTarget, tables: allTables, relationships: discoveredRels }
  } catch (err) {
    try { conn.closeSync?.() } catch {}
    try { instance.closeSync?.() } catch {}
    throw err
  }
}

/**
 * Resolve a unified analytical context (single source OR multi-source federation),
 * returning live tables, discovered relationships, semantic model, and a cleanup hook.
 */
export async function resolveBusinessExecutionContext({
  workspaceId,
  userId = 'anonymous',
  sourceId = null,
  sourceIds = [],
  connectionId = null,
  dbConfig = null
}) {
  const uniqueIds = Array.isArray(sourceIds) ? [...new Set(sourceIds.filter(Boolean))] : []

  if (uniqueIds.length > 1) {
    const loaded = []
    for (const sid of uniqueIds) {
      const s = await getBusinessSource(workspaceId, sid, userId, false)
      if (s && s.connection_status !== 'superseded') loaded.push(s)
    }
    if (loaded.length > 1) {
      const compat = validateMultiSourceSelection(loaded)
      if (!compat.compatible) {
        throw new Error(compat.warning)
      }
      const fed = await createFederatedDuckTarget({
        workspaceId,
        userId,
        sourceIds: loaded.map((s) => s.sourceId)
      })
      const semanticModel = await buildWorkspaceSemanticModel({
        workspaceId,
        sourceId: loaded.map((s) => s.sourceId).sort().join('+'),
        tables: fed.tables,
        relationships: fed.relationships
      })
      return {
        workspaceId,
        userId,
        sourceId: loaded.map((s) => s.sourceId).join('+'),
        isFederated: true,
        target: fed.target,
        tables: fed.tables,
        relationships: fed.relationships,
        semanticModel,
        close: fed.target.close
      }
    }
  }

  let effectiveSourceId = sourceId || uniqueIds[0] || null
  if (!effectiveSourceId && !connectionId && !dbConfig) {
    const catalog = await listBusinessSources(workspaceId, userId)
    const active = catalog.find((s) => s.connection_status === 'connected') || catalog[0]
    if (active) effectiveSourceId = active.sourceId
  }

  const target = await resolveExecutionTarget({
    workspaceId,
    userId,
    sourceId: effectiveSourceId,
    connectionId,
    dbConfig
  })

  if (target.source?.connection_status === 'superseded') {
    throw new Error('This file source was superseded by a newer upload in the active workspace.')
  }

  const schema = target.adapter?.getSchema
    ? await target.adapter.getSchema(target.config, target.source?.selected_tables || null)
    : { tables: [] }
  const tables = schema?.tables || []
  const relationships = Array.isArray(target.source?.relationships) && target.source.relationships.length > 0
    ? target.source.relationships
    : discoverRelationshipsFromTables(tables, [])

  const semanticModel = await buildWorkspaceSemanticModel({
    workspaceId,
    sourceId: target.source?.sourceId || effectiveSourceId || 'workspace_default',
    tables,
    relationships
  })

  return {
    workspaceId,
    userId,
    sourceId: target.source?.sourceId || effectiveSourceId || null,
    isFederated: false,
    target,
    tables,
    relationships,
    semanticModel,
    close: async () => {}
  }
}

/**
 * Build a safe joined SELECT query from a primary fact table + its discovered/many-to-one dimension tables.
 */
export function buildJoinedFactSelect({
  baseTable,
  tables = [],
  relationships = [],
  dialect = 'SQLite'
}) {
  const tblMap = new Map(tables.map((t) => [t.name, t]))
  const baseObj = tblMap.get(baseTable)
  if (!baseObj) return null

  const baseAlias = 'f'
  const selectParts = (baseObj.columns || []).map(
    (c) => `${baseAlias}.${quoteIdent(c.name, dialect)} AS ${quoteIdent(c.name, dialect)}`
  )
  const seenCols = new Set((baseObj.columns || []).map((c) => c.name.toLowerCase()))
  const joins = []
  const joinedTables = new Set([baseTable])

  let dimIdx = 0
  for (const rel of relationships) {
    if (rel.from_table !== baseTable || !tblMap.has(rel.to_table) || joinedTables.has(rel.to_table)) continue
    const dimTbl = tblMap.get(rel.to_table)
    const dimAlias = `d${++dimIdx}`
    joinedTables.add(rel.to_table)

    joins.push(
      `LEFT JOIN ${quoteIdent(dimTbl.name, dialect)} AS ${dimAlias} ON ${baseAlias}.${quoteIdent(rel.from_column, dialect)} = ${dimAlias}.${quoteIdent(rel.to_column, dialect)}`
    )

    for (const c of dimTbl.columns || []) {
      const lower = c.name.toLowerCase()
      const aliasName = seenCols.has(lower) ? `${dimTbl.name}_${c.name}` : c.name
      if (!seenCols.has(aliasName.toLowerCase())) {
        seenCols.add(aliasName.toLowerCase())
        selectParts.push(`${dimAlias}.${quoteIdent(c.name, dialect)} AS ${quoteIdent(aliasName, dialect)}`)
      }
    }
  }

  return {
    sql: `SELECT ${selectParts.join(', ')} FROM ${quoteIdent(baseTable, dialect)} AS ${baseAlias} ${joins.join(' ')}`,
    joinedCount: joins.length,
    joinedTables: Array.from(joinedTables)
  }
}

export async function loadRowsWithJoins({
  target,
  tableName,
  tables = [],
  relationships = [],
  limit = 10000
}) {
  const dialect = target.dialect || 'SQLite'
  const safeLimit = Math.max(50, Math.min(25000, Number(limit) || 10000))
  const joined = buildJoinedFactSelect({ baseTable: tableName, tables, relationships, dialect })

  if (joined && joined.joinedCount > 0) {
    try {
      const rows = await executeReadOnlyForTarget(target, `${joined.sql} LIMIT ${safeLimit}`, [], safeLimit)
      return { rows, joinedTables: joined.joinedTables }
    } catch {
      // Fallback safely to base table if cross-table column types mismatch on join
    }
  }

  const rows = await executeReadOnlyForTarget(
    target,
    `SELECT * FROM ${quoteIdent(tableName, dialect)} LIMIT ${safeLimit}`,
    [],
    safeLimit
  )
  return { rows, joinedTables: [tableName] }
}
