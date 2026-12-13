import express from 'express'

import { dbAll } from '../../config/database.js'
import { sanitizeAndValidateSelectSql } from '../../lib/sqlSafety.js'
import {
  getActorScope,
  getBusinessSource,
  listPinnedCharts,
  getPinnedChart,
  createPinnedChart,
  updatePinnedChart,
  reorderPinnedCharts,
  deletePinnedChart,
  saveDashboardPreferences,
  getDashboardPreferences,
  logExportEvent
} from './businessDb.js'
import { resolveExecutionTarget, executeReadOnlyForTarget } from './connectors/connectorRegistry.js'
import { validateMultiSourceSelection } from './analysisEngine.js'

const router = express.Router()

function quoteIdent(name, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `\`${String(name || '').replace(/`/g, '``')}\``
  if (String(dialect).includes('BigQuery')) {
    return String(name || '').split('.').map((p) => `\`${p.replace(/`/g, '')}\``).join('.')
  }
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function sqlCastText(expr, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `CAST(${expr} AS CHAR)`
  if (String(dialect).includes('BigQuery')) return `CAST(${expr} AS STRING)`
  if (dialect === 'DuckDB SQL' || dialect === 'Snowflake SQL') return `CAST(${expr} AS VARCHAR)`
  return `CAST(${expr} AS TEXT)`
}

function sqlSubstr(expr, start1, len, dialect = 'SQLite') {
  return dialect === 'MySQL'
    ? `SUBSTRING(${expr}, ${start1}, ${len})`
    : `SUBSTR(${expr}, ${start1}, ${len})`
}

function formatIsoDate(date) {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function parseIsoDate(str) {
  if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(String(str).trim())) return null
  const [y, m, d] = String(str).trim().split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return isNaN(dt.getTime()) ? null : dt
}

function addDaysUtc(dt, days) {
  const copy = new Date(dt.getTime())
  copy.setUTCDate(copy.getUTCDate() + days)
  return copy
}

function shiftMonthsUtc(dt, deltaMonths) {
  const y = dt.getUTCFullYear()
  const m = dt.getUTCMonth() + deltaMonths
  const day = dt.getUTCDate()
  const firstOfTarget = new Date(Date.UTC(y, m, 1))
  const lastDayOfTarget = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), Math.min(day, lastDayOfTarget)))
}

function lastDayOfMonthUtc(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0))
}

/**
 * Compute explicit ISO [startDate, endDate] and comparison [prevStart, prevEnd] for date presets.
 */
export function resolveDateRanges({
  preset = 'all',
  startDate = null,
  endDate = null,
  comparisonMode = 'auto',
  datasetMinDate = null,
  datasetMaxDate = null
}) {
  const now = new Date()
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))

  let curStart = null
  let curEnd = null
  let periodLabel = 'All Available Dates'

  switch (preset) {
    case 'today':
      curStart = todayUtc
      curEnd = todayUtc
      periodLabel = 'Today'
      break
    case 'last_7_days':
      curEnd = todayUtc
      curStart = addDaysUtc(todayUtc, -6)
      periodLabel = 'Last 7 Days'
      break
    case 'last_30_days':
      curEnd = todayUtc
      curStart = addDaysUtc(todayUtc, -29)
      periodLabel = 'Last 30 Days'
      break
    case 'this_month':
      curStart = new Date(Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), 1))
      curEnd = lastDayOfMonthUtc(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth())
      periodLabel = 'This Month'
      break
    case 'last_month': {
      const prevMonthFirst = shiftMonthsUtc(new Date(Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), 1)), -1)
      curStart = prevMonthFirst
      curEnd = lastDayOfMonthUtc(prevMonthFirst.getUTCFullYear(), prevMonthFirst.getUTCMonth())
      periodLabel = 'Last Month'
      break
    }
    case 'this_quarter': {
      const qStartMonth = Math.floor(todayUtc.getUTCMonth() / 3) * 3
      curStart = new Date(Date.UTC(todayUtc.getUTCFullYear(), qStartMonth, 1))
      curEnd = lastDayOfMonthUtc(todayUtc.getUTCFullYear(), qStartMonth + 2)
      periodLabel = 'This Quarter'
      break
    }
    case 'this_year':
      curStart = new Date(Date.UTC(todayUtc.getUTCFullYear(), 0, 1))
      curEnd = new Date(Date.UTC(todayUtc.getUTCFullYear(), 11, 31))
      periodLabel = 'This Year'
      break
    case 'latest_month': {
      const anchor = parseIsoDate(datasetMaxDate) || todayUtc
      curStart = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1))
      curEnd = lastDayOfMonthUtc(anchor.getUTCFullYear(), anchor.getUTCMonth())
      periodLabel = `Latest Month (${formatIsoDate(curStart).slice(0, 7)})`
      break
    }
    case 'custom': {
      curStart = parseIsoDate(startDate)
      curEnd = parseIsoDate(endDate)
      if (curStart && curEnd && curStart > curEnd) {
        const tmp = curStart
        curStart = curEnd
        curEnd = tmp
      }
      if (curStart && curEnd) {
        periodLabel = `${formatIsoDate(curStart)} to ${formatIsoDate(curEnd)}`
      }
      break
    }
    case 'all':
    default:
      break
  }

  // Determine comparison windows
  let compStart = null
  let compEnd = null
  let comparisonLabel = 'vs previous period'
  let resolvedMode = comparisonMode

  if (curStart && curEnd) {
    if (resolvedMode === 'yoy' || (resolvedMode === 'auto' && preset === 'this_year')) {
      resolvedMode = 'yoy'
      compStart = new Date(Date.UTC(curStart.getUTCFullYear() - 1, curStart.getUTCMonth(), curStart.getUTCDate()))
      compEnd = new Date(Date.UTC(curEnd.getUTCFullYear() - 1, curEnd.getUTCMonth(), curEnd.getUTCDate()))
      comparisonLabel = 'vs previous year'
    } else if (
      resolvedMode === 'mom' ||
      (resolvedMode === 'auto' && ['this_month', 'last_month', 'latest_month'].includes(preset))
    ) {
      resolvedMode = 'mom'
      compStart = new Date(Date.UTC(curStart.getUTCFullYear(), curStart.getUTCMonth() - 1, curStart.getUTCDate()))
      // Preserve full end-of-month when full month was selected
      const curLastDay = lastDayOfMonthUtc(curEnd.getUTCFullYear(), curEnd.getUTCMonth()).getUTCDate()
      if (curStart.getUTCDate() === 1 && curEnd.getUTCDate() === curLastDay) {
        compEnd = lastDayOfMonthUtc(compStart.getUTCFullYear(), compStart.getUTCMonth())
      } else {
        compEnd = shiftMonthsUtc(curEnd, -1)
      }
      comparisonLabel = 'vs previous month'
    } else {
      resolvedMode = 'preceding'
      const spanDays = Math.max(0, Math.round((curEnd.getTime() - curStart.getTime()) / 86400000))
      compEnd = addDaysUtc(curStart, -1)
      compStart = addDaysUtc(compEnd, -spanDays)
      comparisonLabel = `vs preceding ${spanDays + 1}d (${formatIsoDate(compStart)}..${formatIsoDate(compEnd)})`
    }
  } else if (datasetMaxDate) {
    // When preset === 'all', compute calendar MoM / YoY windows anchored on datasetMaxDate for KPI comparison badges
    const anchor = parseIsoDate(datasetMaxDate)
    if (anchor) {
      const mCurStart = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1))
      const mCurEnd = lastDayOfMonthUtc(anchor.getUTCFullYear(), anchor.getUTCMonth())
      const mPrevStart = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1))
      const mPrevEnd = lastDayOfMonthUtc(mPrevStart.getUTCFullYear(), mPrevStart.getUTCMonth())

      const yCurStart = new Date(Date.UTC(anchor.getUTCFullYear(), 0, 1))
      const yCurEnd = new Date(Date.UTC(anchor.getUTCFullYear(), 11, 31))
      const yPrevStart = new Date(Date.UTC(anchor.getUTCFullYear() - 1, 0, 1))
      const yPrevEnd = new Date(Date.UTC(anchor.getUTCFullYear() - 1, 11, 31))

      return {
        preset: 'all',
        periodLabel: datasetMinDate ? `${datasetMinDate} to ${datasetMaxDate}` : 'All Available Dates',
        startDate: null,
        endDate: null,
        comparisonMode: resolvedMode,
        comparisonStartDate: null,
        comparisonEndDate: null,
        comparisonLabel: null,
        implicitMoM: {
          currentStart: formatIsoDate(mCurStart),
          currentEnd: formatIsoDate(mCurEnd),
          prevStart: formatIsoDate(mPrevStart),
          prevEnd: formatIsoDate(mPrevEnd),
          currentLabel: formatIsoDate(mCurStart).slice(0, 7),
          prevLabel: formatIsoDate(mPrevStart).slice(0, 7)
        },
        implicitYoY: {
          currentStart: formatIsoDate(yCurStart),
          currentEnd: formatIsoDate(yCurEnd),
          prevStart: formatIsoDate(yPrevStart),
          prevEnd: formatIsoDate(yPrevEnd),
          currentLabel: String(anchor.getUTCFullYear()),
          prevLabel: String(anchor.getUTCFullYear() - 1)
        }
      }
    }
  }

  return {
    preset,
    periodLabel,
    startDate: curStart ? formatIsoDate(curStart) : null,
    endDate: curEnd ? formatIsoDate(curEnd) : null,
    comparisonMode: resolvedMode,
    comparisonStartDate: compStart ? formatIsoDate(compStart) : null,
    comparisonEndDate: compEnd ? formatIsoDate(compEnd) : null,
    comparisonLabel,
    implicitMoM: null,
    implicitYoY: null
  }
}

/**
 * Calculate absolute and percentage period-over-period change cleanly.
 */
export function computePeriodDelta(currentVal, previousVal, previousRowCount, label) {
  const cur = Number(currentVal || 0)
  const prev = previousVal === null || previousVal === undefined ? null : Number(previousVal)

  if (!previousRowCount || previousRowCount === 0 || prev === null || !Number.isFinite(prev)) {
    return {
      currentValue: cur,
      previousValue: null,
      absoluteChange: null,
      percentChange: null,
      direction: 'neutral',
      status: 'no_data',
      label: 'No comparison data available'
    }
  }

  if (prev === 0) {
    return {
      currentValue: cur,
      previousValue: 0,
      absoluteChange: Number((cur - 0).toFixed(2)),
      percentChange: null,
      direction: cur > 0 ? 'up' : 'neutral',
      status: 'zero_base',
      label: 'No comparison data available (baseline was 0)'
    }
  }

  const absChange = cur - prev
  const pct = ((cur - prev) / Math.abs(prev)) * 100
  const roundedPct = Number(pct.toFixed(1))
  const sign = roundedPct > 0 ? '+' : ''
  return {
    currentValue: cur,
    previousValue: prev,
    absoluteChange: Number(absChange.toFixed(2)),
    percentChange: roundedPct,
    direction: roundedPct > 0 ? 'up' : roundedPct < 0 ? 'down' : 'neutral',
    status: 'ok',
    label: `${sign}${roundedPct}% ${label}`
  }
}

async function introspectSchemaAndSamples(target) {
  if (target.adapter?.getSchema) {
    const allowed = target.source?.selected_tables?.length > 0 ? target.source.selected_tables : null
    const schema = await target.adapter.getSchema(target.config, allowed)
    return schema?.tables || []
  }

  return []
}

function classifyTableColumns(table) {
  const cols = table.columns || []
  const samples = table.sampleRows || []

  const dateColumns = []
  const numericColumns = []
  const textColumns = []

  for (const col of cols) {
    const typeUpper = String(col.type || '').toUpperCase()
    const nameLower = String(col.name || '').toLowerCase()
    const values = samples.map((r) => r?.[col.name]).filter((v) => v !== null && v !== undefined && v !== '')

    const looksLikeDateValues =
      values.length > 0 &&
      values.slice(0, 10).filter((v) => /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim())).length >=
        Math.ceil(Math.min(values.length, 10) * 0.6)

    if (
      typeUpper.includes('DATE') ||
      typeUpper.includes('TIME') ||
      looksLikeDateValues ||
      /(^date$|_date$|_at$|created|updated|order_date|sale_date|timestamp)/.test(nameLower)
    ) {
      dateColumns.push(col.name)
      continue
    }

    const looksLikeNumValues =
      values.length > 0 &&
      values.slice(0, 10).filter((v) => typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v).trim())).length >=
        Math.ceil(Math.min(values.length, 10) * 0.7)

    if (
      typeUpper.includes('INT') ||
      typeUpper.includes('REAL') ||
      typeUpper.includes('FLOAT') ||
      typeUpper.includes('DOUBLE') ||
      typeUpper.includes('NUM') ||
      typeUpper.includes('DEC') ||
      looksLikeNumValues
    ) {
      const isIdCol = col.pk || /(^id$|_id$|^zip|^postal|^year$)/.test(nameLower)
      if (!isIdCol) numericColumns.push(col.name)
      continue
    }

    if (!col.pk && !/(^id$|_id$)/.test(nameLower)) {
      textColumns.push(col.name)
    }
  }

  // Order numeric measures so financial/quantity measures come first
  numericColumns.sort((a, b) => {
    const rank = (s) => {
      if (/revenue|sales|amount|total_amount|gmv/i.test(s)) return 0
      if (/profit|margin|income/i.test(s)) return 1
      if (/price|cost|spend|budget/i.test(s)) return 2
      if (/qty|quantity|units|count|orders/i.test(s)) return 3
      return 4
    }
    return rank(a) - rank(b)
  })

  return { dateColumns, numericColumns, textColumns }
}

function buildWhereClause({ dialect, validColSet, dateColumn, startDate, endDate, dimensions }) {
  const clauses = []
  const params = []

  const dateExpr = (colName) => {
    const qc = quoteIdent(colName, dialect)
    return sqlSubstr(sqlCastText(qc, dialect), 1, 10, dialect)
  }

  if (dateColumn && validColSet.has(dateColumn)) {
    const expr = dateExpr(dateColumn)
    if (startDate) {
      clauses.push(`${expr} >= ?`)
      params.push(startDate)
    }
    if (endDate) {
      clauses.push(`${expr} <= ?`)
      params.push(endDate)
    }
  }

  if (dimensions && typeof dimensions === 'object') {
    for (const [col, selectedValues] of Object.entries(dimensions)) {
      if (!validColSet.has(col)) continue
      const vals = Array.isArray(selectedValues)
        ? selectedValues.filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
        : []
      if (vals.length === 0) continue
      const placeholders = vals.map(() => '?').join(', ')
      clauses.push(`${sqlCastText(quoteIdent(col, dialect), dialect)} IN (${placeholders})`)
      params.push(...vals.map((v) => String(v)))
    }
  }

  const sqlWhere = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  return { sqlWhere, params, dateExpr }
}

function humanizeCol(name) {
  return String(name || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase())
}

function formatMetricKind(colName) {
  if (/revenue|sales|amount|price|cost|profit|spend|budget|income|gmv/i.test(colName || '')) return 'currency'
  if (/rate|pct|percent|margin|ratio/i.test(colName || '')) return 'percent'
  return 'number'
}

// ─── Pinned Charts CRUD ──────────────────────────────────────────────────────

router.get('/pinned-charts', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const charts = await listPinnedCharts(workspaceId, userId)
    return res.json({ success: true, charts })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.post('/pinned-charts', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const {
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
    } = req.body || {}

    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Chart title is required.' })
    }

    let validatedSql = null
    if (sqlQuery && String(sqlQuery).trim()) {
      const check = sanitizeAndValidateSelectSql(sqlQuery, 200)
      if (!check.valid) {
        return res.status(400).json({ error: check.error || 'Pinned chart SQL must be read-only SELECT.' })
      }
      validatedSql = check.sql
    }

    const result = await createPinnedChart({
      workspaceId,
      userId,
      datasetKey,
      connectionId,
      title: String(title).trim(),
      chartType: String(chartType || 'bar').toLowerCase(),
      xKey,
      series: Array.isArray(series) ? series : [],
      aggregation,
      sqlQuery: validatedSql,
      filters,
      data: Array.isArray(data) ? data : []
    })

    return res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      ...result
    })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.patch('/pinned-charts/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const { title, chartType, filters, sortOrder } = req.body || {}
    const updated = await updatePinnedChart(workspaceId, req.params.id, {
      title,
      chartType,
      filters,
      sortOrder
    })
    if (!updated) {
      return res.status(404).json({ error: 'Pinned chart not found.' })
    }
    return res.json({ success: true, chart: updated })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.post('/pinned-charts/reorder', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const { orderedIds = [] } = req.body || {}
    if (!Array.isArray(orderedIds)) {
      return res.status(400).json({ error: 'orderedIds array is required.' })
    }
    const charts = await reorderPinnedCharts(workspaceId, orderedIds)
    return res.json({ success: true, charts })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.post('/pinned-charts/:id/refresh', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const chart = await getPinnedChart(workspaceId, req.params.id)
    if (!chart) {
      return res.status(404).json({ error: 'Pinned chart not found.' })
    }

    if (!chart.sqlQuery) {
      return res.json({ success: true, chart, note: 'Static snapshot chart has no backing SQL query.' })
    }

    const target = await resolveExecutionTarget({
      workspaceId,
      userId,
      connectionId: req.body?.connectionId || chart.connectionId,
      dbConfig: req.body?.dbConfig || null
    })

    const freshRows = await executeReadOnlyForTarget(target, chart.sqlQuery, [], 100)
    const updated = await updatePinnedChart(workspaceId, chart.id, {
      data: freshRows
    })
    return res.json({ success: true, chart: updated })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to refresh pinned chart.' })
  }
})

router.delete('/pinned-charts/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const deleted = await deletePinnedChart(workspaceId, req.params.id)
    if (!deleted) {
      return res.status(404).json({ error: 'Pinned chart not found.' })
    }
    return res.json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

// ─── Filtered Dashboard Query + MoM / YoY Engine ─────────────────────────────

router.get('/dashboard/preferences', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const filters = await getDashboardPreferences(workspaceId, userId)
    return res.json({ success: true, filters })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.post('/dashboard/query', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const {
    tableName = null,
    sourceId = null,
    sourceIds = [],
    connectionId = null,
    dbConfig = null,
    filters = {}
  } = req.body || {}

  try {
    let effectiveSourceId = sourceId
    if (Array.isArray(sourceIds) && sourceIds.length > 1) {
      const loaded = []
      for (const sid of sourceIds) {
        const s = await getBusinessSource(workspaceId, sid, userId, false)
        if (s) loaded.push(s)
      }
      const compat = validateMultiSourceSelection(loaded)
      if (!compat.compatible) {
        return res.status(400).json({ error: compat.warning })
      }
      effectiveSourceId = effectiveSourceId || sourceIds[0]
    } else if (!effectiveSourceId && Array.isArray(sourceIds) && sourceIds.length === 1) {
      effectiveSourceId = sourceIds[0]
    }

    const target = await resolveExecutionTarget({ workspaceId, userId, sourceId: effectiveSourceId, connectionId, dbConfig })
    const dialect = target.dialect || 'SQLite'
    const tables = await introspectSchemaAndSamples(target)

    if (tables.length === 0) {
      const pinned = await listPinnedCharts(workspaceId, userId)
      return res.json({
        success: true,
        emptyDatabase: true,
        tables: [],
        activeTable: null,
        schemaMeta: { dateColumns: [], filterDimensions: [], numericColumns: [] },
        kpis: [],
        charts: [],
        pinnedCharts: pinned,
        lastRefreshedAt: new Date().toISOString()
      })
    }

    // Choose richest fact table (or user-specified tableName)
    let activeTable = tableName ? tables.find((t) => t.name === tableName) : null
    if (!activeTable) {
      activeTable = [...tables]
        .map((t) => {
          const info = classifyTableColumns(t)
          const score =
            info.numericColumns.length * 4 +
            info.dateColumns.length * 3 +
            info.textColumns.length * 2 +
            Math.min(5, (t.records || 0) / 10)
          return { t, score }
        })
        .sort((a, b) => b.score - a.score)[0].t
    }

    const { dateColumns, numericColumns, textColumns } = classifyTableColumns(activeTable)
    const validColSet = new Set((activeTable.columns || []).map((c) => c.name))

    // Select active date column (respect user selection if valid)
    const selectedDateColumn =
      filters.dateColumn && validColSet.has(filters.dateColumn)
        ? filters.dateColumn
        : dateColumns[0] || null

    // Discover dataset min/max date bounds directly from DB
    let datasetBounds = { minDate: null, maxDate: null }
    if (selectedDateColumn) {
      const boundsExpr = sqlSubstr(sqlCastText(quoteIdent(selectedDateColumn, dialect), dialect), 1, 10, dialect)
      try {
        const bRows = await executeReadOnlyForTarget(
          target,
          `SELECT MIN(${boundsExpr}) AS min_d, MAX(${boundsExpr}) AS max_d FROM ${quoteIdent(activeTable.name, dialect)} WHERE ${quoteIdent(selectedDateColumn, dialect)} IS NOT NULL`,
          [],
          1
        )
        datasetBounds = {
          minDate: bRows?.[0]?.min_d || null,
          maxDate: bRows?.[0]?.max_d || null
        }
      } catch {}
    }

    // Dynamically discover categorical filter options from the actual database
    const filterDimensions = []
    for (const colName of textColumns.slice(0, 6)) {
      try {
        const qCol = quoteIdent(colName, dialect)
        const valCast = sqlCastText(qCol, dialect)
        const dRows = await executeReadOnlyForTarget(
          target,
          `SELECT DISTINCT ${valCast} AS val FROM ${quoteIdent(activeTable.name, dialect)} WHERE ${qCol} IS NOT NULL AND TRIM(${valCast}) != '' ORDER BY val ASC LIMIT 45`,
          [],
          45
        )
        const values = dRows.map((r) => r.val).filter(Boolean)
        if (values.length >= 2 && values.length <= 40) {
          filterDimensions.push({
            column: colName,
            label: humanizeCol(colName),
            values
          })
        }
      } catch {}
    }

    // Resolve date ranges & comparison ranges
    const preset = filters.preset || 'all'
    const comparisonMode = filters.comparisonMode || 'auto'
    const rangeInfo = resolveDateRanges({
      preset,
      startDate: filters.startDate,
      endDate: filters.endDate,
      comparisonMode,
      datasetMinDate: datasetBounds.minDate,
      datasetMaxDate: datasetBounds.maxDate
    })

    const dimensionsFilter = filters.dimensions || {}

    // Persist preferences cleanly per workspace/user
    await saveDashboardPreferences(workspaceId, userId, {
      tableName: activeTable.name,
      dateColumn: selectedDateColumn,
      preset,
      startDate: filters.startDate || null,
      endDate: filters.endDate || null,
      comparisonMode,
      dimensions: dimensionsFilter
    })

    // Build main WHERE clause
    const { sqlWhere, params } = buildWhereClause({
      dialect,
      validColSet,
      dateColumn: selectedDateColumn,
      startDate: rangeInfo.startDate,
      endDate: rangeInfo.endDate,
      dimensions: dimensionsFilter
    })

    const primaryMeasure = numericColumns[0] || null
    const secondaryMeasure = numericColumns[1] || null

    const aggSelect = [
      `COUNT(*) AS row_count`,
      primaryMeasure ? `COALESCE(SUM(${quoteIdent(primaryMeasure, dialect)}), 0) AS primary_sum` : null,
      secondaryMeasure ? `COALESCE(SUM(${quoteIdent(secondaryMeasure, dialect)}), 0) AS secondary_sum` : null
    ]
      .filter(Boolean)
      .join(', ')

    const curAggRows = await executeReadOnlyForTarget(
      target,
      `SELECT ${aggSelect} FROM ${quoteIdent(activeTable.name, dialect)} ${sqlWhere}`,
      params,
      1
    )
    const curAgg = curAggRows?.[0] || { row_count: 0, primary_sum: 0, secondary_sum: 0 }
    const curCount = Number(curAgg.row_count || 0)
    const curPrimarySum = Number(curAgg.primary_sum || 0)
    const curSecondarySum = Number(curAgg.secondary_sum || 0)
    const curAvg = curCount > 0 && primaryMeasure ? Number((curPrimarySum / curCount).toFixed(2)) : 0

    // Helper to query KPI totals for any comparison window while keeping categorical filters
    const queryWindowTotals = async (winStart, winEnd) => {
      if (!selectedDateColumn || !winStart || !winEnd) return null
      const compClause = buildWhereClause({
        dialect,
        validColSet,
        dateColumn: selectedDateColumn,
        startDate: winStart,
        endDate: winEnd,
        dimensions: dimensionsFilter
      })
      const pRows = await executeReadOnlyForTarget(
        target,
        `SELECT ${aggSelect} FROM ${quoteIdent(activeTable.name, dialect)} ${compClause.sqlWhere}`,
        compClause.params,
        1
      )
      const p = pRows?.[0] || { row_count: 0, primary_sum: 0, secondary_sum: 0 }
      const pCount = Number(p.row_count || 0)
      const pPrimary = Number(p.primary_sum || 0)
      const pSecondary = Number(p.secondary_sum || 0)
      return {
        rowCount: pCount,
        primarySum: pPrimary,
        secondarySum: pSecondary,
        avg: pCount > 0 && primaryMeasure ? Number((pPrimary / pCount).toFixed(2)) : 0
      }
    }

    // Query Comparison Period(s)
    let momWindow = null
    let yoyWindow = null
    let activeCompWindow = null

    if (rangeInfo.startDate && rangeInfo.endDate && rangeInfo.comparisonStartDate) {
      activeCompWindow = await queryWindowTotals(rangeInfo.comparisonStartDate, rangeInfo.comparisonEndDate)
    } else if (rangeInfo.implicitMoM) {
      const momCur = await queryWindowTotals(rangeInfo.implicitMoM.currentStart, rangeInfo.implicitMoM.currentEnd)
      const momPrev = await queryWindowTotals(rangeInfo.implicitMoM.prevStart, rangeInfo.implicitMoM.prevEnd)
      momWindow = { momCur, momPrev, meta: rangeInfo.implicitMoM }

      const yoyCur = await queryWindowTotals(rangeInfo.implicitYoY.currentStart, rangeInfo.implicitYoY.currentEnd)
      const yoyPrev = await queryWindowTotals(rangeInfo.implicitYoY.prevStart, rangeInfo.implicitYoY.prevEnd)
      yoyWindow = { yoyCur, yoyPrev, meta: rangeInfo.implicitYoY }
    }

    // Build KPI cards with MoM / YoY comparison deltas
    const kpis = []
    const buildComparisons = (curFilteredVal, extractor) => {
      const result = { primaryComparison: null, momComparison: null, yoyComparison: null }
      if (activeCompWindow) {
        result.primaryComparison = computePeriodDelta(
          curFilteredVal,
          extractor(activeCompWindow),
          activeCompWindow.rowCount,
          rangeInfo.comparisonLabel
        )
      }
      if (momWindow?.momCur) {
        result.momComparison = computePeriodDelta(
          extractor(momWindow.momCur),
          extractor(momWindow.momPrev),
          momWindow.momPrev?.rowCount || 0,
          `MoM (${momWindow.meta.currentLabel} vs ${momWindow.meta.prevLabel})`
        )
      }
      if (yoyWindow?.yoyCur) {
        result.yoyComparison = computePeriodDelta(
          extractor(yoyWindow.yoyCur),
          extractor(yoyWindow.yoyPrev),
          yoyWindow.yoyPrev?.rowCount || 0,
          `YoY (${yoyWindow.meta.currentLabel} vs ${yoyWindow.meta.prevLabel})`
        )
      }
      return result
    }

    if (primaryMeasure) {
      const cmp = buildComparisons(curPrimarySum, (w) => w.primarySum)
      kpis.push({
        id: `kpi_${primaryMeasure}`,
        label: `Total ${humanizeCol(primaryMeasure)}`,
        value: Number(curPrimarySum.toFixed(2)),
        format: formatMetricKind(primaryMeasure),
        ...cmp
      })
    }

    {
      const cmp = buildComparisons(curCount, (w) => w.rowCount)
      kpis.push({
        id: 'kpi_record_count',
        label: `Total ${humanizeCol(activeTable.name)}`,
        value: curCount,
        format: 'number',
        ...cmp
      })
    }

    if (primaryMeasure) {
      const cmp = buildComparisons(curAvg, (w) => w.avg)
      kpis.push({
        id: `kpi_avg_${primaryMeasure}`,
        label: `Avg ${humanizeCol(primaryMeasure)} per Record`,
        value: curAvg,
        format: formatMetricKind(primaryMeasure),
        ...cmp
      })
    }

    if (secondaryMeasure) {
      const cmp = buildComparisons(curSecondarySum, (w) => w.secondarySum)
      kpis.push({
        id: `kpi_${secondaryMeasure}`,
        label: `Total ${humanizeCol(secondaryMeasure)}`,
        value: Number(curSecondarySum.toFixed(2)),
        format: formatMetricKind(secondaryMeasure),
        ...cmp
      })
    }

    // Build DB-side filtered Charts dynamically from real schema
    const charts = []

    // Chart 1: Time Trend (Line) if date column + measure exist
    if (selectedDateColumn) {
      const monthExpr = sqlSubstr(sqlCastText(quoteIdent(selectedDateColumn, dialect), dialect), 1, 7, dialect)
      const metricExpr = primaryMeasure
        ? `ROUND(SUM(${quoteIdent(primaryMeasure, dialect)}), 2) AS ${quoteIdent(primaryMeasure, dialect)}, COUNT(*) AS records`
        : `COUNT(*) AS records`
      const trendWhere = sqlWhere
        ? `${sqlWhere} AND ${quoteIdent(selectedDateColumn, dialect)} IS NOT NULL`
        : `WHERE ${quoteIdent(selectedDateColumn, dialect)} IS NOT NULL`

      const trendRows = await executeReadOnlyForTarget(
        target,
        `SELECT ${monthExpr} AS period, ${metricExpr} FROM ${quoteIdent(activeTable.name, dialect)} ${trendWhere} GROUP BY period ORDER BY period ASC LIMIT 36`,
        params,
        36
      )

      const yKey = primaryMeasure || 'records'
      charts.push({
        id: 'chart_time_trend',
        title: `${primaryMeasure ? humanizeCol(primaryMeasure) : 'Activity'} Trend Over Time`,
        type: 'line',
        xKey: 'period',
        series: [
          {
            dataKey: yKey,
            label: humanizeCol(yKey)
          },
          ...(secondaryMeasure ? [] : [{ dataKey: 'records', label: 'Records' }]).slice(0, primaryMeasure ? 0 : 1)
        ],
        valueFormat: formatMetricKind(yKey),
        data: trendRows
      })
    }

    // Chart 2 & 3: Categorical breakdowns from discovered dimensions (or textColumns)
    const chartDims = filterDimensions.length > 0
      ? filterDimensions.map((d) => d.column)
      : textColumns.slice(0, 3)

    for (let idx = 0; idx < Math.min(3, chartDims.length); idx++) {
      const dimCol = chartDims[idx]
      const qDim = quoteIdent(dimCol, dialect)
      const yKey = primaryMeasure || 'record_count'
      const selectMetric = primaryMeasure
        ? `ROUND(SUM(${quoteIdent(primaryMeasure, dialect)}), 2) AS ${quoteIdent(primaryMeasure, dialect)}, COUNT(*) AS record_count`
        : `COUNT(*) AS record_count`
      const dimWhere = sqlWhere
        ? `${sqlWhere} AND ${qDim} IS NOT NULL`
        : `WHERE ${qDim} IS NOT NULL`

      const rows = await executeReadOnlyForTarget(
        target,
        `SELECT ${sqlCastText(qDim, dialect)} AS ${qDim}, ${selectMetric} FROM ${quoteIdent(activeTable.name, dialect)} ${dimWhere} GROUP BY ${qDim} ORDER BY ${quoteIdent(yKey, dialect)} DESC LIMIT 12`,
        params,
        12
      )

      const series = [{ dataKey: yKey, label: humanizeCol(yKey) }]
      if (idx === 2 && secondaryMeasure) {
        series.push({ dataKey: secondaryMeasure, label: humanizeCol(secondaryMeasure) })
      }

      charts.push({
        id: `chart_dim_${dimCol}`,
        title: `${humanizeCol(yKey)} by ${humanizeCol(dimCol)}`,
        type: idx === 1 && rows.length <= 7 ? 'pie' : 'bar',
        xKey: dimCol,
        series,
        valueFormat: formatMetricKind(yKey),
        data: rows
      })
    }

    // Load & refresh persisted pinned charts (applying global filters safely when matching columns exist)
    const rawPinned = await listPinnedCharts(workspaceId, userId)
    const pinnedCharts = []
    for (const pin of rawPinned) {
      if (!pin.sqlQuery) {
        pinnedCharts.push({ ...pin, filtersApplied: false })
        continue
      }

      try {
        // Attempt to apply matching dimension/date filters via subquery wrapping if columns appear in pin output or table
        const freshRows = await executeReadOnlyForTarget(target, pin.sqlQuery, [], 100)
        const outCols = new Set(Object.keys(freshRows?.[0] || {}))

        // Filter rows deterministically on dimensions projected by the pinned chart query
        const activeDimEntries = Object.entries(dimensionsFilter).filter(
          ([col, vals]) => Array.isArray(vals) && vals.length > 0 && outCols.has(col)
        )

        if (activeDimEntries.length > 0 && target.kind === 'workspace_sqlite') {
          const check = sanitizeAndValidateSelectSql(pin.sqlQuery, 200)
          const subSql = check.sql.replace(/\s+LIMIT\s+\d+\s*$/i, '')
          const pClauses = []
          const pParams = []
          for (const [col, vals] of activeDimEntries) {
            pClauses.push(`CAST(${quoteIdent(col)} AS TEXT) IN (${vals.map(() => '?').join(', ')})`)
            pParams.push(...vals.map(String))
          }
          const filteredRows = await executeReadOnlyForTarget(
            target,
            `SELECT * FROM (${subSql}) AS _pinned WHERE ${pClauses.join(' AND ')} LIMIT 100`,
            pParams,
            100
          )
          pinnedCharts.push({ ...pin, data: filteredRows, filtersApplied: true })
        } else {
          pinnedCharts.push({ ...pin, data: freshRows, filtersApplied: false })
        }
      } catch {
        pinnedCharts.push({ ...pin, filtersApplied: false })
      }
    }

    return res.json({
      success: true,
      emptyDatabase: false,
      source: {
        kind: target.kind,
        sourceId: target.source?.sourceId || effectiveSourceId || null,
        sourceName: target.source?.sourceName || target.connection?.name || null,
        dialect: target.dialect,
        connectionId: target.connection?.id || connectionId || null,
        connectionName: target.connection?.name || null
      },
      tables: tables.map((t) => ({ name: t.name, records: t.records })),
      activeTable: activeTable.name,
      schemaMeta: {
        dateColumns,
        selectedDateColumn,
        numericColumns,
        filterDimensions,
        datasetBounds
      },
      resolvedFilters: {
        preset,
        periodLabel: rangeInfo.periodLabel,
        startDate: rangeInfo.startDate,
        endDate: rangeInfo.endDate,
        comparisonMode: rangeInfo.comparisonMode,
        comparisonLabel: rangeInfo.comparisonLabel,
        comparisonStartDate: rangeInfo.comparisonStartDate,
        comparisonEndDate: rangeInfo.comparisonEndDate,
        dateColumn: selectedDateColumn,
        dimensions: dimensionsFilter
      },
      kpis,
      charts,
      pinnedCharts,
      lastRefreshedAt: new Date().toISOString()
    })
  } catch (err) {
    console.error('Business dashboard query error:', err)
    return res.status(500).json({ error: err.message || 'Failed to execute dashboard query.' })
  }
})

// ─── Export Audit Log ─────────────────────────────────────────────────────────

router.post('/exports/log', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { exportType, targetName, filters } = req.body || {}
    const entry = await logExportEvent({
      workspaceId,
      userId,
      exportType: String(exportType || 'pdf'),
      targetName: String(targetName || 'dashboard_report'),
      filters: filters || {}
    })
    return res.json({ success: true, ...entry })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

export default router
