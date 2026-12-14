import sqlite3 from 'sqlite3'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import { sanitizeWorkspaceId, encryptText, decryptText } from '../../lib/security.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const workspacesDir = path.resolve(__dirname, '../../workspaces')
fs.mkdirSync(workspacesDir, { recursive: true })

const metaDbPath = path.join(workspacesDir, 'business_meta.db')
const metaDb = new sqlite3.Database(metaDbPath, (err) => {
  if (err) console.error('Failed to open business_meta.db:', err)
  else console.log(`✅ Business control-plane DB ready at ${metaDbPath}`)
})

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    metaDb.run(sql, params, function (err) {
      if (err) reject(err)
      else resolve(this)
    })
  })
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    metaDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
  })
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    metaDb.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])))
  })
}

const initPromise = (async () => {
  await run(`
    CREATE TABLE IF NOT EXISTS business_connections (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      name TEXT NOT NULL,
      source_type TEXT NOT NULL,
      encrypted_config TEXT NOT NULL,
      metadata_json TEXT,
      status TEXT NOT NULL DEFAULT 'connected',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS excel_workbooks (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      filename TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      sheet_count INTEGER NOT NULL DEFAULT 0,
      selected_sheets_json TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS excel_sheets (
      id TEXT PRIMARY KEY,
      workbook_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      sheet_name TEXT NOT NULL,
      table_name TEXT NOT NULL,
      row_count INTEGER NOT NULL DEFAULT 0,
      column_count INTEGER NOT NULL DEFAULT 0,
      columns_json TEXT,
      header_row INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS pinned_charts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      dataset_key TEXT NOT NULL DEFAULT 'default',
      connection_id TEXT,
      title TEXT NOT NULL,
      chart_type TEXT NOT NULL DEFAULT 'bar',
      x_key TEXT,
      series_json TEXT,
      aggregation TEXT DEFAULT 'sum',
      sql_query TEXT,
      filters_json TEXT,
      data_json TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS dashboard_preferences (
      pref_key TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      filters_json TEXT,
      updated_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS export_logs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      export_type TEXT NOT NULL,
      target_name TEXT NOT NULL,
      filters_json TEXT,
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_sources (
      source_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      source_name TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_category TEXT NOT NULL DEFAULT 'file',
      connection_id TEXT,
      encrypted_config TEXT,
      connection_status TEXT NOT NULL DEFAULT 'connected',
      available_tables_json TEXT,
      selected_tables_json TEXT,
      schema_metadata_json TEXT,
      profiling_summary_json TEXT,
      quality_report_json TEXT,
      relationships_json TEXT,
      analysis_status TEXT NOT NULL DEFAULT 'pending',
      last_error TEXT,
      last_synced_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_rag_chunks (
      chunk_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      chunk_type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata_json TEXT,
      tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_glossary_metrics (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      metric_name TEXT NOT NULL,
      sql_expression TEXT NOT NULL,
      owner_department TEXT NOT NULL DEFAULT 'Executive',
      description TEXT NOT NULL DEFAULT '',
      verified_flag INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_briefing_configs (
      workspace_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      enabled INTEGER NOT NULL DEFAULT 0,
      frequency TEXT NOT NULL DEFAULT 'weekly',
      channel TEXT NOT NULL DEFAULT 'email',
      destination TEXT NOT NULL DEFAULT '',
      send_time TEXT NOT NULL DEFAULT '08:30',
      include_kpis INTEGER NOT NULL DEFAULT 1,
      include_trends INTEGER NOT NULL DEFAULT 1,
      last_sent_at TEXT,
      updated_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_semantic_models (
      workspace_id TEXT NOT NULL,
      source_id TEXT NOT NULL DEFAULT 'workspace_default',
      model_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, source_id)
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_anomaly_alerts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      source_id TEXT,
      table_name TEXT,
      metric_name TEXT,
      period TEXT,
      severity TEXT NOT NULL DEFAULT 'warning',
      category TEXT NOT NULL DEFAULT 'time_series',
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      metric_value REAL,
      baseline_value REAL,
      z_score REAL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS business_goals (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      title TEXT NOT NULL,
      metric_role TEXT NOT NULL,
      target_value REAL NOT NULL,
      baseline_value REAL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'currency',
      deadline TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)
})().catch((err) => {
  console.error('Business DB initialization error:', err)
})

export async function ensureBusinessDb() {
  await initPromise
}

export function getActorScope(req) {
  const workspaceId = sanitizeWorkspaceId(req?.user?.workspaceId || req?.headers?.['x-workspace-id'])
  const userId = req?.user?.userId ? String(req.user.userId) : 'anonymous'
  return { workspaceId, userId }
}

// ─── Connections ──────────────────────────────────────────────────────────────

export async function saveBusinessConnection({ workspaceId, userId = 'anonymous', name, sourceType, config, metadata = {} }) {
  await ensureBusinessDb()
  const id = `bconn_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()
  const encryptedConfig = encryptText(JSON.stringify(config || {}))

  await run(
    `INSERT INTO business_connections
     (id, workspace_id, user_id, name, source_type, encrypted_config, metadata_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?)`,
    [id, workspaceId, userId, name, sourceType, encryptedConfig, JSON.stringify(metadata), now, now]
  )
  return id
}

export async function getBusinessConnection(workspaceId, connectionId, userId = null) {
  await ensureBusinessDb()
  const row = userId && userId !== 'anonymous'
    ? await get(
        `SELECT * FROM business_connections WHERE id = ? AND workspace_id = ? AND (user_id = ? OR user_id = 'anonymous')`,
        [connectionId, workspaceId, userId]
      )
    : await get(
        `SELECT * FROM business_connections WHERE id = ? AND workspace_id = ?`,
        [connectionId, workspaceId]
      )
  if (!row) return null

  let config = {}
  try {
    const raw = decryptText(row.encrypted_config)
    config = raw ? JSON.parse(raw) : {}
  } catch {
    config = {}
  }

  let metadata = {}
  try {
    metadata = row.metadata_json ? JSON.parse(row.metadata_json) : {}
  } catch {}

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    name: row.name,
    sourceType: row.source_type,
    config,
    metadata,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export async function listBusinessConnections(workspaceId, userId = 'anonymous') {
  await ensureBusinessDb()
  const rows = await all(
    `SELECT id, workspace_id, user_id, name, source_type, metadata_json, status, created_at, updated_at
     FROM business_connections
     WHERE workspace_id = ? AND (user_id = ? OR user_id = 'anonymous' OR ? = 'anonymous')
     ORDER BY created_at DESC`,
    [workspaceId, userId, userId]
  )
  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    name: r.name,
    sourceType: r.source_type,
    metadata: safeParseJson(r.metadata_json, {}),
    status: r.status,
    hasCredentials: true,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }))
}

export async function deleteBusinessConnection(workspaceId, connectionId) {
  await ensureBusinessDb()
  const res = await run(
    `DELETE FROM business_connections WHERE id = ? AND workspace_id = ?`,
    [connectionId, workspaceId]
  )
  return res.changes > 0
}

// ─── Excel Workbook & Sheet Metadata ──────────────────────────────────────────

export async function saveExcelWorkbookMetadata({ workspaceId, userId = 'anonymous', filename, fileSize, sheetCount, selectedSheets, metadata = {}, sheets = [] }) {
  await ensureBusinessDb()
  const workbookId = `wb_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()

  await run(
    `INSERT INTO excel_workbooks
     (id, workspace_id, user_id, filename, file_size, sheet_count, selected_sheets_json, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [workbookId, workspaceId, userId, filename, fileSize || 0, sheetCount || 0, JSON.stringify(selectedSheets || []), JSON.stringify(metadata), now]
  )

  for (const s of sheets) {
    const sheetId = `sh_${crypto.randomBytes(6).toString('hex')}`
    await run(
      `INSERT INTO excel_sheets
       (id, workbook_id, workspace_id, sheet_name, table_name, row_count, column_count, columns_json, header_row, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sheetId,
        workbookId,
        workspaceId,
        s.sheetName,
        s.tableName,
        s.rowCount || 0,
        s.columnCount || 0,
        JSON.stringify(s.columns || []),
        s.headerRow || 1,
        now
      ]
    )
  }

  return workbookId
}

export async function listExcelWorkbooks(workspaceId) {
  await ensureBusinessDb()
  const workbooks = await all(
    `SELECT * FROM excel_workbooks WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 25`,
    [workspaceId]
  )
  const sheets = await all(
    `SELECT * FROM excel_sheets WHERE workspace_id = ? ORDER BY created_at DESC`,
    [workspaceId]
  )
  return workbooks.map((w) => ({
    id: w.id,
    filename: w.filename,
    fileSize: w.file_size,
    sheetCount: w.sheet_count,
    selectedSheets: safeParseJson(w.selected_sheets_json, []),
    metadata: safeParseJson(w.metadata_json, {}),
    createdAt: w.created_at,
    sheets: sheets
      .filter((s) => s.workbook_id === w.id)
      .map((s) => ({
        id: s.id,
        sheetName: s.sheet_name,
        tableName: s.table_name,
        rowCount: s.row_count,
        columnCount: s.column_count,
        columns: safeParseJson(s.columns_json, []),
        headerRow: s.header_row
      }))
  }))
}

// ─── Pinned Charts ────────────────────────────────────────────────────────────

export async function listPinnedCharts(workspaceId, userId = 'anonymous') {
  await ensureBusinessDb()
  const rows = await all(
    `SELECT * FROM pinned_charts
     WHERE workspace_id = ? AND (user_id = ? OR user_id = 'anonymous' OR ? = 'anonymous')
     ORDER BY sort_order ASC, created_at DESC`,
    [workspaceId, userId, userId]
  )
  return rows.map(formatPinnedChartRow)
}

export async function getPinnedChart(workspaceId, chartId) {
  await ensureBusinessDb()
  const row = await get(
    `SELECT * FROM pinned_charts WHERE id = ? AND workspace_id = ?`,
    [chartId, workspaceId]
  )
  return row ? formatPinnedChartRow(row) : null
}

export async function createPinnedChart({
  workspaceId,
  userId = 'anonymous',
  datasetKey = 'default',
  connectionId = null,
  title,
  chartType = 'bar',
  xKey = null,
  series = [],
  aggregation = 'sum',
  sqlQuery = null,
  filters = {},
  data = []
}) {
  await ensureBusinessDb()
  const existing = await get(
    `SELECT * FROM pinned_charts
     WHERE workspace_id = ? AND user_id = ? AND LOWER(title) = LOWER(?) AND COALESCE(sql_query, '') = COALESCE(?, '')`,
    [workspaceId, userId, title, sqlQuery || '']
  )
  if (existing) {
    return { chart: formatPinnedChartRow(existing), deduplicated: true }
  }

  const maxRow = await get(
    `SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM pinned_charts WHERE workspace_id = ?`,
    [workspaceId]
  )
  const sortOrder = (maxRow?.max_order ?? -1) + 1
  const id = `pin_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()

  await run(
    `INSERT INTO pinned_charts
     (id, workspace_id, user_id, dataset_key, connection_id, title, chart_type, x_key, series_json, aggregation, sql_query, filters_json, data_json, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      workspaceId,
      userId,
      datasetKey,
      connectionId,
      title,
      chartType,
      xKey,
      JSON.stringify(series || []),
      aggregation || 'sum',
      sqlQuery || null,
      JSON.stringify(filters || {}),
      JSON.stringify(Array.isArray(data) ? data.slice(0, 200) : []),
      sortOrder,
      now,
      now
    ]
  )

  const created = await get(`SELECT * FROM pinned_charts WHERE id = ?`, [id])
  return { chart: formatPinnedChartRow(created), deduplicated: false }
}

export async function updatePinnedChart(workspaceId, chartId, patch = {}) {
  await ensureBusinessDb()
  const existing = await get(
    `SELECT * FROM pinned_charts WHERE id = ? AND workspace_id = ?`,
    [chartId, workspaceId]
  )
  if (!existing) return null

  const now = new Date().toISOString()
  const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title
  const nextType = patch.chartType !== undefined ? patch.chartType : existing.chart_type
  const nextFilters = patch.filters !== undefined ? JSON.stringify(patch.filters) : existing.filters_json
  const nextData = patch.data !== undefined ? JSON.stringify(patch.data.slice(0, 200)) : existing.data_json
  const nextOrder = patch.sortOrder !== undefined ? Number(patch.sortOrder) : existing.sort_order

  await run(
    `UPDATE pinned_charts
     SET title = ?, chart_type = ?, filters_json = ?, data_json = ?, sort_order = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`,
    [nextTitle || existing.title, nextType, nextFilters, nextData, nextOrder, now, chartId, workspaceId]
  )

  const updated = await get(`SELECT * FROM pinned_charts WHERE id = ?`, [chartId])
  return formatPinnedChartRow(updated)
}

export async function reorderPinnedCharts(workspaceId, orderedIds = []) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  for (let i = 0; i < orderedIds.length; i++) {
    await run(
      `UPDATE pinned_charts SET sort_order = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`,
      [i, now, orderedIds[i], workspaceId]
    )
  }
  return listPinnedCharts(workspaceId)
}

export async function deletePinnedChart(workspaceId, chartId) {
  await ensureBusinessDb()
  const res = await run(
    `DELETE FROM pinned_charts WHERE id = ? AND workspace_id = ?`,
    [chartId, workspaceId]
  )
  return res.changes > 0
}

// ─── Dashboard Preferences & Export Logs ──────────────────────────────────────

export async function saveDashboardPreferences(workspaceId, userId = 'anonymous', filters = {}) {
  await ensureBusinessDb()
  const prefKey = `${workspaceId}:${userId}`
  const now = new Date().toISOString()
  await run(
    `INSERT INTO dashboard_preferences (pref_key, workspace_id, user_id, filters_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(pref_key) DO UPDATE SET filters_json = excluded.filters_json, updated_at = excluded.updated_at`,
    [prefKey, workspaceId, userId, JSON.stringify(filters || {}), now]
  )
}

export async function getDashboardPreferences(workspaceId, userId = 'anonymous') {
  await ensureBusinessDb()
  const row = await get(
    `SELECT filters_json FROM dashboard_preferences WHERE pref_key = ?`,
    [`${workspaceId}:${userId}`]
  )
  return row ? safeParseJson(row.filters_json, null) : null
}

export async function logExportEvent({ workspaceId, userId = 'anonymous', exportType, targetName, filters = {} }) {
  await ensureBusinessDb()
  const id = `exp_${crypto.randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  await run(
    `INSERT INTO export_logs (id, workspace_id, user_id, export_type, target_name, filters_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, workspaceId, userId, exportType, targetName, JSON.stringify(filters || {}), now]
  )
  return { id, createdAt: now }
}

function safeParseJson(str, fallback) {
  if (!str) return fallback
  try {
    return JSON.parse(str)
  } catch {
    return fallback
  }
}

function formatPinnedChartRow(r) {
  const series = safeParseJson(r.series_json, [])
  const data = safeParseJson(r.data_json, [])
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    datasetKey: r.dataset_key,
    connectionId: r.connection_id,
    title: r.title,
    type: r.chart_type,
    chartType: r.chart_type,
    xKey: r.x_key,
    xAxis: r.x_key,
    yAxis: series?.[0]?.dataKey || null,
    series,
    aggregation: r.aggregation,
    sqlQuery: r.sql_query,
    filters: safeParseJson(r.filters_json, {}),
    data,
    sortOrder: r.sort_order,
    isCustomPin: true,
    isPersistedPin: true,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

// ─── Unified Business Source Catalog ──────────────────────────────────────────

function formatBusinessSourceRow(row, includeConfig = false) {
  if (!row) return null
  let config = null
  if (includeConfig && row.encrypted_config) {
    try {
      const dec = decryptText(row.encrypted_config)
      config = dec ? JSON.parse(dec) : null
    } catch {
      config = null
    }
  }
  return {
    source_id: row.source_id,
    sourceId: row.source_id,
    workspace_id: row.workspace_id,
    workspaceId: row.workspace_id,
    user_id: row.user_id,
    source_name: row.source_name,
    sourceName: row.source_name,
    source_type: row.source_type,
    sourceType: row.source_type,
    source_category: row.source_category,
    sourceCategory: row.source_category,
    connection_id: row.connection_id,
    connectionId: row.connection_id,
    connection_status: row.connection_status,
    connectionStatus: row.connection_status,
    available_tables: safeParseJson(row.available_tables_json, []),
    selected_tables: safeParseJson(row.selected_tables_json, []),
    schema_metadata: safeParseJson(row.schema_metadata_json, { tables: [] }),
    profiling_summary: safeParseJson(row.profiling_summary_json, null),
    quality_report: safeParseJson(row.quality_report_json, null),
    relationships: safeParseJson(row.relationships_json, []),
    analysis_status: row.analysis_status,
    analysisStatus: row.analysis_status,
    last_error: row.last_error || null,
    last_synced_at: row.last_synced_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(includeConfig ? { config } : { hasCredentials: Boolean(row.encrypted_config || row.connection_id) })
  }
}

export async function upsertBusinessSource({
  sourceId = null,
  workspaceId,
  userId = 'anonymous',
  sourceName,
  sourceType,
  sourceCategory = 'file',
  connectionId = null,
  config = null,
  connectionStatus = 'connected',
  availableTables = [],
  selectedTables = [],
  schemaMetadata = { tables: [] },
  profilingSummary = null,
  qualityReport = null,
  relationships = [],
  analysisStatus = 'pending',
  lastError = null
}) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  const id = sourceId || `src_${crypto.randomBytes(8).toString('hex')}`
  const existing = await get(`SELECT * FROM business_sources WHERE source_id = ?`, [id])

  const encCfg = config ? encryptText(JSON.stringify(config)) : (existing?.encrypted_config || null)

  if (existing) {
    await run(
      `UPDATE business_sources
       SET source_name = ?, source_type = ?, source_category = ?, connection_id = COALESCE(?, connection_id),
           encrypted_config = COALESCE(?, encrypted_config), connection_status = ?,
           available_tables_json = ?, selected_tables_json = ?, schema_metadata_json = ?,
           profiling_summary_json = COALESCE(?, profiling_summary_json),
           quality_report_json = COALESCE(?, quality_report_json),
           relationships_json = ?, analysis_status = ?, last_error = ?, last_synced_at = ?, updated_at = ?
       WHERE source_id = ? AND workspace_id = ?`,
      [
        sourceName || existing.source_name,
        sourceType || existing.source_type,
        sourceCategory || existing.source_category,
        connectionId,
        config ? encCfg : null,
        connectionStatus,
        JSON.stringify(availableTables),
        JSON.stringify(selectedTables),
        JSON.stringify(schemaMetadata),
        profilingSummary ? JSON.stringify(profilingSummary) : null,
        qualityReport ? JSON.stringify(qualityReport) : null,
        JSON.stringify(relationships),
        analysisStatus,
        lastError,
        now,
        now,
        id,
        workspaceId
      ]
    )
  } else {
    await run(
      `INSERT INTO business_sources
       (source_id, workspace_id, user_id, source_name, source_type, source_category, connection_id, encrypted_config,
        connection_status, available_tables_json, selected_tables_json, schema_metadata_json,
        profiling_summary_json, quality_report_json, relationships_json, analysis_status, last_error, last_synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        workspaceId,
        userId,
        sourceName,
        sourceType,
        sourceCategory,
        connectionId,
        encCfg,
        connectionStatus,
        JSON.stringify(availableTables),
        JSON.stringify(selectedTables),
        JSON.stringify(schemaMetadata),
        profilingSummary ? JSON.stringify(profilingSummary) : null,
        qualityReport ? JSON.stringify(qualityReport) : null,
        JSON.stringify(relationships),
        analysisStatus,
        lastError,
        now,
        now,
        now
      ]
    )
  }

  return await getBusinessSource(workspaceId, id, userId, false)
}

export async function getBusinessSource(workspaceId, sourceId, userId = 'anonymous', includeConfig = false) {
  await ensureBusinessDb()
  const row = await get(
    `SELECT * FROM business_sources
     WHERE source_id = ? AND workspace_id = ? AND (user_id = ? OR user_id = 'anonymous' OR ? = 'anonymous')`,
    [sourceId, workspaceId, userId, userId]
  )
  return formatBusinessSourceRow(row, includeConfig)
}

export async function listBusinessSources(workspaceId, userId = 'anonymous') {
  await ensureBusinessDb()
  const rows = await all(
    `SELECT * FROM business_sources
     WHERE workspace_id = ? AND (user_id = ? OR user_id = 'anonymous' OR ? = 'anonymous')
     ORDER BY updated_at DESC, created_at DESC`,
    [workspaceId, userId, userId]
  )
  return rows.map((r) => formatBusinessSourceRow(r, false))
}

export async function setBusinessSourceSelectedTables(workspaceId, sourceId, selectedTables = []) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  await run(
    `UPDATE business_sources SET selected_tables_json = ?, updated_at = ? WHERE source_id = ? AND workspace_id = ?`,
    [JSON.stringify(selectedTables), now, sourceId, workspaceId]
  )
}

export async function deleteBusinessSource(workspaceId, sourceId) {
  await ensureBusinessDb()
  await run(`DELETE FROM business_rag_chunks WHERE workspace_id = ? AND source_id = ?`, [workspaceId, sourceId])
  const res = await run(
    `DELETE FROM business_sources WHERE source_id = ? AND workspace_id = ?`,
    [sourceId, workspaceId]
  )
  return res.changes > 0
}

// ─── Multi-Source Business RAG Chunks ─────────────────────────────────────────

export async function replaceBusinessRagChunks(workspaceId, sourceId, chunks = []) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  await run(`DELETE FROM business_rag_chunks WHERE workspace_id = ? AND source_id = ?`, [workspaceId, sourceId])
  for (const ch of chunks) {
    const tokens = String(ch.content || '').trim().split(/\s+/).filter(Boolean).length
    await run(
      `INSERT INTO business_rag_chunks (chunk_id, workspace_id, source_id, chunk_type, title, content, metadata_json, tokens, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ch.chunkId,
        workspaceId,
        sourceId,
        ch.chunkType || 'SCHEMA',
        ch.title || 'Chunk',
        ch.content || '',
        JSON.stringify(ch.metadata || {}),
        tokens,
        now
      ]
    )
  }
}

export async function listBusinessRagChunks(workspaceId, sourceIds = null) {
  await ensureBusinessDb()
  let rows
  if (Array.isArray(sourceIds) && sourceIds.length > 0) {
    const placeholders = sourceIds.map(() => '?').join(', ')
    rows = await all(
      `SELECT * FROM business_rag_chunks WHERE workspace_id = ? AND source_id IN (${placeholders}) ORDER BY created_at DESC`,
      [workspaceId, ...sourceIds]
    )
  } else {
    rows = await all(
      `SELECT * FROM business_rag_chunks WHERE workspace_id = ? ORDER BY created_at DESC`,
      [workspaceId]
    )
  }
  return rows.map((r) => ({
    chunkId: r.chunk_id,
    sourceId: r.source_id,
    chunkType: r.chunk_type,
    title: r.title,
    content: r.content,
    metadata: safeParseJson(r.metadata_json, {}),
    tokens: r.tokens,
    createdAt: r.created_at
  }))
}

export async function markWorkspaceSqliteSourcesSuperseded(workspaceId) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  await run(
    `DELETE FROM business_rag_chunks
     WHERE workspace_id = ? AND source_id IN (
       SELECT source_id FROM business_sources
       WHERE workspace_id = ? AND source_type IN ('excel', 'csv', 'json', 'sql', 'sqlite') AND connection_id IS NULL
     )`,
    [workspaceId, workspaceId]
  )
  await run(
    `UPDATE business_sources
     SET connection_status = 'superseded', updated_at = ?
     WHERE workspace_id = ? AND source_type IN ('excel', 'csv', 'json', 'sql', 'sqlite') AND connection_id IS NULL`,
    [now, workspaceId]
  )
}

// ─── Semantic Metric Glossary & Scheduled Briefings ───────────────────────────

function formatGlossaryRow(r) {
  if (!r) return null
  return {
    id: r.id,
    workspace_id: r.workspace_id,
    workspaceId: r.workspace_id,
    user_id: r.user_id,
    metric_name: r.metric_name,
    sql_expression: r.sql_expression,
    owner_department: r.owner_department || 'Executive',
    description: r.description || '',
    verified_flag: Boolean(r.verified_flag),
    created_at: r.created_at,
    updated_at: r.updated_at
  }
}

export async function listGlossaryMetrics(workspaceId, { verifiedOnly = false } = {}) {
  await ensureBusinessDb()
  const rows = verifiedOnly
    ? await all(
        `SELECT * FROM business_glossary_metrics WHERE workspace_id = ? AND verified_flag = 1 ORDER BY updated_at DESC`,
        [workspaceId]
      )
    : await all(
        `SELECT * FROM business_glossary_metrics WHERE workspace_id = ? ORDER BY verified_flag DESC, updated_at DESC`,
        [workspaceId]
      )
  return rows.map(formatGlossaryRow)
}

export async function createGlossaryMetric(workspaceId, userId = 'anonymous', payload = {}) {
  await ensureBusinessDb()
  const id = `mdef_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()
  await run(
    `INSERT INTO business_glossary_metrics
     (id, workspace_id, user_id, metric_name, sql_expression, owner_department, description, verified_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      workspaceId,
      userId,
      String(payload.metric_name || '').trim(),
      String(payload.sql_expression || '').trim(),
      String(payload.owner_department || 'Executive').trim(),
      String(payload.description || '').trim(),
      payload.verified_flag ? 1 : 0,
      now,
      now
    ]
  )
  return formatGlossaryRow(await get(`SELECT * FROM business_glossary_metrics WHERE id = ?`, [id]))
}

export async function updateGlossaryMetric(workspaceId, metricId, patch = {}) {
  await ensureBusinessDb()
  const existing = await get(
    `SELECT * FROM business_glossary_metrics WHERE id = ? AND workspace_id = ?`,
    [metricId, workspaceId]
  )
  if (!existing) return null

  const now = new Date().toISOString()
  await run(
    `UPDATE business_glossary_metrics
     SET metric_name = ?, sql_expression = ?, owner_department = ?, description = ?, verified_flag = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`,
    [
      patch.metric_name !== undefined ? String(patch.metric_name).trim() : existing.metric_name,
      patch.sql_expression !== undefined ? String(patch.sql_expression).trim() : existing.sql_expression,
      patch.owner_department !== undefined ? String(patch.owner_department).trim() : existing.owner_department,
      patch.description !== undefined ? String(patch.description).trim() : existing.description,
      patch.verified_flag !== undefined ? (patch.verified_flag ? 1 : 0) : existing.verified_flag,
      now,
      metricId,
      workspaceId
    ]
  )
  return formatGlossaryRow(await get(`SELECT * FROM business_glossary_metrics WHERE id = ?`, [metricId]))
}

export async function deleteGlossaryMetric(workspaceId, metricId) {
  await ensureBusinessDb()
  const res = await run(
    `DELETE FROM business_glossary_metrics WHERE id = ? AND workspace_id = ?`,
    [metricId, workspaceId]
  )
  return res.changes > 0
}

export async function getBriefingConfig(workspaceId) {
  await ensureBusinessDb()
  const row = await get(`SELECT * FROM business_briefing_configs WHERE workspace_id = ?`, [workspaceId])
  if (!row) {
    return {
      workspaceId,
      enabled: false,
      frequency: 'weekly',
      channel: 'email',
      destination: '',
      sendTime: '08:30',
      includeKpis: true,
      includeTrends: true,
      lastSentAt: null,
      updatedAt: null
    }
  }
  return {
    workspaceId: row.workspace_id,
    enabled: Boolean(row.enabled),
    frequency: row.frequency || 'weekly',
    channel: row.channel || 'email',
    destination: row.destination || '',
    sendTime: row.send_time || '08:30',
    includeKpis: Boolean(row.include_kpis),
    includeTrends: Boolean(row.include_trends),
    lastSentAt: row.last_sent_at || null,
    updatedAt: row.updated_at
  }
}

export async function saveBriefingConfig(workspaceId, userId = 'anonymous', cfg = {}) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  const current = await getBriefingConfig(workspaceId)
  const next = {
    enabled: cfg.enabled !== undefined ? (cfg.enabled ? 1 : 0) : current.enabled ? 1 : 0,
    frequency: ['daily', 'weekly'].includes(cfg.frequency) ? cfg.frequency : current.frequency,
    channel: ['slack', 'email'].includes(cfg.channel) ? cfg.channel : current.channel,
    destination: cfg.destination !== undefined ? String(cfg.destination).trim() : current.destination,
    sendTime: cfg.sendTime ? String(cfg.sendTime).trim() : current.sendTime,
    includeKpis: cfg.includeKpis !== undefined ? (cfg.includeKpis ? 1 : 0) : current.includeKpis ? 1 : 0,
    includeTrends: cfg.includeTrends !== undefined ? (cfg.includeTrends ? 1 : 0) : current.includeTrends ? 1 : 0,
    lastSentAt: cfg.lastSentAt !== undefined ? cfg.lastSentAt : current.lastSentAt
  }

  await run(
    `INSERT INTO business_briefing_configs
     (workspace_id, user_id, enabled, frequency, channel, destination, send_time, include_kpis, include_trends, last_sent_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id) DO UPDATE SET
       enabled = excluded.enabled,
       frequency = excluded.frequency,
       channel = excluded.channel,
       destination = excluded.destination,
       send_time = excluded.send_time,
       include_kpis = excluded.include_kpis,
       include_trends = excluded.include_trends,
       last_sent_at = excluded.last_sent_at,
       updated_at = excluded.updated_at`,
    [
      workspaceId,
      userId,
      next.enabled,
      next.frequency,
      next.channel,
      next.destination,
      next.sendTime,
      next.includeKpis,
      next.includeTrends,
      next.lastSentAt,
      now
    ]
  )
  return getBriefingConfig(workspaceId)
}

// ─── Semantic Business Models, Anomaly Alerts & Business Goals ────────────────

export async function getSemanticModel(workspaceId, sourceId = 'workspace_default') {
  await ensureBusinessDb()
  const sid = sourceId || 'workspace_default'
  const row = await get(
    `SELECT * FROM business_semantic_models WHERE workspace_id = ? AND source_id = ?`,
    [workspaceId, sid]
  )
  if (!row) return null
  return {
    workspaceId: row.workspace_id,
    sourceId: row.source_id,
    model: safeParseJson(row.model_json, {}),
    updatedAt: row.updated_at
  }
}

export async function saveSemanticModel(workspaceId, sourceId = 'workspace_default', model = {}) {
  await ensureBusinessDb()
  const sid = sourceId || 'workspace_default'
  const now = new Date().toISOString()
  await run(
    `INSERT INTO business_semantic_models (workspace_id, source_id, model_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(workspace_id, source_id) DO UPDATE SET
       model_json = excluded.model_json,
       updated_at = excluded.updated_at`,
    [workspaceId, sid, JSON.stringify(model || {}), now]
  )
  return getSemanticModel(workspaceId, sid)
}

export async function replaceWorkspaceAnomalies(workspaceId, sourceId, alerts = []) {
  await ensureBusinessDb()
  const now = new Date().toISOString()
  if (sourceId) {
    await run(`DELETE FROM business_anomaly_alerts WHERE workspace_id = ? AND source_id = ? AND status = 'open'`, [workspaceId, sourceId])
  } else {
    await run(`DELETE FROM business_anomaly_alerts WHERE workspace_id = ? AND status = 'open'`, [workspaceId])
  }
  for (const a of alerts.slice(0, 60)) {
    const id = a.id || `anom_${crypto.randomBytes(6).toString('hex')}`
    await run(
      `INSERT OR REPLACE INTO business_anomaly_alerts
       (id, workspace_id, source_id, table_name, metric_name, period, severity, category, title, description, metric_value, baseline_value, z_score, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        workspaceId,
        sourceId || null,
        a.tableName || null,
        a.metricName || null,
        a.period || null,
        a.severity || 'warning',
        a.category || 'time_series',
        a.title || 'Anomaly Detected',
        a.description || '',
        a.metricValue ?? null,
        a.baselineValue ?? null,
        a.zScore ?? null,
        a.status || 'open',
        now
      ]
    )
  }
}

export async function listWorkspaceAnomalies(workspaceId, { includeDismissed = false } = {}) {
  await ensureBusinessDb()
  const rows = includeDismissed
    ? await all(`SELECT * FROM business_anomaly_alerts WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 80`, [workspaceId])
    : await all(`SELECT * FROM business_anomaly_alerts WHERE workspace_id = ? AND status != 'dismissed' ORDER BY created_at DESC LIMIT 80`, [workspaceId])
  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    sourceId: r.source_id,
    tableName: r.table_name,
    metricName: r.metric_name,
    period: r.period,
    severity: r.severity,
    category: r.category,
    title: r.title,
    description: r.description,
    metricValue: r.metric_value,
    baselineValue: r.baseline_value,
    zScore: r.z_score,
    status: r.status,
    createdAt: r.created_at
  }))
}

export async function updateAnomalyStatus(workspaceId, anomalyId, status = 'dismissed') {
  await ensureBusinessDb()
  const res = await run(
    `UPDATE business_anomaly_alerts SET status = ? WHERE id = ? AND workspace_id = ?`,
    [status, anomalyId, workspaceId]
  )
  return res.changes > 0
}

export async function listBusinessGoals(workspaceId) {
  await ensureBusinessDb()
  const rows = await all(
    `SELECT * FROM business_goals WHERE workspace_id = ? ORDER BY created_at DESC`,
    [workspaceId]
  )
  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    title: r.title,
    metricRole: r.metric_role,
    targetValue: Number(r.target_value),
    baselineValue: Number(r.baseline_value || 0),
    unit: r.unit || 'currency',
    deadline: r.deadline || null,
    status: r.status || 'active',
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }))
}

export async function createBusinessGoal(workspaceId, userId = 'anonymous', payload = {}) {
  await ensureBusinessDb()
  const id = `goal_${crypto.randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  await run(
    `INSERT INTO business_goals (id, workspace_id, user_id, title, metric_role, target_value, baseline_value, unit, deadline, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    [
      id,
      workspaceId,
      userId,
      String(payload.title || 'Revenue Target').trim(),
      String(payload.metricRole || 'revenue').trim(),
      Number(payload.targetValue || 0),
      Number(payload.baselineValue || 0),
      String(payload.unit || 'currency').trim(),
      payload.deadline || null,
      now,
      now
    ]
  )
  const created = await get(`SELECT * FROM business_goals WHERE id = ?`, [id])
  return {
    id: created.id,
    workspaceId: created.workspace_id,
    userId: created.user_id,
    title: created.title,
    metricRole: created.metric_role,
    targetValue: Number(created.target_value),
    baselineValue: Number(created.baseline_value || 0),
    unit: created.unit,
    deadline: created.deadline,
    status: created.status,
    createdAt: created.created_at,
    updatedAt: created.updated_at
  }
}

export async function updateBusinessGoal(workspaceId, goalId, patch = {}) {
  await ensureBusinessDb()
  const existing = await get(`SELECT * FROM business_goals WHERE id = ? AND workspace_id = ?`, [goalId, workspaceId])
  if (!existing) return null
  const now = new Date().toISOString()
  await run(
    `UPDATE business_goals SET title = ?, metric_role = ?, target_value = ?, baseline_value = ?, unit = ?, deadline = ?, status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`,
    [
      patch.title !== undefined ? String(patch.title).trim() : existing.title,
      patch.metricRole !== undefined ? String(patch.metricRole).trim() : existing.metric_role,
      patch.targetValue !== undefined ? Number(patch.targetValue) : existing.target_value,
      patch.baselineValue !== undefined ? Number(patch.baselineValue) : existing.baseline_value,
      patch.unit !== undefined ? String(patch.unit).trim() : existing.unit,
      patch.deadline !== undefined ? patch.deadline : existing.deadline,
      patch.status !== undefined ? String(patch.status) : existing.status,
      now,
      goalId,
      workspaceId
    ]
  )
  const updated = await get(`SELECT * FROM business_goals WHERE id = ?`, [goalId])
  return {
    id: updated.id,
    workspaceId: updated.workspace_id,
    userId: updated.user_id,
    title: updated.title,
    metricRole: updated.metric_role,
    targetValue: Number(updated.target_value),
    baselineValue: Number(updated.baseline_value || 0),
    unit: updated.unit,
    deadline: updated.deadline,
    status: updated.status,
    createdAt: updated.created_at,
    updatedAt: updated.updated_at
  }
}

export async function deleteBusinessGoal(workspaceId, goalId) {
  await ensureBusinessDb()
  const res = await run(`DELETE FROM business_goals WHERE id = ? AND workspace_id = ?`, [goalId, workspaceId])
  return res.changes > 0
}
