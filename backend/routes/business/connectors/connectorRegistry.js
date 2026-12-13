import { snowflakeConnector } from './snowflakeConnector.js'
import { bigqueryConnector } from './bigqueryConnector.js'
import { duckdbConnector } from './duckdbConnector.js'
import { workspaceSqliteAdapter } from './workspaceSqliteAdapter.js'
import { externalSqlAdapter, normalizeSqlEngineConfig } from './externalSqlAdapter.js'
import { sanitizeAndValidateSelectSql } from '../../../lib/sqlSafety.js'
import { resolveWorkspaceConnection } from '../../../lib/security.js'
import { getBusinessConnection, getBusinessSource } from '../businessDb.js'

const BUSINESS_CONNECTORS = {
  snowflake: snowflakeConnector,
  bigquery: bigqueryConnector,
  duckdb: duckdbConnector,
  parquet: duckdbConnector,
  postgresql: externalSqlAdapter,
  mysql: externalSqlAdapter,
  mongodb: externalSqlAdapter,
  external_sqlite: externalSqlAdapter,
  workspace_sqlite: workspaceSqliteAdapter
}

export function normalizeSourceType(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'snowflake') return 'snowflake'
  if (s === 'bigquery' || s === 'google bigquery' || s === 'bq') return 'bigquery'
  if (s === 'duckdb' || s === 'duck') return 'duckdb'
  if (s === 'parquet') return 'parquet'
  if (s === 'excel' || s === 'xlsx' || s === 'xls') return 'excel'
  if (s === 'tsv') return 'tsv'
  if (s === 'jsonl' || s === 'ndjson') return 'jsonl'
  if (s === 'xml') return 'xml'
  if (s === 'txt' || s === 'text') return 'txt'
  if (s === 'md' || s === 'markdown') return 'markdown'
  if (s === 'csv' || s === 'json' || s === 'sql' || s === 'sqlite') return s
  if (s === 'pg' || s.includes('postgres')) return 'postgresql'
  if (s.includes('mysql') || s.includes('mariadb')) return 'mysql'
  if (s.includes('mongo')) return 'mongodb'
  if (s === 'external_sqlite') return 'external_sqlite'
  return s || 'sqlite'
}

export function getSourceCategory(sourceType) {
  const norm = normalizeSourceType(sourceType)
  if (['excel', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'txt', 'markdown', 'sql', 'sqlite', 'parquet'].includes(norm)) return 'file'
  if (['postgresql', 'mysql', 'external_sqlite', 'mongodb'].includes(norm)) return 'database'
  if (['snowflake', 'bigquery'].includes(norm)) return 'warehouse'
  if (norm === 'duckdb') return 'analytical'
  return 'file'
}

export function getBusinessConnector(sourceType) {
  const norm = normalizeSourceType(sourceType)
  if (['excel', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'txt', 'markdown', 'sql', 'sqlite'].includes(norm)) {
    return workspaceSqliteAdapter
  }
  return BUSINESS_CONNECTORS[norm] || null
}

function dialectLabel(kind) {
  const k = normalizeSourceType(kind)
  if (k === 'snowflake') return 'Snowflake SQL'
  if (k === 'bigquery') return 'Google BigQuery Standard SQL'
  if (k === 'duckdb' || k === 'parquet') return 'DuckDB SQL'
  if (k === 'postgresql') return 'PostgreSQL'
  if (k === 'mysql') return 'MySQL'
  if (k === 'mongodb') return 'MongoDB'
  return 'SQLite'
}

/**
 * Resolve execution target from a registered Business sourceId, connectionId, dbConfig, or Workspace SQLite.
 */
export async function resolveExecutionTarget({
  workspaceId,
  userId = 'anonymous',
  sourceId = null,
  connectionId = null,
  dbConfig = null
}) {
  if (sourceId) {
    const src = await getBusinessSource(workspaceId, sourceId, userId, true)
    if (!src) {
      throw new Error(`Authorized source '${sourceId}' not found in this workspace.`)
    }
    const normType = normalizeSourceType(src.sourceType)

    if (['excel', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'txt', 'markdown', 'sql', 'sqlite'].includes(normType) && !src.config?.host && !src.config?.filename) {
      return {
        kind: 'workspace_sqlite',
        sourceType: normType,
        dialect: 'SQLite',
        source: src,
        adapter: workspaceSqliteAdapter,
        config: { workspaceId, allowedTables: src.selected_tables?.length ? src.selected_tables : src.available_tables }
      }
    }

    if (src.connectionId) {
      const conn = await getBusinessConnection(workspaceId, src.connectionId, userId)
      if (conn) {
        const adapter = getBusinessConnector(conn.sourceType)
        const cKind = normalizeSourceType(conn.sourceType)
        return {
          kind: cKind,
          sourceType: normType,
          dialect: dialectLabel(cKind),
          source: src,
          connection: conn,
          adapter,
          config: ['postgresql', 'mysql', 'mongodb'].includes(cKind) ? normalizeSqlEngineConfig(conn.config) : conn.config
        }
      }
    }

    if (src.config) {
      const adapter = getBusinessConnector(normType)
      return {
        kind: ['postgresql', 'mysql', 'mongodb', 'external_sqlite'].includes(normType) ? 'external_sql' : normType,
        sourceType: normType,
        dialect: dialectLabel(normType),
        source: src,
        adapter,
        config: ['postgresql', 'mysql', 'mongodb', 'external_sqlite'].includes(normType)
          ? normalizeSqlEngineConfig({ ...src.config, dbType: normType })
          : src.config
      }
    }
  }

  if (connectionId) {
    const conn = await getBusinessConnection(workspaceId, connectionId, userId)
    if (conn) {
      const cKind = normalizeSourceType(conn.sourceType)
      const adapter = getBusinessConnector(cKind)
      return {
        kind: ['postgresql', 'mysql', 'mongodb', 'external_sqlite'].includes(cKind) ? 'external_sql' : cKind,
        sourceType: cKind,
        dialect: dialectLabel(cKind),
        connection: conn,
        adapter,
        config: ['postgresql', 'mysql', 'mongodb', 'external_sqlite'].includes(cKind)
          ? normalizeSqlEngineConfig({ ...conn.config, dbType: cKind })
          : conn.config
      }
    }
  }

  if (dbConfig?.sourceType && BUSINESS_CONNECTORS[normalizeSourceType(dbConfig.sourceType)]) {
    const kind = normalizeSourceType(dbConfig.sourceType)
    return {
      kind,
      sourceType: kind,
      dialect: dialectLabel(kind),
      adapter: getBusinessConnector(kind),
      config: dbConfig
    }
  }

  if (dbConfig && dbConfig.dbType) {
    const resolved = normalizeSqlEngineConfig(resolveWorkspaceConnection(workspaceId, dbConfig))
    const kind = normalizeSourceType(resolved.dbType)
    if (['snowflake', 'bigquery', 'duckdb', 'parquet'].includes(kind)) {
      return {
        kind,
        sourceType: kind,
        dialect: dialectLabel(kind),
        adapter: getBusinessConnector(kind),
        config: resolved
      }
    }
    return {
      kind: 'external_sql',
      sourceType: kind,
      dialect: dialectLabel(kind),
      adapter: externalSqlAdapter,
      config: resolved
    }
  }

  return {
    kind: 'workspace_sqlite',
    sourceType: 'sqlite',
    dialect: 'SQLite',
    adapter: workspaceSqliteAdapter,
    config: { workspaceId }
  }
}

export async function executeReadOnlyForTarget(target, rawSql, params = [], defaultLimit = 200) {
  const check = sanitizeAndValidateSelectSql(rawSql, defaultLimit)
  if (!check.valid) {
    throw new Error(check.error || 'Only read-only SELECT queries are permitted.')
  }

  if (target.adapter?.executeReadOnlyQuery) {
    return await target.adapter.executeReadOnlyQuery(target.config, check.sql, params, defaultLimit)
  }

  const connector = BUSINESS_CONNECTORS[target.kind] || workspaceSqliteAdapter
  return await connector.executeReadOnlyQuery(target.config, check.sql, params, defaultLimit)
}
