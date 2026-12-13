import fs from 'fs'
import path from 'path'
import axios from 'axios'
import sqlite3 from 'sqlite3'

import { getWorkspaceDbPath } from '../../config/database.js'
import { pollAiJob } from '../../lib/analysisFormatter.js'
import { getAiForwardHeaders } from '../../services/llmService.js'
import { getBusinessSource, upsertBusinessSource } from './businessDb.js'
import { resolveExecutionTarget, normalizeSourceType, getSourceCategory } from './connectors/connectorRegistry.js'
import {
  inferTableDomainTag,
  generateTableDdl,
  buildMermaidErDiagram,
  indexBusinessSourceChunks
} from './businessRagEngine.js'

const AI_LAYER_URL = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'

function quoteIdent(name) {
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function mapSqlTypeForMirror(raw) {
  const t = String(raw || '').toUpperCase()
  if (t.includes('INT') || t === 'BOOLEAN') return 'INTEGER'
  if (t.includes('REAL') || t.includes('FLOAT') || t.includes('DOUBLE') || t.includes('NUM') || t.includes('DEC')) return 'REAL'
  return 'TEXT'
}

async function materializeTablesToMirrorSqlite(mirrorPath, tables) {
  if (fs.existsSync(mirrorPath)) {
    try { fs.unlinkSync(mirrorPath) } catch {}
  }
  const db = await new Promise((resolve, reject) => {
    const conn = new sqlite3.Database(mirrorPath, (err) => (err ? reject(err) : resolve(conn)))
  })
  const runSql = (sql, params = []) =>
    new Promise((resolve, reject) => {
      db.run(sql, params, (err) => (err ? reject(err) : resolve()))
    })

  try {
    for (const t of tables.slice(0, 25)) {
      const safeTbl = String(t.name || 'table').replace(/[^\w.]/g, '_')
      const cols = Array.isArray(t.columns) && t.columns.length > 0
        ? t.columns
        : Object.keys((t.sampleRows && t.sampleRows[0]) || { id: 1 }).map((name) => ({ name, type: 'TEXT' }))
      const colDefs = cols.map((c) => `${quoteIdent(c.name)} ${mapSqlTypeForMirror(c.type)}`).join(', ')
      await runSql(`CREATE TABLE ${quoteIdent(safeTbl)} (${colDefs})`)
      const samples = Array.isArray(t.sampleRows) ? t.sampleRows.slice(0, 25) : []
      if (samples.length > 0) {
        const colNames = cols.map((c) => quoteIdent(c.name)).join(', ')
        const placeholders = `(${cols.map(() => '?').join(', ')})`
        for (const row of samples) {
          const vals = cols.map((c) => {
            const v = row?.[c.name]
            return v === undefined ? null : typeof v === 'object' && v !== null ? JSON.stringify(v) : v
          })
          await runSql(`INSERT INTO ${quoteIdent(safeTbl)} (${colNames}) VALUES ${placeholders}`, vals)
        }
      }
    }
  } finally {
    await new Promise((resolve) => db.close(() => resolve()))
  }
}

function tableNameVariants(rawName) {
  const lower = String(rawName || '').toLowerCase()
  const variants = new Set([lower])
  if (lower.endsWith('ies') && lower.length > 3) variants.add(lower.slice(0, -3) + 'y')
  if (lower.endsWith('es') && lower.length > 2) variants.add(lower.slice(0, -2))
  if (lower.endsWith('s') && lower.length > 1) variants.add(lower.slice(0, -1))
  return Array.from(variants)
}

export function detectRelationshipCycles(relationships = []) {
  const adj = {}
  for (const r of relationships) {
    if (!r?.from_table || !r?.to_table) continue
    if (!adj[r.from_table]) adj[r.from_table] = []
    if (!adj[r.from_table].includes(r.to_table)) adj[r.from_table].push(r.to_table)
  }

  const cycles = []
  const visited = new Set()
  const stack = new Set()

  const dfs = (node, trail) => {
    visited.add(node)
    stack.add(node)
    for (const nxt of adj[node] || []) {
      if (!visited.has(nxt)) {
        dfs(nxt, [...trail, nxt])
      } else if (stack.has(nxt)) {
        const idx = trail.indexOf(nxt)
        if (idx >= 0) cycles.push(trail.slice(idx).concat(nxt))
      }
    }
    stack.delete(node)
  }

  for (const node of Object.keys(adj)) {
    if (!visited.has(node)) dfs(node, [node])
  }
  return { dependencyGraph: adj, circularDependencies: cycles }
}

export function discoverRelationshipsFromTables(tables, extraRelationships = []) {
  const rels = []
  const seen = new Set()

  const addRel = (r) => {
    if (!r?.from_table || !r?.from_column || !r?.to_table || !r?.to_column) return
    const key = `${r.from_table}.${r.from_column}->${r.to_table}.${r.to_column}`
    if (seen.has(key)) return
    seen.add(key)
    rels.push(r)
  }

  for (const r of extraRelationships) addRel(r)
  for (const t of tables) {
    for (const fk of t.foreignKeys || []) addRel({ ...fk, confidence: 0.99, cardinality: 'many-to-one' })
  }

  // Always run heuristic discovery alongside explicit FKs (supports _id, camelCaseId, _key, _code, irregular plurals)
  for (let i = 0; i < tables.length; i++) {
    for (let j = 0; j < tables.length; j++) {
      if (i === j) continue
      const src = tables[i]
      const dst = tables[j]
      const dstCols = dst.columns || []
      const dstPk = dstCols.find((c) => c.pk)?.name || dstCols.find((c) => /(^id$|_id$|Id$)/i.test(c.name))?.name
      if (!dstPk) continue

      const variants = tableNameVariants(dst.name)
      for (const col of src.columns || []) {
        const colRaw = String(col.name || '')
        const cl = colRaw.toLowerCase()
        const snakeNorm = colRaw.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
        const matchesPk = cl === String(dstPk).toLowerCase() && (cl.includes('id') || cl.endsWith('_key') || cl.endsWith('_code'))
        const matchesFk = variants.some(
          (v) =>
            cl === `${v}_id` ||
            snakeNorm === `${v}_id` ||
            cl === `${v}_key` ||
            cl === `${v}_code`
        )
        if (matchesPk || matchesFk) {
          addRel({
            from_table: src.name,
            from_column: col.name,
            to_table: dst.name,
            to_column: dstPk,
            cardinality: 'many-to-one',
            confidence: matchesFk ? 0.92 : 0.84
          })
        }
      }
    }
  }

  return rels
}

function computeQualityReport(tables, tableProfiles) {
  const issues = []
  let totalCells = 0
  let totalMissing = 0
  let totalRows = 0
  let totalDuplicates = 0
  let outlierHits = 0
  let anomalyWeight = 0

  for (const prof of tableProfiles) {
    const rCount = prof.rowCount || 0
    totalRows += rCount
    totalDuplicates += prof.duplicateCount || 0

    if (prof.duplicateCount > 0) {
      issues.push({
        severity: prof.duplicateCount / Math.max(1, rCount) > 0.05 ? 'high' : 'warning',
        category: 'uniqueness',
        table: prof.tableName,
        column: null,
        message: `${prof.duplicateCount} duplicate key/record row(s) detected in '${prof.tableName}'.`,
        metric: `${prof.duplicateCount} duplicates`
      })
    }

    for (const c of prof.columns || []) {
      totalCells += rCount
      totalMissing += c.missingCount || 0
      if (c.missingPct > 0) {
        issues.push({
          severity: c.missingPct >= 20 ? 'high' : c.missingPct >= 5 ? 'warning' : 'info',
          category: 'completeness',
          table: prof.tableName,
          column: c.name,
          message: `Column '${c.name}' in '${prof.tableName}' has ${c.missingPct}% missing/empty values (${c.missingCount} row(s)).`,
          metric: `${c.missingPct}% missing`
        })
      }
      if (rCount > 10 && c.distinctCount <= 1) {
        anomalyWeight += 1
        issues.push({
          severity: 'info',
          category: 'consistency',
          table: prof.tableName,
          column: c.name,
          message: `Column '${c.name}' has near-constant cardinality (${c.distinctCount} distinct value across ${rCount} rows).`,
          metric: `${c.distinctCount} unique`
        })
      }
    }

    // Check sample numeric outliers (IQR) & suspicious negative currency amounts
    const matchedTbl = tables.find((t) => t.name === prof.tableName)
    const samples = matchedTbl?.sampleRows || []
    for (const c of (prof.columns || []).filter((col) => col.semanticType === 'number')) {
      if (/(revenue|sales|price|amount|qty|quantity|cost)/i.test(c.name) && c.stats?.min !== null && c.stats?.min < 0) {
        outlierHits += 1
        issues.push({
          severity: 'warning',
          category: 'validity',
          table: prof.tableName,
          column: c.name,
          message: `Negative values detected in '${prof.tableName}.${c.name}' (minimum: ${c.stats.min}). Verify refunds vs data entry errors.`,
          metric: `min ${c.stats.min}`
        })
      }
      const nums = samples.map((r) => Number(r?.[c.name])).filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
      if (nums.length >= 8) {
        const q1 = nums[Math.floor(nums.length * 0.25)]
        const q3 = nums[Math.floor(nums.length * 0.75)]
        const iqr = q3 - q1
        if (iqr > 0) {
          const upper = q3 + 2.5 * iqr
          const lower = q1 - 2.5 * iqr
          const extreme = nums.filter((v) => v > upper || v < lower)
          if (extreme.length > 0) {
            outlierHits += 1
            issues.push({
              severity: 'info',
              category: 'outliers',
              table: prof.tableName,
              column: c.name,
              message: `${extreme.length} statistical outlier(s) in sample for '${prof.tableName}.${c.name}' (outside IQR bounds).`,
              metric: `${extreme.length} outliers`
            })
          }
        }
      }
    }
  }

  const completenessScore = totalCells > 0 ? Math.max(0, 100 - (totalMissing / totalCells) * 100) : 100
  const uniquenessScore = totalRows > 0 ? Math.max(0, 100 - (totalDuplicates / totalRows) * 100) : 100
  const consistencyScore = Math.max(40, 100 - anomalyWeight * 4)
  const validityScore = Math.max(40, 100 - outlierHits * 5)

  const overallScore = Number(
    (
      completenessScore * 0.45 +
      uniquenessScore * 0.25 +
      consistencyScore * 0.15 +
      validityScore * 0.15
    ).toFixed(1)
  )

  return {
    overallScore,
    formula: '0.45 * Completeness + 0.25 * Uniqueness + 0.15 * Consistency + 0.15 * Validity',
    breakdown: {
      completeness: Number(completenessScore.toFixed(1)),
      uniqueness: Number(uniquenessScore.toFixed(1)),
      consistency: Number(consistencyScore.toFixed(1)),
      validity: Number(validityScore.toFixed(1))
    },
    totals: {
      tablesProfiled: tableProfiles.length,
      totalRows,
      totalMissingCells: totalMissing,
      totalDuplicates
    },
    issues: issues.slice(0, 40)
  }
}

async function syncSourceToAiLayer(req, target, tables) {
  try {
    const wsId = target.source?.workspaceId || target.config?.workspaceId || 'default'
    let analyzePayload = null

    if (target.kind === 'workspace_sqlite') {
      analyzePayload = {
        dbType: 'sqlite',
        filename: getWorkspaceDbPath(wsId),
        workspaceId: wsId
      }
    } else if (target.kind === 'external_sql' && target.config) {
      const cfg = target.config
      const dt = cfg.dbType === 'pg' ? 'postgresql' : cfg.dbType
      analyzePayload = {
        dbType: dt,
        host: cfg.host || 'localhost',
        dbName: cfg.dbName || '',
        username: cfg.username || '',
        password: cfg.password || '',
        filename: cfg.filename || '',
        workspaceId: wsId
      }
    } else if (tables.length > 0) {
      const mirrorPath = path.resolve(
        path.dirname(getWorkspaceDbPath(wsId)),
        `business_mirror_${target.source?.sourceId || 'tmp'}.db`
      )
      await materializeTablesToMirrorSqlite(mirrorPath, tables)
      const forwardOpts = req ? getAiForwardHeaders(req) : {}
      try {
        const res = await axios.post(
          `${AI_LAYER_URL}/api/analyze`,
          { dbType: 'sqlite', filename: mirrorPath, workspaceId: wsId },
          { ...forwardOpts, timeout: 45000 }
        )
        if (res.status === 202 || res.data?.async) {
          return await pollAiJob(AI_LAYER_URL, res.data.job_id, forwardOpts, 180000)
        }
        return res.data
      } finally {
        try { if (fs.existsSync(mirrorPath)) fs.unlinkSync(mirrorPath) } catch {}
      }
    }

    if (analyzePayload) {
      const forwardOpts = req ? getAiForwardHeaders(req) : {}
      const res = await axios.post(`${AI_LAYER_URL}/api/analyze`, analyzePayload, {
        ...forwardOpts,
        timeout: 45000
      })
      if (res.status === 202 || res.data?.async) {
        return await pollAiJob(AI_LAYER_URL, res.data.job_id, forwardOpts, 180000)
      }
      return res.data
    }
  } catch (err) {
    console.warn('Best-effort RAG/AI layer sync warning:', err?.response?.data?.detail || err.message)
  }
  return null
}

/**
 * Execute the unified Business Analysis Pipeline across ANY registered source:
 * 1) Schema Intelligence -> 2) Push-down Data Profiling -> 3) Transparent Quality Scoring
 * -> 4) Relationship Discovery -> 5) Best-effort RAG Sync & Catalog Persistence.
 */
export async function runUnifiedSourceAnalysis({
  req = null,
  workspaceId,
  userId = 'anonymous',
  sourceId,
  selectedTables = null,
  precomputedRelationships = []
}) {
  const existing = await getBusinessSource(workspaceId, sourceId, userId, true)
  if (!existing) {
    throw new Error(`Business source '${sourceId}' not found in workspace '${workspaceId}'.`)
  }

  await upsertBusinessSource({
    sourceId,
    workspaceId,
    userId,
    sourceName: existing.sourceName,
    sourceType: existing.sourceType,
    sourceCategory: existing.sourceCategory,
    connectionId: existing.connectionId,
    connectionStatus: 'connected',
    availableTables: existing.available_tables,
    selectedTables: selectedTables || existing.selected_tables,
    schemaMetadata: existing.schema_metadata,
    relationships: existing.relationships,
    analysisStatus: 'running',
    lastError: null
  })

  try {
    const target = await resolveExecutionTarget({ workspaceId, userId, sourceId })
    if (selectedTables && Array.isArray(selectedTables) && selectedTables.length > 0 && target.kind === 'workspace_sqlite') {
      target.config.allowedTables = selectedTables
    }

    // 1. Schema Intelligence
    const fullSchema = await target.adapter.getSchema(target.config, null)
    const allTables = fullSchema?.tables || []
    const availableTableNames = allTables.map((t) => t.name)

    const effectiveSelected =
      Array.isArray(selectedTables) && selectedTables.length > 0
        ? availableTableNames.filter((n) => selectedTables.includes(n))
        : existing.selected_tables?.length > 0
        ? availableTableNames.filter((n) => existing.selected_tables.includes(n))
        : availableTableNames

    const targetTables = allTables.filter((t) => effectiveSelected.includes(t.name)).slice(0, 15)

    // 2. Push-Down Data Profiling
    const tableProfiles = []
    for (const tbl of targetTables) {
      try {
        const stats = await target.adapter.getTableStatistics(target.config, tbl.name, tbl.columns)
        tableProfiles.push(stats)
      } catch (err) {
        tableProfiles.push({
          tableName: tbl.name,
          rowCount: tbl.records || (tbl.sampleRows || []).length || 0,
          columnCount: (tbl.columns || []).length,
          duplicateCount: 0,
          columns: (tbl.columns || []).map((c) => ({
            name: c.name,
            rawType: c.type || 'TEXT',
            semanticType: 'string',
            pk: Boolean(c.pk),
            missingCount: 0,
            missingPct: 0,
            distinctCount: 0,
            stats: {},
            topValues: []
          })),
          profilingWarning: err.message
        })
      }
    }

    // 3. Relationship Discovery
    const relationships = discoverRelationshipsFromTables(targetTables, precomputedRelationships)

    // 4. Transparent Quality Intelligence
    const qualityReport = computeQualityReport(targetTables, tableProfiles)

    // 5. Best-effort AI/RAG Sync
    const aiResult = await syncSourceToAiLayer(req, target, targetTables)

    const profilingSummary = {
      profiledAt: new Date().toISOString(),
      tablesCount: tableProfiles.length,
      totalRows: tableProfiles.reduce((acc, p) => acc + (p.rowCount || 0), 0),
      totalColumns: tableProfiles.reduce((acc, p) => acc + (p.columnCount || 0), 0),
      tables: tableProfiles
    }

    const cycleInfo = detectRelationshipCycles(relationships)
    const enrichedTables = targetTables.map((t) => {
      const domainTag = inferTableDomainTag(t.name, t.columns)
      const fkSet = new Set(relationships.filter((r) => r.from_table === t.name).map((r) => r.from_column))
      const enrichedCols = (t.columns || []).map((c) => ({
        ...c,
        fk: Boolean(c.fk || fkSet.has(c.name))
      }))
      const recordCount = tableProfiles.find((p) => p.tableName === t.name)?.rowCount ?? t.records ?? 0
      return {
        name: t.name,
        schema: t.schema || 'main',
        domainTag,
        records: recordCount,
        columns: enrichedCols,
        ddl: generateTableDdl({ name: t.name, columns: enrichedCols }),
        sampleRows: (t.sampleRows || []).slice(0, 15)
      }
    })

    const mermaidErDiagram = buildMermaidErDiagram(enrichedTables, relationships)

    const existingMeta = existing.schema_metadata || {}
    const schemaMetadata = {
      sourceLabel: fullSchema?.sourceLabel || existing.sourceName,
      dialect: target.dialect,
      formatCategory: existingMeta.formatCategory || null,
      rawDocument: existingMeta.rawDocument || null,
      rawStructured: existingMeta.rawStructured || null,
      tables: enrichedTables,
      dependencyGraph: cycleInfo.dependencyGraph,
      circularDependencies: cycleInfo.circularDependencies,
      mermaidErDiagram,
      ragIndexed: Boolean(aiResult)
    }

    // Index rich multi-source Business RAG chunks natively (preserves prior workspace sources)
    const businessRagCount = await indexBusinessSourceChunks({
      workspaceId,
      sourceId,
      sourceName: existing.sourceName,
      sourceType: normalizeSourceType(existing.sourceType),
      tables: enrichedTables,
      profilingSummary,
      qualityReport,
      relationships
    })
    schemaMetadata.businessRagChunks = businessRagCount
    schemaMetadata.ragIndexed = schemaMetadata.ragIndexed || businessRagCount > 0

    const updated = await upsertBusinessSource({
      sourceId,
      workspaceId,
      userId,
      sourceName: existing.sourceName,
      sourceType: normalizeSourceType(existing.sourceType),
      sourceCategory: getSourceCategory(existing.sourceType),
      connectionId: existing.connectionId,
      connectionStatus: 'connected',
      availableTables: availableTableNames,
      selectedTables: effectiveSelected,
      schemaMetadata,
      profilingSummary,
      qualityReport,
      relationships,
      analysisStatus: 'completed',
      lastError: null
    })

    // Build customDetails compatible with existing localStorage analysisState UI consumers
    const customDetails = {
      name: updated.sourceName,
      sourceId: updated.sourceId,
      sourceType: updated.sourceType,
      tablesCount: targetTables.length,
      totalRecords: profilingSummary.totalRows,
      qualityScore: qualityReport.overallScore,
      tables: schemaMetadata.tables,
      relationships,
      ragChunks: aiResult?.rag?.chunks || [],
      insights: aiResult?.insights?.insights || qualityReport.issues.map((i) => ({ ...i, category: 'business' })),
      healthScore: qualityReport.overallScore,
      issues: qualityReport.issues
    }

    return { source: updated, customDetails, aiResult }
  } catch (err) {
    await upsertBusinessSource({
      sourceId,
      workspaceId,
      userId,
      sourceName: existing.sourceName,
      sourceType: existing.sourceType,
      sourceCategory: existing.sourceCategory,
      connectionId: existing.connectionId,
      connectionStatus: 'error',
      availableTables: existing.available_tables,
      selectedTables: existing.selected_tables,
      schemaMetadata: existing.schema_metadata,
      relationships: existing.relationships,
      analysisStatus: 'error',
      lastError: err.message
    })
    throw err
  }
}

/**
 * Evaluate whether multiple selected sources can be analyzed together safely.
 * Prevents silently mixing unrelated datasets.
 */
export function validateMultiSourceSelection(sources = []) {
  if (!Array.isArray(sources) || sources.length === 0) {
    return { compatible: false, mode: 'none', sharedJoinKeys: [], warning: 'No sources selected.' }
  }
  if (sources.length === 1) {
    return { compatible: true, mode: 'single', sharedJoinKeys: [] }
  }

  // Check compatibility across pairs via meaningful shared join keys (customer_id, product_id, etc.)
  const keySets = sources.map((s) => {
    const keys = new Set()
    for (const t of s.schema_metadata?.tables || []) {
      for (const c of t.columns || []) {
        const cl = String(c.name || '').toLowerCase()
        if (cl.endsWith('_id') || cl.endsWith('_key') || cl.endsWith('_code') || ['region', 'category', 'date', 'order_date'].includes(cl)) {
          keys.add(cl)
        }
      }
    }
    return keys
  })

  const shared = [...keySets[0]].filter((k) => keySets.every((set) => set.has(k)))
  const allLocalSqlite = sources.every((s) =>
    ['excel', 'csv', 'json', 'sql', 'sqlite'].includes(normalizeSourceType(s.sourceType))
  )

  if (shared.length > 0) {
    return {
      compatible: true,
      mode: allLocalSqlite ? 'unified_sqlite' : 'cross_source_linked',
      sharedJoinKeys: shared
    }
  }

  return {
    compatible: false,
    mode: 'incompatible',
    sharedJoinKeys: [],
    warning:
      'Selected sources do not share verified join keys or compatible schemas. Analyze each source separately or select sources with common business keys (e.g. customer_id, product_id, region).'
  }
}
