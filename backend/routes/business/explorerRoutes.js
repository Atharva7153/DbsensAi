import express from 'express'
import { getActorScope, listBusinessSources } from './businessDb.js'
import { resolveExecutionTarget, executeReadOnlyForTarget } from './connectors/connectorRegistry.js'
import { extractNumericValue } from './statisticsEngine.js'

const router = express.Router()

function quoteIdent(name, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `\`${String(name || '').replace(/`/g, '``')}\``
  if (String(dialect).includes('BigQuery')) {
    return String(name || '').split('.').map((p) => `\`${p.replace(/`/g, '')}\``).join('.')
  }
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function isNullish(val) {
  if (val === null || val === undefined) return true
  const s = String(val).trim().toLowerCase()
  return s === '' || s === 'null' || s === 'undefined' || s === 'n/a'
}

function parseFlexNumber(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null
  if (typeof val === 'number') return Number.isFinite(val) ? val : null
  const n = extractNumericValue(val)
  if (n !== null) return n
  const cleaned = String(val).trim().replace(/[$€£¥₹,\s%]/g, '')
  const m = /^(-?\d+(?:\.\d+)?)(million|billion)?$/i.exec(cleaned)
  if (!m) return null
  let v = Number(m[1])
  if (!Number.isFinite(v)) return null
  if (m[2]?.toLowerCase() === 'million') v *= 1e6
  if (m[2]?.toLowerCase() === 'billion') v *= 1e9
  return v
}

function parseFlexDateMs(val) {
  if (isNullish(val)) return null
  const s = String(val).trim()
  if (/^\d{4}$/.test(s)) return Date.UTC(Number(s), 0, 1)
  if (/^\d{4}-\d{2}$/.test(s)) {
    const [y, m] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, 1)
  }
  const ms = Date.parse(s)
  return Number.isNaN(ms) ? null : ms
}

function detectSchemaFromSample(rows = [], declaredCols = []) {
  const declMap = new Map()
  for (const dc of declaredCols) {
    const name = typeof dc === 'string' ? dc : dc?.name
    if (name) declMap.set(name, dc)
  }
  const colNames = declaredCols.length > 0
    ? declaredCols.map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean)
    : Object.keys(rows[0] || {})

  return colNames.map((name) => {
    const decl = declMap.get(name)
    const declType = String(typeof decl === 'object' ? decl?.type || '' : '').toUpperCase()
    const nonNull = rows.slice(0, 200).map((r) => r?.[name]).filter((v) => !isNullish(v))
    const uniqueSet = new Set(nonNull.map((v) => String(v).trim()))

    let dataType = 'string'
    if (nonNull.length > 0) {
      const boolHits = nonNull.filter((v) => typeof v === 'boolean' || /^(true|false|yes|no)$/i.test(String(v).trim())).length
      const numHits = nonNull.filter((v) => parseFlexNumber(v) !== null).length
      const dateHits = nonNull.filter((v) => {
        const sv = String(v).trim()
        return (
          /^\d{4}-\d{2}(-\d{2})?/.test(sv) ||
          /^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(sv) ||
          /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d/i.test(sv) ||
          (/(^date$|_date$|_at$|_time$|timestamp)/i.test(name) && !/^-?\d+(\.\d+)?$/.test(sv) && parseFlexDateMs(sv) !== null)
        )
      }).length

      if (boolHits / nonNull.length >= 0.85 || declType.includes('BOOL')) dataType = 'boolean'
      else if (dateHits / nonNull.length >= 0.7 || declType.includes('DATE') || declType.includes('TIME')) dataType = 'date'
      else if (
        numHits / nonNull.length >= 0.8 ||
        declType.includes('INT') ||
        declType.includes('NUM') ||
        declType.includes('FLOAT') ||
        declType.includes('REAL') ||
        declType.includes('DEC')
      ) {
        dataType = 'number'
      } else if (uniqueSet.size >= 1 && uniqueSet.size <= 35 && nonNull.length >= 3) {
        dataType = 'categorical'
      }
    } else if (declType.includes('INT') || declType.includes('NUM') || declType.includes('FLOAT') || declType.includes('DEC')) {
      dataType = 'number'
    } else if (declType.includes('DATE') || declType.includes('TIME')) {
      dataType = 'date'
    } else if (declType.includes('BOOL')) {
      dataType = 'boolean'
    }

    const nullCount = rows.filter((r) => isNullish(r?.[name])).length
    const distinctSample = Array.from(
      new Set(rows.slice(0, 500).map((r) => r?.[name]).filter((v) => !isNullish(v)).map((v) => String(v).trim()))
    ).slice(0, 60)

    return {
      name,
      dataType,
      rawType: typeof decl === 'object' ? decl?.type || '' : '',
      pk: Boolean(decl?.pk),
      fk: Boolean(decl?.fk),
      nullCount,
      uniqueCount: distinctSample.length,
      sampleValues: distinctSample
    }
  })
}

function evalRuleInMemory(row, rule, colTypeMap) {
  if (!rule || rule.enabled === false || !rule.column) return true
  const raw = row?.[rule.column]
  const op = rule.operator || 'contains'
  const cType = rule.dataType || colTypeMap.get(rule.column) || 'string'
  const empty = isNullish(raw)

  if (op === 'is_empty') return empty
  if (op === 'is_not_empty') return !empty
  if (empty) return false

  if (op === 'is_true') return typeof raw === 'boolean' ? raw === true : /^(true|1|yes)$/i.test(String(raw).trim())
  if (op === 'is_false') return typeof raw === 'boolean' ? raw === false : /^(false|0|no)$/i.test(String(raw).trim())

  if (cType === 'number') {
    const numVal = parseFlexNumber(raw)
    const target = parseFlexNumber(rule.value)
    if (numVal === null || target === null) return false
    if (op === 'eq') return numVal === target
    if (op === 'neq') return numVal !== target
    if (op === 'gt') return numVal > target
    if (op === 'gte') return numVal >= target
    if (op === 'lt') return numVal < target
    if (op === 'lte') return numVal <= target
    if (op === 'between') {
      const end = parseFlexNumber(rule.valueEnd)
      if (end === null) return numVal >= target
      return numVal >= Math.min(target, end) && numVal <= Math.max(target, end)
    }
  }

  if (cType === 'date') {
    const ms = parseFlexDateMs(raw)
    const startMs = parseFlexDateMs(rule.value)
    if (ms === null || startMs === null) return false
    if (op === 'eq') return String(raw).slice(0, 10) === String(rule.value).slice(0, 10)
    if (op === 'before' || op === 'lt') return ms < startMs
    if (op === 'lte') return ms <= startMs
    if (op === 'after' || op === 'gt') return ms > startMs
    if (op === 'gte') return ms >= startMs
    if (op === 'between') {
      const endMs = parseFlexDateMs(rule.valueEnd)
      if (endMs === null) return ms >= startMs
      return ms >= Math.min(startMs, endMs) && ms <= Math.max(startMs, endMs)
    }
  }

  const low = String(raw).trim().toLowerCase()
  if (op === 'in' || op === 'not_in') {
    const vals = Array.isArray(rule.values)
      ? rule.values.map((v) => String(v).trim().toLowerCase())
      : String(rule.value || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean)
    if (vals.length === 0) return true
    const hit = vals.includes(low)
    return op === 'in' ? hit : !hit
  }

  const needle = String(rule.value ?? '').trim().toLowerCase()
  if (op === 'eq') return low === needle
  if (op === 'neq') return low !== needle
  if (op === 'contains') return low.includes(needle)
  if (op === 'not_contains') return !low.includes(needle)
  if (op === 'starts_with') return low.startsWith(needle)
  if (op === 'ends_with') return low.endsWith(needle)
  return true
}

function buildSqlWhereForLargeTables({ filters = [], logic = 'AND', search = '', validCols = new Set(), colTypeMap, dialect = 'SQLite' }) {
  const parts = []
  const params = []
  const castText = (colSql) =>
    dialect === 'MySQL'
      ? `CAST(${colSql} AS CHAR)`
      : String(dialect).includes('BigQuery')
      ? `CAST(${colSql} AS STRING)`
      : `CAST(${colSql} AS TEXT)`

  for (const rule of filters) {
    if (!rule || rule.enabled === false || !rule.column || !validCols.has(rule.column)) continue
    const colSql = quoteIdent(rule.column, dialect)
    const op = rule.operator || 'contains'
    const cType = rule.dataType || colTypeMap.get(rule.column) || 'string'

    if (op === 'is_empty') {
      parts.push(`(${colSql} IS NULL OR TRIM(${castText(colSql)}) = '')`)
    } else if (op === 'is_not_empty') {
      parts.push(`(${colSql} IS NOT NULL AND TRIM(${castText(colSql)}) != '')`)
    } else if (op === 'is_true') {
      parts.push(`(LOWER(TRIM(${castText(colSql)})) IN ('true','1','yes'))`)
    } else if (op === 'is_false') {
      parts.push(`(LOWER(TRIM(${castText(colSql)})) IN ('false','0','no'))`)
    } else if (cType === 'number') {
      const n1 = parseFlexNumber(rule.value)
      if (n1 === null) continue
      if (op === 'eq') { parts.push(`${colSql} = ?`); params.push(n1) }
      else if (op === 'neq') { parts.push(`${colSql} != ?`); params.push(n1) }
      else if (op === 'gt') { parts.push(`${colSql} > ?`); params.push(n1) }
      else if (op === 'gte') { parts.push(`${colSql} >= ?`); params.push(n1) }
      else if (op === 'lt') { parts.push(`${colSql} < ?`); params.push(n1) }
      else if (op === 'lte') { parts.push(`${colSql} <= ?`); params.push(n1) }
      else if (op === 'between') {
        const n2 = parseFlexNumber(rule.valueEnd)
        if (n2 !== null) {
          parts.push(`(${colSql} >= ? AND ${colSql} <= ?)`)
          params.push(Math.min(n1, n2), Math.max(n1, n2))
        }
      }
    } else if (cType === 'date') {
      const v1 = String(rule.value || '').trim()
      if (!v1) continue
      if (op === 'eq') { parts.push(`${castText(colSql)} LIKE ?`); params.push(`${v1}%`) }
      else if (op === 'before') { parts.push(`${castText(colSql)} < ?`); params.push(v1) }
      else if (op === 'after') { parts.push(`${castText(colSql)} > ?`); params.push(v1) }
      else if (op === 'between' && rule.valueEnd) {
        parts.push(`(${castText(colSql)} >= ? AND ${castText(colSql)} <= ?)`)
        params.push(v1, String(rule.valueEnd).trim())
      }
    } else if (op === 'in' || op === 'not_in') {
      const vals = Array.isArray(rule.values)
        ? rule.values.map(String)
        : String(rule.value || '').split(',').map((v) => v.trim()).filter(Boolean)
      if (vals.length === 0) continue
      const ph = vals.map(() => '?').join(', ')
      parts.push(`${castText(colSql)} ${op === 'not_in' ? 'NOT IN' : 'IN'} (${ph})`)
      params.push(...vals)
    } else {
      const val = String(rule.value ?? '').trim()
      if (!val && op !== 'eq') continue
      if (op === 'eq') { parts.push(`LOWER(${castText(colSql)}) = LOWER(?)`); params.push(val) }
      else if (op === 'neq') { parts.push(`LOWER(${castText(colSql)}) != LOWER(?)`); params.push(val) }
      else if (op === 'contains') { parts.push(`LOWER(${castText(colSql)}) LIKE LOWER(?)`); params.push(`%${val}%`) }
      else if (op === 'not_contains') { parts.push(`LOWER(${castText(colSql)}) NOT LIKE LOWER(?)`); params.push(`%${val}%`) }
      else if (op === 'starts_with') { parts.push(`LOWER(${castText(colSql)}) LIKE LOWER(?)`); params.push(`${val}%`) }
      else if (op === 'ends_with') { parts.push(`LOWER(${castText(colSql)}) LIKE LOWER(?)`); params.push(`%${val}`) }
    }
  }

  let whereSql = ''
  if (parts.length > 0) {
    whereSql = `(${parts.join(logic === 'OR' ? ' OR ' : ' AND ')})`
  }

  if (search && String(search).trim() && validCols.size > 0) {
    const sTerm = `%${String(search).trim()}%`
    const sClauses = Array.from(validCols).slice(0, 20).map((c) => {
      params.push(sTerm)
      return `LOWER(${castText(quoteIdent(c, dialect))}) LIKE LOWER(?)`
    })
    const searchGroup = `(${sClauses.join(' OR ')})`
    whereSql = whereSql ? `${whereSql} AND ${searchGroup}` : searchGroup
  }

  return { whereSql: whereSql ? `WHERE ${whereSql}` : '', params }
}

function summarizeFilteredRows(rows = [], metricCol, groupByCol = '') {
  if (!metricCol || rows.length === 0) return null
  const nums = []
  let missingCount = 0
  const distinct = new Set()

  for (const r of rows) {
    const raw = r?.[metricCol]
    if (isNullish(raw)) {
      missingCount++
      continue
    }
    distinct.add(String(raw).trim())
    const n = parseFlexNumber(raw)
    if (n !== null) nums.push(n)
  }

  let numeric = null
  if (nums.length > 0) {
    const sorted = [...nums].sort((a, b) => a - b)
    const sum = sorted.reduce((acc, v) => acc + v, 0)
    const mid = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
    numeric = {
      count: sorted.length,
      sum: Number(sum.toFixed(2)),
      avg: Number((sum / sorted.length).toFixed(2)),
      median: Number(median.toFixed(2)),
      min: Number(sorted[0].toFixed(2)),
      max: Number(sorted[sorted.length - 1].toFixed(2))
    }
  }

  let grouped = []
  if (groupByCol && groupByCol !== metricCol) {
    const grp = new Map()
    for (const r of rows) {
      const k = isNullish(r?.[groupByCol]) ? 'Missing' : String(r?.[groupByCol]).trim()
      const entry = grp.get(k) || { group: k, count: 0, sum: 0, numericCount: 0, min: Infinity, max: -Infinity }
      entry.count++
      const n = parseFlexNumber(r?.[metricCol])
      if (n !== null) {
        entry.sum += n
        entry.numericCount++
        if (n < entry.min) entry.min = n
        if (n > entry.max) entry.max = n
      }
      grp.set(k, entry)
    }
    grouped = Array.from(grp.values())
      .map((g) => ({
        group: g.group,
        count: g.count,
        sum: Number(g.sum.toFixed(2)),
        avg: g.numericCount > 0 ? Number((g.sum / g.numericCount).toFixed(2)) : null,
        min: Number.isFinite(g.min) ? Number(g.min.toFixed(2)) : null,
        max: Number.isFinite(g.max) ? Number(g.max.toFixed(2)) : null
      }))
      .sort((a, b) => (b.sum ?? b.count) - (a.sum ?? a.count))
      .slice(0, 20)
  }

  return {
    column: metricCol,
    matchingRows: rows.length,
    nonNullCount: rows.length - missingCount,
    missingCount,
    uniqueCount: distinct.size,
    numeric,
    grouped
  }
}

router.get('/explorer/datasets', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const catalog = await listBusinessSources(workspaceId, userId)
    const connectedSources = catalog.filter((s) => s.connection_status === 'connected')

    const datasets = connectedSources.map((s) => ({
      sourceId: s.sourceId,
      sourceName: s.sourceName,
      sourceType: s.sourceType,
      formatCategory: s.schema_metadata?.formatCategory || (['json', 'jsonl', 'xml'].includes(s.sourceType) ? 'structured' : ['txt', 'md', 'markdown'].includes(s.sourceType) ? 'text' : s.source_category === 'file' ? 'tabular' : 'database'),
      tables: (s.selected_tables?.length ? s.selected_tables : s.available_tables) || [],
      lastSyncedAt: s.last_synced_at
    }))

    // Also include standalone workspace SQLite tables (e.g., uploaded via AI Studio Upload.jsx)
    try {
      const wsTarget = await resolveExecutionTarget({ workspaceId, userId })
      const wsSchema = await wsTarget.adapter.getSchema(wsTarget.config)
      const wsTables = (wsSchema?.tables || []).map((t) => t.name)
      const existingWsTables = new Set(
        datasets
          .filter((d) => ['csv', 'tsv', 'json', 'jsonl', 'xml', 'sql', 'sqlite', 'excel', 'txt', 'markdown'].includes(d.sourceType))
          .flatMap((d) => d.tables)
      )
      const extraTables = wsTables.filter((t) => !existingWsTables.has(t))
      if (wsTables.length > 0 && (datasets.length === 0 || extraTables.length > 0)) {
        datasets.push({
          sourceId: '__workspace_sqlite__',
          sourceName: 'Active Workspace Database',
          sourceType: 'sqlite',
          formatCategory: 'database',
          tables: datasets.length === 0 ? wsTables : extraTables
        })
      }
    } catch {}

    return res.json({ success: true, datasets })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to load workspace datasets.' })
  }
})

async function runExplorerQuery({ workspaceId, userId, body }) {
  const {
    sourceId = null,
    connectionId = null,
    dbConfig = null,
    tableName = null,
    filters = [],
    logic = 'AND',
    search = '',
    sortCol = '',
    sortDir = 'asc',
    page = 1,
    pageSize = 25,
    summaryMetricCol = '',
    groupByCol = ''
  } = body || {}

  let effectiveSourceId = sourceId === '__workspace_sqlite__' ? null : sourceId
  if (!effectiveSourceId && sourceId !== '__workspace_sqlite__') {
    const catalog = await listBusinessSources(workspaceId, userId)
    const first = catalog.find((s) => s.connection_status === 'connected')
    if (first) effectiveSourceId = first.sourceId
  }

  const target = await resolveExecutionTarget({
    workspaceId,
    userId,
    sourceId: effectiveSourceId,
    connectionId,
    dbConfig
  })

  const schema = await target.adapter.getSchema(target.config, target.source?.selected_tables || null)
  const tables = schema?.tables || []
  if (tables.length === 0) {
    return { emptyDatabase: true, tables: [], columns: [], rows: [], totalRecords: 0, filteredRecords: 0 }
  }

  const activeTbl = tableName
    ? tables.find((t) => t.name === tableName) || tables[0]
    : [...tables].sort((a, b) => (b.records || 0) - (a.records || 0))[0]

  const dialect = target.dialect || 'SQLite'
  const qTbl = quoteIdent(activeTbl.name, dialect)
  const totalRecords = Number(activeTbl.records || 0)
  const declaredCols = activeTbl.columns || []
  const validColSet = new Set(declaredCols.map((c) => c.name))

  const storedMeta = target.source?.schema_metadata || {}
  const srcType = target.source?.sourceType || 'sqlite'
  const formatCategory =
    storedMeta.formatCategory ||
    (['json', 'jsonl', 'xml'].includes(srcType)
      ? 'structured'
      : ['txt', 'md', 'markdown'].includes(srcType)
      ? 'text'
      : ['postgresql', 'mysql', 'snowflake', 'bigquery', 'duckdb', 'sqlite'].includes(srcType)
      ? 'database'
      : 'tabular')

  let rows = []
  let filteredRecords = 0
  let columns = []
  let metricSummary = null

  if (totalRecords <= 15000) {
    const allRows = await executeReadOnlyForTarget(target, `SELECT * FROM ${qTbl} LIMIT 15000`, [], 15000)
    columns = detectSchemaFromSample(allRows, declaredCols)
    const colTypeMap = new Map(columns.map((c) => [c.name, c.dataType]))
    const activeRules = (filters || []).filter((r) => r && r.enabled !== false && r.column && validColSet.has(r.column))

    let matched = allRows
    if (activeRules.length > 0) {
      matched = allRows.filter((row) =>
        logic === 'OR'
          ? activeRules.some((r) => evalRuleInMemory(row, r, colTypeMap))
          : activeRules.every((r) => evalRuleInMemory(row, r, colTypeMap))
      )
    }
    if (search && String(search).trim()) {
      const term = String(search).trim().toLowerCase()
      matched = matched.filter((row) =>
        row && Object.values(row).some((v) => !isNullish(v) && String(v).toLowerCase().includes(term))
      )
    }

    if (sortCol && validColSet.has(sortCol)) {
      const cType = colTypeMap.get(sortCol) || 'string'
      const dir = sortDir === 'desc' ? -1 : 1
      matched = [...matched].sort((a, b) => {
        const va = a?.[sortCol]
        const vb = b?.[sortCol]
        if (isNullish(va) && isNullish(vb)) return 0
        if (isNullish(va)) return 1
        if (isNullish(vb)) return -1
        if (cType === 'number') {
          const na = parseFlexNumber(va)
          const nb = parseFlexNumber(vb)
          if (na !== null && nb !== null) return (na - nb) * dir
        }
        if (cType === 'date') {
          const da = parseFlexDateMs(va)
          const db = parseFlexDateMs(vb)
          if (da !== null && db !== null) return (da - db) * dir
        }
        return String(va).localeCompare(String(vb)) * dir
      })
    }

    filteredRecords = matched.length
    const chosenMetric = summaryMetricCol && validColSet.has(summaryMetricCol)
      ? summaryMetricCol
      : columns.find((c) => c.dataType === 'number' && !c.pk)?.name || ''
    if (chosenMetric) {
      metricSummary = summarizeFilteredRows(matched, chosenMetric, groupByCol && validColSet.has(groupByCol) ? groupByCol : '')
    }

    const safePageSize = Math.max(1, Math.min(200, Number(pageSize) || 25))
    const totalPages = Math.max(1, Math.ceil(filteredRecords / safePageSize))
    const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1))
    const startIdx = (safePage - 1) * safePageSize
    rows = matched.slice(startIdx, startIdx + safePageSize)

    return {
      emptyDatabase: false,
      sourceId: effectiveSourceId || '__workspace_sqlite__',
      sourceName: target.source?.sourceName || 'Active Workspace Database',
      sourceType: srcType,
      dialect,
      formatCategory,
      rawDocument: storedMeta.rawDocument || null,
      rawStructured: storedMeta.rawStructured || null,
      tables: tables.map((t) => ({ name: t.name, records: t.records })),
      activeTable: activeTbl.name,
      totalRecords: allRows.length || totalRecords,
      filteredRecords,
      page: safePage,
      pageSize: safePageSize,
      totalPages,
      columns,
      rows,
      metricSummary,
      allFilteredRowsForExport: matched
    }
  }

  // Large tables / Cloud Warehouses: Parameterized SQL Push-Down Filtering & Aggregation
  const samplePreview = await executeReadOnlyForTarget(target, `SELECT * FROM ${qTbl} LIMIT 120`, [], 120)
  columns = detectSchemaFromSample(samplePreview, declaredCols)
  const colTypeMap = new Map(columns.map((c) => [c.name, c.dataType]))
  const { whereSql, params } = buildSqlWhereForLargeTables({
    filters,
    logic,
    search,
    validCols: validColSet,
    colTypeMap,
    dialect
  })

  const cntRes = await executeReadOnlyForTarget(target, `SELECT COUNT(*) AS cnt FROM ${qTbl} ${whereSql}`, params, 1)
  filteredRecords = Number(cntRes?.[0]?.cnt || 0)
  const safePageSize = Math.max(1, Math.min(200, Number(pageSize) || 25))
  const totalPages = Math.max(1, Math.ceil(filteredRecords / safePageSize))
  const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1))
  const offset = (safePage - 1) * safePageSize

  const orderSql = sortCol && validColSet.has(sortCol)
    ? `ORDER BY ${quoteIdent(sortCol, dialect)} ${sortDir === 'desc' ? 'DESC' : 'ASC'}`
    : ''

  rows = await executeReadOnlyForTarget(
    target,
    `SELECT * FROM ${qTbl} ${whereSql} ${orderSql} LIMIT ${safePageSize} OFFSET ${offset}`,
    params,
    safePageSize
  )

  const chosenMetric = summaryMetricCol && validColSet.has(summaryMetricCol)
    ? summaryMetricCol
    : columns.find((c) => c.dataType === 'number' && !c.pk)?.name || ''
  if (chosenMetric) {
    const qM = quoteIdent(chosenMetric, dialect)
    const aggRes = await executeReadOnlyForTarget(
      target,
      `SELECT COUNT(${qM}) AS cnt, SUM(${qM}) AS total_v, AVG(${qM}) AS avg_v, MIN(${qM}) AS min_v, MAX(${qM}) AS max_v FROM ${qTbl} ${whereSql}`,
      params,
      1
    )
    const ar = aggRes?.[0] || {}
    let grouped = []
    if (groupByCol && validColSet.has(groupByCol) && groupByCol !== chosenMetric) {
      const qG = quoteIdent(groupByCol, dialect)
      const gRows = await executeReadOnlyForTarget(
        target,
        `SELECT ${qG} AS grp, COUNT(*) AS cnt, SUM(${qM}) AS sum_v, AVG(${qM}) AS avg_v, MIN(${qM}) AS min_v, MAX(${qM}) AS max_v FROM ${qTbl} ${whereSql} GROUP BY ${qG} ORDER BY sum_v DESC LIMIT 20`,
        params,
        20
      )
      grouped = (gRows || []).map((g) => ({
        group: String(g.grp ?? 'Missing'),
        count: Number(g.cnt || 0),
        sum: Number(Number(g.sum_v || 0).toFixed(2)),
        avg: g.avg_v !== null ? Number(Number(g.avg_v).toFixed(2)) : null,
        min: g.min_v !== null ? Number(Number(g.min_v).toFixed(2)) : null,
        max: g.max_v !== null ? Number(Number(g.max_v).toFixed(2)) : null
      }))
    }

    metricSummary = {
      column: chosenMetric,
      matchingRows: filteredRecords,
      nonNullCount: Number(ar.cnt || 0),
      missingCount: Math.max(0, filteredRecords - Number(ar.cnt || 0)),
      uniqueCount: null,
      numeric: {
        count: Number(ar.cnt || 0),
        sum: Number(Number(ar.total_v || 0).toFixed(2)),
        avg: Number(Number(ar.avg_v || 0).toFixed(2)),
        median: null,
        min: Number(Number(ar.min_v || 0).toFixed(2)),
        max: Number(Number(ar.max_v || 0).toFixed(2))
      },
      grouped
    }
  }

  return {
    emptyDatabase: false,
    sourceId: effectiveSourceId || '__workspace_sqlite__',
    sourceName: target.source?.sourceName || 'Active Workspace Database',
    sourceType: srcType,
    dialect,
    formatCategory,
    rawDocument: storedMeta.rawDocument || null,
    rawStructured: storedMeta.rawStructured || null,
    tables: tables.map((t) => ({ name: t.name, records: t.records })),
    activeTable: activeTbl.name,
    totalRecords,
    filteredRecords,
    page: safePage,
    pageSize: safePageSize,
    totalPages,
    columns,
    rows,
    metricSummary
  }
}

router.post('/explorer/query', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const result = await runExplorerQuery({ workspaceId, userId, body: req.body })
    const { allFilteredRowsForExport, ...payload } = result
    return res.json({ success: true, ...payload })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to query dataset in explorer.' })
  }
})

router.post('/explorer/export', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { format = 'csv', visibleColumns = [] } = req.body || {}
    const result = await runExplorerQuery({
      workspaceId,
      userId,
      body: { ...req.body, page: 1, pageSize: 5000 }
    })

    const exportRows = result.allFilteredRowsForExport || result.rows || []
    const cols = Array.isArray(visibleColumns) && visibleColumns.length > 0
      ? visibleColumns
      : (result.columns || []).map((c) => c.name)

    if (String(format).toLowerCase() === 'json') {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Content-Disposition', `attachment; filename="${result.activeTable || 'export'}_filtered.json"`)
      return res.send(JSON.stringify(exportRows.slice(0, 5000), null, 2))
    }

    const esc = (v) => {
      if (v === null || v === undefined) return ''
      const s = String(v)
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const csv = [
      cols.map(esc).join(','),
      ...exportRows.slice(0, 5000).map((r) => cols.map((c) => esc(r?.[c])).join(','))
    ].join('\r\n')

    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${result.activeTable || 'export'}_filtered.csv"`)
    return res.send('\uFEFF' + csv)
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Export failed.' })
  }
})

export default router
