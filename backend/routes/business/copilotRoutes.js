import express from 'express'
import axios from 'axios'

import { dbAll } from '../../config/database.js'
import { sanitizeAndValidateSelectSql } from '../../lib/sqlSafety.js'
import { getAiForwardHeaders, getLLMClient } from '../../services/llmService.js'
import { getActorScope, getBusinessSource, listGlossaryMetrics } from './businessDb.js'
import { resolveExecutionTarget, executeReadOnlyForTarget } from './connectors/connectorRegistry.js'
import { validateMultiSourceSelection } from './analysisEngine.js'
import { retrieveBusinessRagChunks } from './businessRagEngine.js'
import { resolveBusinessExecutionContext } from './federatedQueryEngine.js'
import { computeFinancialHealth } from './financialHealthEngine.js'
import { computeRootCauseAnalysis } from './rootCauseEngine.js'
import { scanBusinessAnomalies } from './anomalyEngine.js'
import { computeCustomerIntelligence } from './customerIntelEngine.js'
import { computeOperationsEfficiency } from './operationsEngine.js'
import { detectBusinessOpportunities } from './opportunityEngine.js'
import { generatePrescriptivePlan } from './prescriptiveEngine.js'
import { loadWhatIfWorkspaceData, parseWhatIfPrompt, runFullWhatIfSimulation } from './whatIfEngine.js'
import { computeTimeSeriesForecast } from './forecastEngine.js'
import { pickTableForDomain } from './semanticModelEngine.js'

const router = express.Router()
const AI_LAYER_URL = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'

function quoteIdent(name) {
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function normalizeSqlResponseText(raw) {
  let cleaned = String(raw || '').trim()
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) cleaned = fence[1].trim()
  return cleaned
}

function tryParseJsonObject(text) {
  const cleaned = normalizeSqlResponseText(text)
  try {
    return JSON.parse(cleaned)
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/)
    if (m) {
      try {
        return JSON.parse(m[0])
      } catch {}
    }
    return null
  }
}

function normalizeTableShape(t) {
  if (!t || typeof t !== 'object') return null
  const name = t.name || t.tableName
  if (!name) return null
  const rawCols = Array.isArray(t.columns) ? t.columns : []
  const columns = rawCols
    .map((c) => (typeof c === 'string' ? { name: c, type: 'TEXT' } : c))
    .filter((c) => c && c.name)
  return {
    ...t,
    name,
    records: t.records ?? t.rowCount ?? (Array.isArray(t.sampleRows) ? t.sampleRows.length : 0),
    columns,
    sampleRows: Array.isArray(t.sampleRows) ? t.sampleRows : []
  }
}

async function inspectTargetTables(target, schemaContext = null, preloadedTables = null) {
  if (Array.isArray(preloadedTables) && preloadedTables.length > 0) {
    return preloadedTables.map(normalizeTableShape).filter(Boolean)
  }
  if (target.adapter?.getSchema) {
    try {
      const allowed = target.source?.selected_tables?.length > 0 ? target.source.selected_tables : null
      const discovered = await target.adapter.getSchema(target.config, allowed)
      if (discovered?.tables?.length > 0) {
        return discovered.tables.map(normalizeTableShape).filter(Boolean)
      }
    } catch {}
  }

  return Array.isArray(schemaContext?.tables)
    ? schemaContext.tables.map(normalizeTableShape).filter(Boolean)
    : []
}

function buildCompactSchemaPrompt(tables, ragChunks, relationships = [], glossaryMetrics = []) {
  const parts = []
  if (Array.isArray(tables) && tables.length > 0) {
    parts.push('LIVE DATABASE TABLES & COLUMNS:')
    for (const t of tables.slice(0, 20)) {
      const colDesc = (t.columns || [])
        .map((c) => {
          const flags = [c.type || 'TEXT']
          if (c.pk) flags.push('PK')
          if (c.fk) flags.push('FK')
          return `${c.name} (${flags.join(', ')})`
        })
        .join(', ')
      const tag = t.domainTag ? ` [${t.domainTag}]` : ''
      parts.push(`- ${t.name}${tag} [${t.records ?? '?'} rows]: ${colDesc}`)
      if (Array.isArray(t.sampleRows) && t.sampleRows.length > 0) {
        const sampleStr = JSON.stringify(t.sampleRows.slice(0, 3)).slice(0, 380)
        parts.push(`  Sample rows: ${sampleStr}`)
      }
    }
  }
  if (Array.isArray(glossaryMetrics) && glossaryMetrics.length > 0) {
    parts.push('\nCANONICAL WORKSPACE KPI GLOSSARY (PREFER THESE EXACT SQL FORMULAS):')
    for (const g of glossaryMetrics.slice(0, 20)) {
      const badge = g.verified_flag ? 'VERIFIED' : 'DRAFT'
      parts.push(`- ${g.metric_name} [${badge}, ${g.owner_department || 'Executive'}]: ${g.sql_expression}${g.description ? ` — ${g.description}` : ''}`)
    }
  }
  if (Array.isArray(relationships) && relationships.length > 0) {
    parts.push('\nDISCOVERED TABLE RELATIONSHIPS (SAFE JOINS):')
    for (const r of relationships.slice(0, 15)) {
      parts.push(`- ${r.from_table}.${r.from_column} -> ${r.to_table}.${r.to_column} (confidence ${Math.round((r.confidence || 0.85) * 100)}%)`)
    }
  }
  if (Array.isArray(ragChunks) && ragChunks.length > 0) {
    parts.push('\nRETRIEVED KNOWLEDGE & DATA CONTEXT:')
    for (const ch of ragChunks.slice(0, 8)) {
      const label = ch.chunkType ? `[${ch.chunkType}] ${ch.title || 'Context'}` : (ch.title || 'Context')
      parts.push(`- ${label}: ${String(ch.content || '').slice(0, 550)}`)
    }
  }
  return parts.join('\n') || 'No tables found in active workspace.'
}

function classifyColumnValueType(rows, key) {
  let numHits = 0
  let dateHits = 0
  let checked = 0
  for (const r of rows.slice(0, 30)) {
    const v = r?.[key]
    if (v === null || v === undefined || v === '') continue
    checked++
    if (typeof v === 'number' && Number.isFinite(v)) {
      numHits++
    } else if (typeof v === 'string') {
      const trimmed = v.trim()
      if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
        numHits++
      } else if (
        /^\d{4}-\d{2}(-\d{2})?/.test(trimmed) ||
        /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{2,4}/i.test(trimmed)
      ) {
        dateHits++
      }
    }
  }
  if (checked === 0) return 'string'
  if (numHits / checked >= 0.8) return 'number'
  if (dateHits / checked >= 0.7 || /date|month|year|quarter|week|day|time/i.test(key)) return 'date'
  return 'string'
}

function isTimeLikeName(name) {
  return /(date|month|year|quarter|week|day|period|time)/i.test(String(name || ''))
}

function isPartToWholeQuestion(query) {
  return /\b(share|proportion|percentage|breakdown|split|composition|ratio|pie|donut)\b/i.test(String(query || ''))
}

function isTableRequested(query) {
  return /\b(list all|show rows|raw data|table|records|transactions|invoices|details of)\b/i.test(String(query || ''))
}

function normalizeRowsNumericValues(rows, numericKeys) {
  const numSet = new Set(numericKeys)
  return rows.map((row) => {
    const copy = {}
    for (const [k, v] of Object.entries(row || {})) {
      if (numSet.has(k) && v !== null && v !== undefined && v !== '') {
        const n = Number(v)
        copy[k] = Number.isFinite(n) ? Number(n.toFixed(2)) : v
      } else {
        copy[k] = v
      }
    }
    return copy
  })
}

function isIdOrKeyCol(name) {
  return /^(id|.*_id|pk|sku|zip|postal_code)$/i.test(String(name || '').trim())
}

function inferSeriesValueFormat(colName) {
  const s = String(colName || '')
  if (/(rate|pct|percent|margin|share|ratio)/i.test(s)) return 'percent'
  if (/(revenue|sales|amount|price|cost|profit|spend|budget|income|gmv|arr|mrr|salary|wage|fee|expense|refund|discount|clv|ltv|aov|total_val|order_val|monetary)/i.test(s)) {
    return 'currency'
  }
  return 'number'
}

function isChronologicalOrdered(values) {
  if (!Array.isArray(values) || values.length < 2) return true
  const strs = values.map((v) => String(v ?? '').trim())
  let asc = true
  let desc = true
  for (let i = 1; i < strs.length; i++) {
    if (strs[i] < strs[i - 1]) asc = false
    if (strs[i] > strs[i - 1]) desc = false
  }
  return asc || desc
}

function isChronologicalDescending(values) {
  if (!Array.isArray(values) || values.length < 2) return false
  const strs = values.map((v) => String(v ?? '').trim())
  for (let i = 1; i < strs.length; i++) {
    if (strs[i] > strs[i - 1]) return false
  }
  return strs[0] > strs[strs.length - 1]
}

/**
 * Validate and auto-select the best visualization for real SQL output rows.
 */
export function selectAndValidateVisualization({ query, rows, aiPlan, defaultTitle, sql = '', defaultCurrencySymbol = '$' }) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { visualization: null, table: null }
  }

  const columns = Object.keys(rows[0] || {})
  if (columns.length === 0) {
    return { visualization: null, table: null }
  }

  const resolveCol = (target) => {
    if (!target) return null
    const norm = String(target).trim().toLowerCase()
    return columns.find((c) => c.toLowerCase() === norm) || null
  }

  const colMeta = columns.map((name) => ({
    name,
    kind: classifyColumnValueType(rows, name)
  }))

  const numericCols = colMeta.filter((c) => c.kind === 'number').map((c) => c.name)
  const chartableNumericCols = numericCols.filter((c) => !isIdOrKeyCol(c))
  const dateCols = colMeta.filter((c) => c.kind === 'date').map((c) => c.name)
  const categoryCols = colMeta.filter((c) => c.kind === 'string').map((c) => c.name)

  const tablePayload = {
    columns,
    rows: rows.slice(0, 200)
  }

  // Scalar 1x1 answer -> no forced chart
  if (rows.length === 1 && columns.length === 1) {
    return { visualization: null, table: tablePayload }
  }

  const qLower = String(query || '').toLowerCase()
  const wantsChartExplicitly = /\b(chart|plot|graph|visualiz|bar\s*chart|line\s*chart|pie\s*chart|donut|area\s*chart|histogram|diagram)\b/i.test(qLower)
  const isAdvisoryOrWhatIf = /\b(what\s+if|suppose|if\s+i\s+(?:add|give|offer|apply|run|make|made|increase|raise|cut|reduce|drop)|scheme|bogo|buy\s*\d+\s*get\s*\d+|footfall|how\s+can\s+i|how\s+do\s+i|should\s+i|explain|meaning|definition|hello|hi|hey)\b/i.test(qLower)
  const isNaturalChartQuery = /\b(by\s+[a-z0-9_]+|trend|monthly|weekly|yearly|over\s+time|breakdown|distribution|compare|comparison|top\s+\d+|bottom\s+\d+|share|proportion|per\s+[a-z0-9_]+)\b/i.test(qLower)
  const aiRecommendedType = String(aiPlan?.recommendedChartType || '').toLowerCase()

  if (!wantsChartExplicitly) {
    if (aiRecommendedType === 'none' || isAdvisoryOrWhatIf) {
      return { visualization: null, table: tablePayload }
    }
    if (!['bar', 'line', 'area', 'pie', 'table'].includes(aiRecommendedType) && !isNaturalChartQuery) {
      return { visualization: null, table: tablePayload }
    }
  }

  // Explicitly tabular or no chartable non-ID numeric metrics
  if (isTableRequested(query) || chartableNumericCols.length === 0) {
    return {
      visualization: {
        type: 'table',
        title: aiPlan?.chartTitle || defaultTitle || 'Query Results',
        columns,
        data: rows.slice(0, 100)
      },
      table: tablePayload
    }
  }

  // Determine X axis (case-insensitive match on aiPlan.xKey, excluding numeric metric columns when category/date exists)
  let xKey = resolveCol(aiPlan?.xKey)
  if (!xKey) {
    xKey =
      dateCols[0] ||
      categoryCols[0] ||
      columns.find((c) => !chartableNumericCols.includes(c)) ||
      columns[0]
  }

  // Determine Y series (case-insensitive, non-ID preferred)
  let yKeys = Array.isArray(aiPlan?.seriesKeys)
    ? aiPlan.seriesKeys.map(resolveCol).filter((k) => k && k !== xKey && chartableNumericCols.includes(k))
    : []
  yKeys = [...new Set(yKeys)]
  if (yKeys.length === 0) {
    yKeys = chartableNumericCols.filter((c) => c !== xKey).slice(0, 3)
  }
  if (yKeys.length === 0) {
    yKeys = [chartableNumericCols[0]]
  }

  // Handle multi-dimensional categorical results (e.g. region + category + revenue)
  // so duplicate X-axis ticks don't render ambiguous overlapping bars.
  let workingRows = rows.slice(0, 100)
  let workingXKey = xKey
  let workingYKeys = yKeys

  const extraGroupCols = categoryCols.filter((c) => c !== xKey && !yKeys.includes(c))
  const uniqueXCount = new Set(workingRows.map((r) => String(r?.[xKey] ?? ''))).size
  if (uniqueXCount < workingRows.length && extraGroupCols.length > 0 && !dateCols.includes(xKey)) {
    const groupCol = extraGroupCols[0]
    const distinctGroups = [...new Set(workingRows.map((r) => String(r?.[groupCol] ?? 'Other')))]
    if (distinctGroups.length >= 2 && distinctGroups.length <= 6 && yKeys.length === 1) {
      const metricKey = yKeys[0]
      const pivotedMap = new Map()
      for (const r of workingRows) {
        const xv = String(r?.[xKey] ?? 'Unknown')
        const gv = String(r?.[groupCol] ?? 'Other')
        if (!pivotedMap.has(xv)) {
          const base = { [xKey]: xv }
          for (const g of distinctGroups) base[g] = 0
          pivotedMap.set(xv, base)
        }
        const n = Number(r?.[metricKey])
        pivotedMap.get(xv)[gv] = Number.isFinite(n) ? Number(n.toFixed(2)) : 0
      }
      workingRows = Array.from(pivotedMap.values())
      workingYKeys = distinctGroups
    } else if (workingRows.length <= 25) {
      workingRows = workingRows.map((r) => ({
        ...r,
        _group_label: `${r?.[xKey] ?? 'N/A'} (${r?.[groupCol] ?? 'N/A'})`
      }))
      workingXKey = '_group_label'
    } else {
      return {
        visualization: {
          type: 'table',
          title: aiPlan?.chartTitle || defaultTitle || 'Query Results',
          columns,
          data: workingRows
        },
        table: tablePayload
      }
    }
  }

  // Determine compatible chart type (backend validation overrides invalid suggestions)
  let chartType = String(aiPlan?.recommendedChartType || '').toLowerCase()
  const isTimeSeries = dateCols.includes(workingXKey) || isTimeLikeName(workingXKey)
  const isRankedTopQuery = /\b(top|bottom|highest|lowest|best|worst)\s*\d*\b/i.test(String(query || ''))

  if (!['bar', 'line', 'area', 'pie', 'table'].includes(chartType)) {
    chartType = ''
  }

  const timeValues = workingRows.map((r) => r?.[workingXKey])
  const timeIsOrdered = isTimeSeries && isChronologicalOrdered(timeValues)

  if (workingRows.length === 1) {
    chartType = 'bar'
  } else if (isTimeSeries && workingYKeys.length >= 1) {
    if (isRankedTopQuery && !timeIsOrdered) {
      chartType = 'bar'
    } else if (chartType !== 'bar' && chartType !== 'area') {
      chartType = 'line'
    }
    if ((chartType === 'line' || chartType === 'area') && isChronologicalDescending(timeValues)) {
      workingRows = [...workingRows].reverse()
    }
  } else if (
    chartType === 'pie' &&
    (workingRows.length > 8 ||
      workingYKeys.length > 1 ||
      isTimeSeries ||
      workingRows.some((r) => Number(r?.[workingYKeys[0]]) < 0))
  ) {
    chartType = 'bar'
  } else if (!chartType) {
    if (
      isPartToWholeQuestion(query) &&
      workingRows.length <= 7 &&
      workingYKeys.length === 1 &&
      !isTimeSeries &&
      !workingRows.some((r) => Number(r?.[workingYKeys[0]]) < 0)
    ) {
      chartType = 'pie'
    } else {
      chartType = 'bar'
    }
  }

  const normalizedData =
    workingYKeys === yKeys ? normalizeRowsNumericValues(workingRows, workingYKeys) : workingRows

  const primaryFormat =
    workingYKeys.length === 1
      ? inferSeriesValueFormat(workingYKeys[0])
      : inferSeriesValueFormat(yKeys[0])

  const currencyContext = [...columns, ...workingYKeys, String(sql || '')].join(' ')
  const currencySymbol = /(_inr|\binr\b|rupee|₹)/i.test(currencyContext)
    ? '₹'
    : /(_eur|\beur\b|€)/i.test(currencyContext)
      ? '€'
      : /(_gbp|\bgbp\b|£)/i.test(currencyContext)
        ? '£'
        : (defaultCurrencySymbol || '$')

  const visualization = {
    type: chartType,
    title: aiPlan?.chartTitle || defaultTitle || `${yKeys.join(', ')} by ${xKey}`,
    xKey: workingXKey,
    series: workingYKeys.map((k) => {
      const fmt = workingYKeys === yKeys ? inferSeriesValueFormat(k) : primaryFormat
      return {
        dataKey: k,
        label: k.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()),
        valueFormat: fmt
      }
    }),
    data: normalizedData,
    valueFormat: primaryFormat,
    currencySymbol
  }

  return { visualization, table: tablePayload }
}

/**
 * Deterministic fallback SQL generator if LLM is unavailable or returns invalid JSON.
 */
function buildHeuristicSql(query, tables) {
  if (!Array.isArray(tables) || tables.length === 0) return null
  const q = String(query || '').toLowerCase()

  // Pick table with best match to query words or largest records count
  let bestTable = tables[0]
  let bestScore = -1
  for (const t of tables) {
    const cols = (t.columns || []).map((c) => c.name.toLowerCase())
    let score = 0
    if (q.includes(t.name.toLowerCase().replace(/_/g, ' ')) || q.includes(t.name.toLowerCase())) score += 5
    for (const c of cols) {
      if (q.includes(c.replace(/_/g, ' ')) || q.includes(c)) score += 2
    }
    score += Math.min(2, (t.records || 0) / 100)
    if (score > bestScore) {
      bestScore = score
      bestTable = t
    }
  }

  const cols = bestTable.columns || []
  const numCol =
    cols.find((c) => /revenue|amount|sales|total|price|profit|value/i.test(c.name)) ||
    cols.find((c) => /int|real|float|num|dec|double/i.test(String(c.type || '')) && !/id$/i.test(c.name))
  const timeCol = cols.find((c) => /date|month|year|created|order_date/i.test(c.name))
  const catCol =
    cols.find((c) => q.includes(c.name.toLowerCase()) && !/int|real|float|num|dec|double/i.test(String(c.type || ''))) ||
    cols.find((c) => /region|category|segment|product|country|city|status|channel|type|name/i.test(c.name)) ||
    cols.find((c) => !/int|real|float|num|dec|double/i.test(String(c.type || '')) && !/id$/i.test(c.name))

  if (numCol && timeCol && /\b(trend|monthly|month|over time|growth|timeline|daily|yearly)\b/i.test(q)) {
    const timeCast = `CAST(${quoteIdent(timeCol.name)} AS VARCHAR)`
    return {
      sql: `SELECT SUBSTR(${timeCast}, 1, 7) AS period, ROUND(SUM(${quoteIdent(numCol.name)}), 2) AS total_${numCol.name} FROM ${quoteIdent(bestTable.name)} WHERE ${quoteIdent(timeCol.name)} IS NOT NULL GROUP BY period ORDER BY period ASC LIMIT 24`,
      recommendedChartType: 'line',
      chartTitle: `${numCol.name} Trend Over Time`,
      xKey: 'period',
      seriesKeys: [`total_${numCol.name}`]
    }
  }

  if (numCol && catCol) {
    const limit = /\btop\s*(\d+)/i.exec(q)?.[1] || 10
    return {
      sql: `SELECT ${quoteIdent(catCol.name)} AS ${quoteIdent(catCol.name)}, ROUND(SUM(${quoteIdent(numCol.name)}), 2) AS total_${numCol.name}, COUNT(*) AS record_count FROM ${quoteIdent(bestTable.name)} WHERE ${quoteIdent(catCol.name)} IS NOT NULL GROUP BY ${quoteIdent(catCol.name)} ORDER BY total_${numCol.name} DESC LIMIT ${Math.min(25, Number(limit) || 10)}`,
      recommendedChartType: isPartToWholeQuestion(q) ? 'pie' : 'bar',
      chartTitle: `${numCol.name} by ${catCol.name}`,
      xKey: catCol.name,
      seriesKeys: [`total_${numCol.name}`]
    }
  }

  if (catCol) {
    return {
      sql: `SELECT ${quoteIdent(catCol.name)} AS ${quoteIdent(catCol.name)}, COUNT(*) AS count FROM ${quoteIdent(bestTable.name)} GROUP BY ${quoteIdent(catCol.name)} ORDER BY count DESC LIMIT 12`,
      recommendedChartType: 'bar',
      chartTitle: `Count by ${catCol.name}`,
      xKey: catCol.name,
      seriesKeys: ['count']
    }
  }

  return {
    sql: `SELECT * FROM ${quoteIdent(bestTable.name)} LIMIT 25`,
    recommendedChartType: 'table',
    chartTitle: `${bestTable.name} Preview`
  }
}

function buildHeuristicFollowUpSql(query, previousSql, tables) {
  const q = String(query || '').toLowerCase()
  if (previousSql && /\b(top|limit|first)\s+(\d{1,2})\b/i.test(q)) {
    const n = Number(q.match(/\b(?:top|limit|first)\s+(\d{1,2})\b/i)[1])
    if (n >= 1 && n <= 100) {
      const updated = /\bLIMIT\s+\d+\b/i.test(previousSql)
        ? previousSql.replace(/\bLIMIT\s+\d+\b/i, `LIMIT ${n}`)
        : `${previousSql.replace(/;+\s*$/, '')} LIMIT ${n}`
      return {
        sql: updated,
        recommendedChartType: /\bpie|donut|share\b/i.test(q) ? 'pie' : 'bar',
        chartTitle: `Top ${n} Refinement`
      }
    }
  }
  if (previousSql && /\b(pie|donut|bar|line|area|table)\b/i.test(q) && /\b(instead|as a|chart|convert|show as|switch)\b/i.test(q)) {
    const typeMatch = q.match(/\b(pie|donut|bar|line|area|table)\b/i)
    const chartType = typeMatch[1].toLowerCase() === 'donut' ? 'pie' : typeMatch[1].toLowerCase()
    return {
      sql: previousSql,
      recommendedChartType: chartType,
      chartTitle: 'Updated Chart View'
    }
  }
  return buildHeuristicSql(query, tables)
}

function summarizeRowsDeterministically(query, rows, visualization) {
  if (!rows || rows.length === 0) {
    return 'The query executed successfully, but no matching records were returned.'
  }
  const cols = Object.keys(rows[0] || {})
  if (rows.length === 1 && cols.length === 1) {
    return `Result for **${cols[0]}**: **${rows[0][cols[0]]}**.`
  }
  if (visualization && visualization.xKey && visualization.series?.length > 0 && visualization.data?.length > 0) {
    const xK = visualization.xKey
    const yK = visualization.series[0].dataKey
    const fmtKind = visualization.series[0].valueFormat || visualization.valueFormat
    const validRows = visualization.data.filter((r) => Number.isFinite(Number(r?.[yK])))
    if (validRows.length > 0) {
      const top = validRows.reduce((best, r) => (Number(r[yK]) > Number(best[yK]) ? r : best), validRows[0])
      const fmt = (v) =>
        fmtKind === 'currency'
          ? `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
          : fmtKind === 'percent'
          ? `${Number(v).toFixed(1)}%`
          : Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })
      return `Retrieved **${rows.length}** row(s) for "${query}". Peak **${visualization.series[0].label || yK}** is **${top[xK]}** at **${fmt(top[yK])}**.`
    }
  }
  return `Retrieved **${rows.length}** row(s) from the active database.`
}

function detectCopilotAnalyticalIntent(query) {
  const q = String(query || '').toLowerCase()
  if (/\b(what\s+if|suppose|if\s+i\s+(?:add|give|offer|apply|run|increase|raise|cut|reduce|drop)|if\s+we\s+(?:add|give|offer|apply|run|increase|raise|cut|reduce|drop))\b/.test(q)) {
    return { type: 'what_if', query: String(query || '').trim() }
  }
  if (/\b(why|reason|cause|driver|drop|decreas|declin|fell|shrink)/.test(q) && /\b(profit|margin|sales|revenue|income|order)/.test(q)) {
    return { type: 'root_cause', metric: /\b(sales|revenue|order)/.test(q) && !/\bprofit|margin/.test(q) ? 'revenue' : 'profit' }
  }
  if (/\b(losing money|loss|bleeding|negative margin|unprofitable|refund|leakage)/.test(q)) {
    return { type: 'loss_detection' }
  }
  if (/\b(financially healthy|financial health|business health|how is my business|overall.*perform|perform.*overall|p&l|profit and loss|actual profit|net profit)/.test(q)) {
    return { type: 'financial_health' }
  }
  if (/\b(biggest expense|largest expense|top expense|where is my money going|expenses increasing|cost breakdown|cost structure)/.test(q)) {
    return { type: 'expense_analysis' }
  }
  if (/\b(unusual|anomal|spike|weird|fraud|suspicious|outlier)/.test(q)) {
    return { type: 'anomaly_scan' }
  }
  if (/\b(forecast|predict|next month|projection|next quarter|expected revenue)/.test(q)) {
    return { type: 'forecast' }
  }
  if (/\b(opportunit|missing|expand|cross-sell|bundle|upsell)/.test(q)) {
    return { type: 'opportunities' }
  }
  if (/\b(what should i do|improve my business|increase profitability|recommend|action plan|next goal|optimize)/.test(q)) {
    return { type: 'prescriptive' }
  }
  if (/\b(retention|churn|leaving|at-risk|rfm|lifetime value|clv|ltv|most valuable customer)/.test(q)) {
    return { type: 'customer_intel' }
  }
  if (/\b(bottleneck|inefficient|wasting resources|inventory|stockout|overstock|cycle time|sla|productivity)/.test(q)) {
    return { type: 'operations' }
  }
  return null
}

function detectWorkspaceCurrencySymbol(ctx) {
  const allCols = (ctx?.tables || [])
    .flatMap((t) => (t.columns || []).map((c) => c.name || ''))
    .join(' ')
  if (/(_inr|\binr\b|rupee|₹)/i.test(allCols)) return '₹'
  if (/(_eur|\beur\b|€)/i.test(allCols)) return '€'
  if (/(_gbp|\bgbp\b|£)/i.test(allCols)) return '£'
  return '$'
}

async function runIntentAnalyticalEngine(intent, ctx, req) {
  if (!intent) return null
  const sym = detectWorkspaceCurrencySymbol(ctx)
  if (intent.type === 'what_if') {
    const workspaceData = await loadWhatIfWorkspaceData(ctx)
    if (!workspaceData.supported) return null
    const parsed = await parseWhatIfPrompt({
      prompt: intent.query,
      dimensions: workspaceData.dimensions,
      req
    })
    const sim = await runFullWhatIfSimulation({
      ctx,
      workspaceData,
      scope: parsed.scope,
      levers: parsed.levers,
      prompt: intent.query
    })
    if (!sim.supported) return null
    const comparisonRows = [
      { metric: 'Net Revenue', baseline: sim.baseline.revenue, simulated: sim.projected.revenue, delta: sim.deltas.revenueDelta },
      { metric: 'Total Expenses', baseline: sim.baseline.totalExpenses, simulated: sim.projected.totalExpenses, delta: Number((sim.projected.totalExpenses - sim.baseline.totalExpenses).toFixed(2)) },
      { metric: 'Net Profit', baseline: sim.baseline.profit, simulated: sim.projected.profit, delta: sim.deltas.profitDelta }
    ]
    return {
      answer: `${sim.narrative}\n\n[Open & tweak this scenario in the **What-If Simulator** →](/what-if?prompt=${encodeURIComponent(intent.query)})`,
      visualization: {
        type: 'bar',
        title: `What-If Impact (${sim.scope?.label || 'All'})`,
        xKey: 'metric',
        series: [
          { dataKey: 'baseline', label: `Baseline (${sym})` },
          { dataKey: 'simulated', label: `Simulated (${sym})` }
        ],
        valueFormat: 'currency',
        currencySymbol: sym,
        data: comparisonRows
      },
      table: { columns: ['metric', 'baseline', 'simulated', 'delta'], rows: comparisonRows },
      engine: 'whatIfEngine'
    }
  }
  if (intent.type === 'root_cause') {
    const rca = await computeRootCauseAnalysis(ctx, { metric: intent.metric })
    if (!rca.supported) return null
    const chartData = (rca.topNegativeDrivers.length ? rca.topNegativeDrivers : rca.profitBridge.map((b) => ({ segment: b.step, delta: b.value }))).map((d) => ({
      driver: d.segment || d.step,
      impact: d.delta
    }))
    return {
      answer: `${rca.explanation}\n\n- **Baseline (${rca.baselinePeriod})**: ${rca.baselineValue.toLocaleString()}\n- **Current (${rca.currentPeriod})**: ${rca.currentValue.toLocaleString()}\n- **Net Change**: ${rca.delta >= 0 ? '+' : ''}${rca.delta.toLocaleString()} (${rca.deltaPct !== null ? `${rca.deltaPct >= 0 ? '+' : ''}${rca.deltaPct}%` : 'N/A'})`,
      visualization: {
        type: 'bar',
        title: `Root-Cause Drivers (${rca.baselinePeriod} → ${rca.currentPeriod})`,
        xKey: 'driver',
        series: [{ dataKey: 'impact', label: `Impact (${sym})` }],
        valueFormat: 'currency',
        currencySymbol: sym,
        data: chartData
      },
      table: { columns: ['driver', 'impact'], rows: chartData },
      engine: 'rootCauseEngine'
    }
  }
  if (intent.type === 'financial_health' || intent.type === 'loss_detection' || intent.type === 'expense_analysis') {
    const fin = await computeFinancialHealth(ctx)
    if (!fin.supported) return null
    if (intent.type === 'loss_detection') {
      const losers = fin.lossDetection.lossMakingItems.slice(0, 10)
      const fallbackLeak = fin.lossDetection.highRefundItems.slice(0, 10)
      const rows = (losers.length ? losers : fallbackLeak).map((it) => ({
        item: it.name,
        revenue: it.revenue,
        profit: it.profit,
        refunds: it.refunds,
        margin_pct: it.marginPct
      }))
      const answer = losers.length > 0
        ? `Detected **${losers.length}** loss-making product/service(s) and **${sym}${fin.lossDetection.totalLossExposure.toLocaleString()}** total loss/leakage exposure (including **${sym}${fin.summary.totalRefunds.toLocaleString()}** in refunds). Worst item: **${losers[0].name}** (${sym}${losers[0].profit.toLocaleString()} profit, ${losers[0].marginPct}% margin).`
        : `No negative-margin items detected. Total refunds are **${sym}${fin.summary.totalRefunds.toLocaleString()}** and discounts are **${sym}${fin.summary.totalDiscounts.toLocaleString()}**.`
      return {
        answer,
        visualization: rows.length > 0 ? {
          type: 'bar',
          title: 'Loss & Margin Leakage by Item',
          xKey: 'item',
          series: [{ dataKey: losers.length ? 'profit' : 'refunds', label: losers.length ? 'Profit' : 'Refunds' }],
          valueFormat: 'currency',
          currencySymbol: sym,
          data: rows
        } : null,
        table: rows.length > 0 ? { columns: Object.keys(rows[0]), rows } : null,
        engine: 'financialHealthEngine'
      }
    }
    if (intent.type === 'expense_analysis') {
      const exps = fin.biggestExpenses.slice(0, 10)
      const answer = exps.length > 0
        ? `Total costs/expenses are **${sym}${fin.summary.totalExpenses.toLocaleString()}** (${fin.summary.expenseRatioPct}% of net revenue${fin.summary.expenseGrowthPct !== null ? `, ${fin.summary.expenseGrowthPct >= 0 ? '+' : ''}${fin.summary.expenseGrowthPct}% MoM` : ''}). Top expense category: **${exps[0].category}** at **${sym}${exps[0].amount.toLocaleString()}** (${exps[0].sharePct}% share).`
        : `No explicit cost or expense columns were found in the active tables.`
      return {
        answer,
        visualization: exps.length > 0 ? {
          type: 'bar',
          title: 'Biggest Expenses by Category',
          xKey: 'category',
          series: [{ dataKey: 'amount', label: 'Amount' }],
          valueFormat: 'currency',
          currencySymbol: sym,
          data: exps
        } : null,
        table: exps.length > 0 ? { columns: ['category', 'amount', 'sharePct', 'momGrowthPct'], rows: exps } : null,
        engine: 'financialHealthEngine'
      }
    }
    const s = fin.summary
    const answer = `**Financial Health Score: ${fin.financialHealthScore}/100 (${fin.healthGrade})**\n- **Net Revenue**: ${sym}${s.netRevenue.toLocaleString()}${s.revenueGrowthPct !== null ? ` (${s.revenueGrowthPct >= 0 ? '+' : ''}${s.revenueGrowthPct}% MoM)` : ''}\n- **Total Expenses**: ${sym}${s.totalExpenses.toLocaleString()}\n- **Net Profit**: ${sym}${s.netProfit.toLocaleString()} (**${s.netMarginPct}%** net margin)\n- **Loss/Leakage Exposure**: ${sym}${fin.lossDetection.totalLossExposure.toLocaleString()}`
    return {
      answer,
      visualization: fin.pnlTimeline.length > 0 ? {
        type: 'line',
        title: 'Monthly Revenue vs Net Profit',
        xKey: 'period',
        series: [{ dataKey: 'revenue', label: 'Revenue' }, { dataKey: 'netProfit', label: 'Net Profit' }],
        valueFormat: 'currency',
        currencySymbol: sym,
        data: fin.pnlTimeline
      } : null,
      table: fin.pnlTimeline.length > 0 ? { columns: ['period', 'revenue', 'totalCosts', 'netProfit', 'netMarginPct'], rows: fin.pnlTimeline } : null,
      engine: 'financialHealthEngine'
    }
  }
  if (intent.type === 'anomaly_scan') {
    const scan = await scanBusinessAnomalies(ctx, { persist: true })
    const rows = scan.alerts.slice(0, 15).map((a) => ({ severity: a.severity, category: a.category, title: a.title, description: a.description }))
    return {
      answer: scan.alerts.length > 0
        ? `Detected **${scan.summary.total}** unusual activities (**${scan.summary.high}** high severity, **${scan.summary.warning}** warnings). Top alert: **${scan.alerts[0].title}** — ${scan.alerts[0].description}`
        : `No statistical time-series or behavioral anomalies detected across the active workspace.`,
      visualization: rows.length > 0 ? { type: 'table', title: 'Detected Business Anomalies', columns: ['severity', 'category', 'title', 'description'], data: rows } : null,
      table: rows.length > 0 ? { columns: ['severity', 'category', 'title', 'description'], rows } : null,
      engine: 'anomalyEngine'
    }
  }
  if (intent.type === 'forecast') {
    const salesModel = pickTableForDomain(ctx.semanticModel, ['sales', 'general'])
    const dateCol = salesModel?.roles?.date
    const revCol = salesModel?.roles?.revenue || salesModel?.roles?.profit
    if (!salesModel || !dateCol || !revCol) return null
    const fc = await computeTimeSeriesForecast({ target: ctx.target, tableName: salesModel.tableName, dateColumn: dateCol, metricColumn: revCol, horizon: 3 })
    if (!fc.supported) return null
    const chartRows = fc.timeline.map((t) => ({ period: t.period, actual: t.actual, forecast: t.forecast }))
    return {
      answer: `Using **${fc.selectedModel.label}**, next period (**${fc.summary.nextPeriod}**) ${revCol} is projected at **${sym}${fc.summary.nextPeriodForecast.toLocaleString()}** (${fc.summary.nextPeriodChangePct >= 0 ? '+' : ''}${fc.summary.nextPeriodChangePct}% vs ${fc.summary.lastActualPeriod}). 3-month projected total: **${sym}${fc.summary.projectedHorizonTotal.toLocaleString()}**.`,
      visualization: {
        type: 'line',
        title: `${revCol} Forecast (${fc.selectedModel.label})`,
        xKey: 'period',
        series: [{ dataKey: 'actual', label: 'Actual' }, { dataKey: 'forecast', label: 'Forecast' }],
        valueFormat: 'currency',
        currencySymbol: sym,
        data: chartRows
      },
      table: { columns: ['period', 'actual', 'forecast'], rows: chartRows },
      engine: 'forecastEngine'
    }
  }
  if (intent.type === 'customer_intel') {
    const cust = await computeCustomerIntelligence(ctx)
    if (!cust.supported) return null
    const s = cust.summary
    return {
      answer: `Analyzed **${s.totalCustomers}** customers: **${s.repeatPurchaseRatePct}%** repeat-purchase rate, **${s.retentionRatePct}%** retention, **${sym}${s.avgClv.toLocaleString()}** average CLV, and **${s.atRiskVipCount}** At-Risk VIPs. Top segment by revenue: **${cust.rfmSegments[0]?.segment}** (${sym}${cust.rfmSegments[0]?.revenue.toLocaleString()}).`,
      visualization: {
        type: 'bar',
        title: 'Customer RFM Segments by Revenue',
        xKey: 'segment',
        series: [{ dataKey: 'revenue', label: 'Revenue' }],
        valueFormat: 'currency',
        currencySymbol: sym,
        data: cust.rfmSegments
      },
      table: { columns: ['customerName', 'segment', 'frequency', 'recencyDays', 'monetary'], rows: cust.topCustomers.slice(0, 12) },
      engine: 'customerIntelEngine'
    }
  }
  if (intent.type === 'operations') {
    const ops = await computeOperationsEfficiency(ctx)
    if (!ops.supported) return null
    const bits = []
    if (ops.inventory.available) bits.push(`**Inventory**: ${ops.inventory.summary.stockoutRiskCount} stockout-risk SKU(s), ${ops.inventory.summary.overstockCount} overstocked (${sym}${ops.inventory.summary.totalStockValue.toLocaleString()} total stock value).`)
    if (ops.bottlenecks.available) bits.push(`**Cycle Time**: Avg ${ops.bottlenecks.summary.avgCycleTimeDays ?? 'N/A'} days (P90: ${ops.bottlenecks.summary.p90CycleTimeDays ?? 'N/A'} days, SLA breach rate: ${ops.bottlenecks.summary.slaBreachPct ?? 0}%).`)
    if (ops.qualityEfficiency.available) bits.push(`**Waste/Defects**: ${ops.qualityEfficiency.summary.ratePct}% rate across ${ops.qualityEfficiency.summary.totalWasteOrDefects} units.`)
    const chartData = ops.bottlenecks.supplierPerformance.length > 0
      ? ops.bottlenecks.supplierPerformance
      : ops.productivity.leaderboard
    return {
      answer: bits.join('\n- ') || 'Operational metrics computed.',
      visualization: chartData.length > 0 ? {
        type: 'bar',
        title: ops.bottlenecks.supplierPerformance.length > 0 ? 'Supplier Lead Times (Days)' : `Output by ${ops.productivity.dimension}`,
        xKey: ops.bottlenecks.supplierPerformance.length > 0 ? 'supplier' : 'entity',
        series: [{ dataKey: ops.bottlenecks.supplierPerformance.length > 0 ? 'avgLeadTime' : 'output', label: 'Metric' }],
        valueFormat: 'number',
        data: chartData
      } : null,
      table: chartData.length > 0 ? { columns: Object.keys(chartData[0]), rows: chartData } : null,
      engine: 'operationsEngine'
    }
  }
  if (intent.type === 'opportunities' || intent.type === 'prescriptive') {
    const [financial, rootCause, anomalies, customerIntel, operations] = await Promise.all([
      computeFinancialHealth(ctx),
      computeRootCauseAnalysis(ctx, { metric: 'profit' }),
      scanBusinessAnomalies(ctx, { persist: false }),
      computeCustomerIntelligence(ctx),
      computeOperationsEfficiency(ctx)
    ])
    const opps = detectBusinessOpportunities({ financial, customerIntel, operations })
    if (intent.type === 'opportunities') {
      const rows = opps.opportunities.map((o) => ({ type: o.type, title: o.title, estimatedMonthlyUpside: o.estimatedMonthlyUpside, evidence: o.evidence }))
      return {
        answer: opps.opportunities.length > 0
          ? `Found **${opps.totalOpportunities}** growth/margin opportunities totaling **${sym}${opps.totalEstimatedUpside.toLocaleString()}** estimated upside. Top opportunity: **${opps.opportunities[0].title}** — ${opps.opportunities[0].evidence}`
          : 'No clear uncaptured margin or cross-sell gaps detected in the current dataset.',
        visualization: rows.length > 0 ? {
          type: 'bar',
          title: 'Estimated Upside by Opportunity',
          xKey: 'title',
          series: [{ dataKey: 'estimatedMonthlyUpside', label: `Estimated Upside (${sym})` }],
          valueFormat: 'currency',
          currencySymbol: sym,
          data: rows
        } : null,
        table: rows.length > 0 ? { columns: ['type', 'title', 'estimatedMonthlyUpside', 'evidence'], rows } : null,
        engine: 'opportunityEngine'
      }
    }
    const plan = await generatePrescriptivePlan({ req, financial, rootCause, anomalies, customerIntel, operations, opportunities: opps })
    const rows = plan.actions.map((a) => ({ priority: a.priority, area: a.area, title: a.title, estimatedImpact: a.estimatedImpact, action: a.action }))
    return {
      answer: `${plan.executiveSummary}\n\n` + plan.actions.slice(0, 4).map((a, i) => `${i + 1}. **[${a.priority}] ${a.title}** (~${sym}${a.estimatedImpact.toLocaleString()} impact): ${a.action}`).join('\n'),
      visualization: rows.length > 0 ? {
        type: 'bar',
        title: 'Prioritized Actions by Estimated Impact',
        xKey: 'title',
        series: [{ dataKey: 'estimatedImpact', label: `Estimated Impact (${sym})` }],
        valueFormat: 'currency',
        currencySymbol: sym,
        data: rows
      } : null,
      table: rows.length > 0 ? { columns: ['priority', 'area', 'title', 'estimatedImpact', 'action'], rows } : null,
      engine: 'prescriptiveEngine'
    }
  }
  return null
}

// ─── Structured Business Copilot Endpoint ─────────────────────────────────────

router.post('/copilot-query', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const {
    query,
    schemaContext = {},
    chatHistory = [],
    dbConfig = null,
    connectionId = null,
    sourceId = null,
    sourceIds = [],
    previousSql = null,
    previousColumns = [],
    activeFilters = null
  } = req.body || {}

  if (!query || !String(query).trim()) {
    return res.status(400).json({ error: 'Query is required.' })
  }

  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext({
      workspaceId,
      userId,
      sourceId,
      sourceIds,
      connectionId,
      dbConfig
    })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }

  const target = ctx.target
  const effectiveSourceId = ctx.sourceId

  try {
    // 0. Check Analytical Intent Router (Root-Cause, Financial Health, Loss, Anomalies, Forecast, RFM, Ops, Prescriptive)
    const analyticalIntent = detectCopilotAnalyticalIntent(query)
    if (analyticalIntent && ctx.tables.length > 0) {
      try {
        const engineOutcome = await runIntentAnalyticalEngine(analyticalIntent, ctx, req)
        if (engineOutcome) {
          return res.json({
            success: true,
            answer: engineOutcome.answer,
            visualization: engineOutcome.visualization,
            table: engineOutcome.table,
            sql: null,
            sqlQuery: null,
            error: null,
            metadata: {
              source: ctx.isFederated ? 'duckdb_federated' : target.kind,
              dialect: target.dialect || 'SQLite',
              analyticalEngine: engineOutcome.engine,
              intent: analyticalIntent.type,
              rowCount: engineOutcome.table?.rows?.length || 0,
              executionStatus: 'analytical_engine',
              tables: ctx.tables.map((t) => t.name),
              relationshipsCount: ctx.relationships.length
            },
            relationships: ctx.relationships.slice(0, 10),
            confidence: 0.96,
            provider: engineOutcome.engine
          })
        }
      } catch (intentErr) {
        console.warn('Analytical intent fallback to SQL planner:', intentErr.message)
      }
    }

  // 1. Retrieve persistent Business RAG chunks + optional Python ChromaDB chunks & inspect live schema
  const scopedSourceIds = Array.isArray(sourceIds) && sourceIds.length > 0
    ? sourceIds
    : effectiveSourceId
      ? [effectiveSourceId]
      : []

  const businessRag = await retrieveBusinessRagChunks({
    workspaceId,
    query: String(query),
    sourceIds: scopedSourceIds,
    topK: 6
  })

  let chromaChunks = []
  try {
    const ragRes = await axios.post(
      `${AI_LAYER_URL}/api/rag-retrieve`,
      { query: String(query), workspaceId, top_k: 4 },
      { headers: getAiForwardHeaders(req), timeout: 6000 }
    )
    chromaChunks = (ragRes.data?.chunks || []).map((c) => ({
      ...c,
      origin: 'vector_chroma',
      chunkType: c.chunk_type || 'VECTOR'
    }))
  } catch {
    chromaChunks = []
  }

  const seenTitles = new Set()
  const ragChunks = [...(businessRag.chunks || []), ...chromaChunks].filter((c) => {
    const key = `${c.sourceId || ''}:${c.title || ''}`
    if (seenTitles.has(key)) return false
    seenTitles.add(key)
    return true
  }).slice(0, 8)

  const tables = await inspectTargetTables(target, schemaContext, ctx.tables)
  const storedTables = target.source?.schema_metadata?.tables || []
  const enrichedTables = tables.map((t) => {
    const meta = storedTables.find((m) => m.name === t.name)
    return meta ? { ...t, domainTag: meta.domainTag } : t
  })
  const relationships =
    Array.isArray(ctx.relationships) && ctx.relationships.length > 0
      ? ctx.relationships
      : Array.isArray(target.source?.relationships)
        ? target.source.relationships
        : []
  const dbGlossary = await listGlossaryMetrics(workspaceId).catch(() => [])
  const clientGlossary = Array.isArray(schemaContext?.glossaryMetrics) ? schemaContext.glossaryMetrics : []
  const seenGlossary = new Set()
  const glossaryMetrics = [...dbGlossary, ...clientGlossary].filter((g) => {
    const k = String(g?.metric_name || '').trim().toLowerCase()
    if (!k || seenGlossary.has(k)) return false
    seenGlossary.add(k)
    return true
  })
  const schemaPrompt = buildCompactSchemaPrompt(enrichedTables, ragChunks, relationships, glossaryMetrics)

  // 2. Plan analytical query + visualization via LLM (2-stage focused SQL + self-correction like DBSense AI)
  let llm = null
  let aiPlan = null
  let llmReachable = false
  let llmUnavailable = false
  let llmErrorMsg = null
  let usedHeuristic = false
  try {
    llm = getLLMClient(req)
  } catch (err) {
    llm = null
    llmUnavailable = true
    llmErrorMsg = err?.message || 'LLM client unavailable'
  }

  const qLower = String(query || '').toLowerCase()
  const isAdvisoryOrWhatIf = /\b(what\s+if|suppose|if\s+i\s+(?:add|give|offer|apply|run|make|made|increase|raise|cut|reduce|drop)|scheme|bogo|buy\s*\d+\s*get\s*\d+|footfall|elasticity|strategy|should\s+i|how\s+can\s+i|how\s+do\s+i|explain|help|hello|hi|hey)\b/i.test(qLower)
  const isPureGreetingOrMeta = /^(hi|hello|hey|thanks|thank you|good morning|good evening)\b/i.test(qLower.trim()) ||
    /\b(what columns|which tables|describe schema|explain schema|how does this work)\b/i.test(qLower)
  const isDataLookupQuery = !isAdvisoryOrWhatIf && !isPureGreetingOrMeta &&
    /\b(top|bottom|highest|lowest|best|worst|most|least|identify|dentify|find|list|show|give|calculate|compute|rank|compare|total|sum|average|avg|count|how\s+many|how\s+much|which|who|what\s+(?:is|are|was|were)|revenue|sales|profit|profitability|margin|cost|price|quantity|orders|products|stores|customers|category|categories|brand|trend|monthly|weekly|daily|contribution|share)\b/i.test(qLower)
  const isSimpleHeuristicQuery = /\b(by\s+[a-z0-9_]+|trend|monthly|top\s+\d+|show\s+revenue|show\s+sales|show\s+total)\b/i.test(qLower) && !isAdvisoryOrWhatIf

  const dialect = target.dialect || 'SQLite'
  const historySnippet = (Array.isArray(chatHistory) ? chatHistory : [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content || '').slice(0, 600)}`)
    .join('\n')

  const followUpContext = previousSql
    ? `\nPrevious SQL executed in conversation:\n${String(previousSql).slice(0, 900)}\nPrevious output columns: ${(previousColumns || []).join(', ') || 'Unknown'}`
    : ''

  const hasActiveFilterValues = Boolean(
    activeFilters &&
      typeof activeFilters === 'object' &&
      ((activeFilters.preset && activeFilters.preset !== 'all') ||
        activeFilters.startDate ||
        activeFilters.endDate ||
        Object.values(activeFilters.dimensions || {}).some((arr) => Array.isArray(arr) && arr.length > 0))
  )
  const filterContext = hasActiveFilterValues
    ? `\nACTIVE DASHBOARD FILTERS (apply in WHERE unless user asks to override): ${JSON.stringify({
        tableName: activeFilters.tableName || undefined,
        dateColumn: activeFilters.dateColumn || undefined,
        preset: activeFilters.preset !== 'all' ? activeFilters.preset : undefined,
        startDate: activeFilters.startDate || undefined,
        endDate: activeFilters.endDate || undefined,
        dimensions: activeFilters.dimensions
      }).slice(0, 450)}`
    : ''

  if (llm && tables.length > 0) {
    const plannerPrompt = `You are DBSense Business Copilot — an enterprise BI SQL & analytics architect.
Active SQL Dialect: ${dialect}

${schemaPrompt}
${followUpContext}${filterContext}

Recent conversation:
${historySnippet || 'None'}

Respond ONLY with a single valid JSON object (no markdown fences, no extra text) matching this contract:
{
  "needsSql": true | false,
  "sql": "Single read-only SELECT query using exact table & column names from LIVE DATABASE TABLES, or null if no DB query needed",
  "recommendedChartType": "bar" | "line" | "area" | "pie" | "table" | "none",
  "chartTitle": "Short executive chart title",
  "xKey": "Exact output column alias from SELECT to use on X axis",
  "seriesKeys": ["Exact numeric output column alias(es) from SELECT"],
  "answerPrefix": "Concise executive takeaway template or direct text-only answer if needsSql=false"
}

Rules:
- NEVER invent table or column names. Use ONLY columns listed in LIVE DATABASE TABLES.
- NEVER add arbitrary date/year filters (such as current year 2026 or date('now')) unless the user explicitly asked for a specific period that exists in the dataset.
- Match string filter values to the casing/format visible in Sample rows (or use LOWER(col) LIKE '%val%').
- If the user asks a follow-up ("filter that", "top 5", "break down by month", "compare with..."), refine Previous SQL using DISCOVERED TABLE RELATIONSHIPS when joining.
- Aggregate metrics cleanly (SUM, COUNT, AVG) with clear snake_case aliases (e.g. total_revenue, order_count).
- For monthly/time trends in SQLite use substr(CAST(date_col AS TEXT), 1, 7) AS month (and appropriate dialect syntax otherwise), ordered chronologically ASC.
- For greetings, pure schema/glossary explanations, or advisory/what-if strategy questions where SQL adds no value, set needsSql=false and recommendedChartType="none".
- NEVER set needsSql=false for questions asking to identify, find, rank, list, or calculate metrics/records from the data (e.g. "top 10 products...", "most profitable", "total sales"). The user wants ACTUAL COMPUTED RESULTS from SQL, never a "how-to" SQL recipe or placeholder table.
- Chart rule: ONLY recommend a chart ("bar", "line", "area", "pie") when the user explicitly asks for a chart/plot/graph OR the question asks for a multi-group aggregation/trend/comparison (e.g. "revenue by region", "monthly sales", "top 10 products"). Set recommendedChartType="none" for conversational Q&A, single-number lookups, and what-if/strategy questions unless a chart is explicitly requested.`

    try {
      const resp = await llm.chat.completions.create({
        model: llm.modelName,
        temperature: 0.1,
        max_tokens: 1200,
        messages: [
          { role: 'system', content: plannerPrompt },
          { role: 'user', content: String(query) }
        ]
      })
      llmReachable = true
      aiPlan = tryParseJsonObject(resp.choices?.[0]?.message?.content || '')
    } catch (err) {
      console.warn('Copilot planner LLM error:', err.message)
      aiPlan = null
      llmUnavailable = true
      llmErrorMsg = err.message
    }

    // Never allow a data lookup question to bail out with needsSql: false (which causes "how-to" SQL recipes)
    if (llmReachable && aiPlan && aiPlan.needsSql === false && !aiPlan.sql && isDataLookupQuery) {
      aiPlan = { ...aiPlan, needsSql: true, sql: null, recommendedChartType: undefined }
    }

    // Focused raw-SQL recovery (mirrors DBSense AI /api/rag-query) if JSON parsing failed or planner omitted SQL
    if (llmReachable && (!aiPlan || (aiPlan.needsSql !== false && !aiPlan.sql))) {
      if (isAdvisoryOrWhatIf) {
        // Advisory / What-If questions do not require mandatory SQL when planner opted out or failed JSON
        aiPlan = { ...(aiPlan || {}), needsSql: false, sql: null, recommendedChartType: 'none' }
      } else {
        try {
          const rawSqlPrompt = `You are a ${dialect} database expert. Given the schema and context below:
${schemaPrompt}
${followUpContext}${filterContext}

Write a valid read-only ${dialect === 'MongoDB' ? 'SQL SELECT' : dialect} query to answer the user's question directly with real database rows.
Rules:
- Return ONLY the raw SQL query string (SELECT or WITH ... SELECT).
- The user wants ACTUAL RESULTS from running SQL—never tutorials or recipes.
- Only return "NO_SQL" if the input is purely a greeting ("hi", "hello") or asks about schema metadata without needing data values.
- Do NOT wrap in markdown code blocks or add explanations.
- Use ONLY exact table and column names from LIVE DATABASE TABLES.

Recent Chat History:
${historySnippet || 'None'}

User Question: ${query}`
          const sqlResp = await llm.chat.completions.create({
            model: llm.modelName,
            temperature: 0.1,
            max_tokens: 800,
            messages: [{ role: 'user', content: rawSqlPrompt }]
          })
          const rawCandidate = (sqlResp.choices?.[0]?.message?.content || '').trim()
          const rawCheck = sanitizeAndValidateSelectSql(rawCandidate, 200)
          if (rawCheck.noSql && !isDataLookupQuery) {
            aiPlan = { ...(aiPlan || {}), needsSql: false, sql: null, recommendedChartType: 'none' }
          } else if (rawCheck.valid) {
            aiPlan = { ...(aiPlan || {}), needsSql: true, sql: rawCheck.sql }
          }
        } catch (err) {
          console.warn('Copilot raw-SQL recovery error:', err.message)
        }
      }
    }
  } else if (!llm) {
    llmUnavailable = true
  }

  const explicitNoSql = Boolean(aiPlan && aiPlan.needsSql === false && !aiPlan.sql)
  const isAuthError = Boolean(llmErrorMsg && /401|invalid_api_key|api key|unauthorized|GROQ_API_KEY/i.test(llmErrorMsg))

  // Only use deterministic heuristic SQL when the LLM is unavailable/unconfigured AND the query is a direct SQL-compatible breakdown/trend
  if (!explicitNoSql && (!aiPlan || !aiPlan.sql) && (llmUnavailable || !llm || tables.length === 0)) {
    if (tables.length > 0 && isSimpleHeuristicQuery) {
      aiPlan = { ...(aiPlan || {}), ...buildHeuristicFollowUpSql(query, previousSql, tables) }
      usedHeuristic = true
    }
  }

  // 3. Execute read-only SQL with validation & up to 2 LLM self-correction retries (matching DBSense AI)
  let executedSql = null
  let rows = []
  let sqlError = null

  if (!explicitNoSql && aiPlan?.sql) {
    let candidateSql = aiPlan.sql
    const maxRetries = llm && llmReachable ? 2 : 0

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const check = sanitizeAndValidateSelectSql(candidateSql, 200)
      if (check.noSql) {
        executedSql = null
        sqlError = null
        break
      }

      let retryReason = null
      if (!check.valid) {
        sqlError = check.error || 'Generated query failed read-only validation.'
        retryReason = sqlError
      } else {
        try {
          const attemptRows = await executeReadOnlyForTarget(target, check.sql, [], 200)
          rows = attemptRows
          executedSql = check.sql
          sqlError = null
          if (rows.length > 0 || attempt >= maxRetries || !llm || !llmReachable) {
            break
          }
          // Query ran without syntax error but returned 0 rows — give LLM one chance to relax/fix overly strict filters
          retryReason = 'The query executed without error, but returned 0 rows. Re-check WHERE/HAVING filters, date ranges (do not assume 2026 if data is from 2025 or earlier), and exact column names/values from Sample rows.'
        } catch (execErr) {
          sqlError = execErr.message
          retryReason = sqlError
        }
      }

      if (attempt < maxRetries && llm && llmReachable) {
        try {
          const fixPrompt = `You are a ${dialect} database expert. Given the schema:
${schemaPrompt}

You previously generated this query:
${candidateSql}

However, it resulted in this issue:
${retryReason}

Fix the SQL query and return ONLY a valid read-only SELECT (or WITH ... SELECT) query, or NO_SQL if no query is needed.
Do NOT wrap it in markdown code blocks or add explanations.

Recent Chat History:
${historySnippet || 'None'}

User Question: ${query}`
          const fixResp = await llm.chat.completions.create({
            model: llm.modelName,
            temperature: 0.05,
            max_tokens: 500,
            messages: [{ role: 'user', content: fixPrompt }]
          })
          const fixedRaw = (fixResp.choices?.[0]?.message?.content || '').trim()
          const fixedJson = tryParseJsonObject(fixedRaw)
          if (fixedJson?.sql) {
            candidateSql = fixedJson.sql
            aiPlan = { ...aiPlan, ...fixedJson }
          } else {
            candidateSql = fixedRaw
          }
        } catch (fixErr) {
          console.warn(`SQL self-correction attempt ${attempt + 1} failed:`, fixErr.message)
          break
        }
      }
    }

    // Only fall back to heuristic SQL if the LLM was unreachable/unconfigured AND query fits a direct breakdown/trend
    if (sqlError && !executedSql && llmUnavailable && isSimpleHeuristicQuery) {
      const fallbackPlan = buildHeuristicFollowUpSql(query, previousSql, tables)
      if (fallbackPlan?.sql) {
        const fbCheck = sanitizeAndValidateSelectSql(fallbackPlan.sql, 200)
        if (fbCheck.valid) {
          try {
            rows = await executeReadOnlyForTarget(target, fbCheck.sql, [], 200)
            executedSql = fbCheck.sql
            aiPlan = fallbackPlan
            sqlError = null
            usedHeuristic = true
          } catch (fbErr) {
            sqlError = fbErr.message
          }
        }
      }
    }
  } else if (!explicitNoSql && llm && llmReachable && tables.length > 0 && !sqlError) {
    sqlError = 'Could not construct a valid SQL query for this question. Please rephrase with specific table or column names.'
  } else if (!explicitNoSql && llmUnavailable && !aiPlan?.sql) {
    sqlError = isAuthError
      ? 'Groq API key is missing or invalid (401). Set a valid GROQ_API_KEY in .env or enable USE_LOCAL_LLM=true for Ollama.'
      : (llmErrorMsg || 'LLM service is unavailable.')
  }

  const useAdvisoryLlmSynthesis = Boolean(
    llm && llmReachable && isAdvisoryOrWhatIf && (!executedSql || sqlError)
  )

  // 4. Backend chart validation & selection
  const { visualization, table } = selectAndValidateVisualization({
    query,
    rows,
    aiPlan,
    defaultTitle: String(query).slice(0, 60),
    sql: executedSql || '',
    defaultCurrencySymbol: detectWorkspaceCurrencySymbol(ctx)
  })

  // 5. Grounded natural-language executive answer (DBSense AI synthesis parity)
  let answer = ''
  if (explicitNoSql || useAdvisoryLlmSynthesis) {
    if (llm && llmReachable) {
      let baselineBlock = ''
      if (isAdvisoryOrWhatIf) {
        try {
          const fin = await computeFinancialHealth(ctx)
          if (fin?.supported) {
            const sym = /(_inr|\binr\b|rupee)/i.test(schemaPrompt) ? '₹' : '$'
            const timelineTail = Array.isArray(fin.pnlTimeline) ? fin.pnlTimeline.slice(-4) : []
            baselineBlock = `\n\nCOMPUTED DATASET FINANCIAL BASELINE:\n- Net Revenue: ${sym}${fin.summary.netRevenue.toLocaleString()}\n- Total Expenses / COGS: ${sym}${fin.summary.totalExpenses.toLocaleString()}\n- Net Profit: ${sym}${fin.summary.netProfit.toLocaleString()} (${fin.summary.netMarginPct}% net margin)\n- Recent Period Breakdown: ${JSON.stringify(timelineTail)}`
          }
        } catch {}
      }
      try {
        const convMessages = [
          {
            role: 'system',
            content: `You are DBSense Business Copilot, an expert Database Architect and Business Intelligence Analyst.
Use the provided context and computed dataset baseline to answer the user's question accurately and practically in clean Markdown.
Rules:
- Never fabricate historical figures; use ONLY numbers present in the Context or COMPUTED DATASET FINANCIAL BASELINE.
- NEVER write SQL tutorials, "How to..." step-by-step recipes, or placeholder tables like "₹xxx,xxx.xx". Give direct, concrete answers.
- For what-if / promotion / pricing scenarios (e.g., BOGO, discounts), compute the break-even unit/footfall math and profit impact explicitly using the dataset's actual margin and revenue figures, and clearly state any data limitations (e.g., if customer footfall elasticity isn't directly observed in historical sales).
- Do NOT write Python/matplotlib code or ASCII charts unless the user asked for code.

Context:
${schemaPrompt}${baselineBlock}`
          },
          ...(Array.isArray(chatHistory) ? chatHistory : [])
            .slice(-4)
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map((m) => ({
              role: m.role,
              content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
            })),
          { role: 'user', content: String(query) }
        ]
        const convResp = await llm.chat.completions.create({
          model: llm.modelName,
          temperature: 0.2,
          max_tokens: 950,
          messages: convMessages
        })
        answer = convResp.choices?.[0]?.message?.content?.trim() || aiPlan?.answerPrefix || 'How can I help analyze your business data?'
        if (useAdvisoryLlmSynthesis) sqlError = null
      } catch {
        answer = aiPlan?.answerPrefix || 'Ask a question about your tables, metrics, or trends.'
      }
    } else {
      answer = aiPlan?.answerPrefix || 'Ask a question about your tables, metrics, or trends.'
    }
  } else if (sqlError && !executedSql) {
    if (isAdvisoryOrWhatIf) {
      let baselineSummary = ''
      try {
        const fin = await computeFinancialHealth(ctx)
        if (fin?.supported) {
          const sym = /(_inr|\binr\b|rupee)/i.test(schemaPrompt) ? '₹' : '$'
          baselineSummary = `\n\n**Dataset Baseline (${ctx.tables[0]?.name || 'Active Data'}):**\n- **Net Revenue**: ${sym}${fin.summary.netRevenue.toLocaleString()}\n- **Expenses / COGS**: ${sym}${fin.summary.totalExpenses.toLocaleString()}\n- **Net Profit**: ${sym}${fin.summary.netProfit.toLocaleString()} (**${fin.summary.netMarginPct}%** net margin)`
        }
      } catch {}
      const colNames = (tables[0]?.columns || []).map((c) => c.name).slice(0, 12).join(', ')
      answer = `I cannot run full custom AI scenario reasoning right now because **${sqlError}**${baselineSummary}\n\n- **Active Columns (${tables[0]?.name || 'dataset'})**: ${colNames || 'N/A'}\n- **Note on What-If / BOGO Modeling**: A Buy-1-Get-1-Free scheme halves effective revenue per unit (-50% realized unit price), so footfall/units must **at least double (+100% volume)** just to match top-line revenue—and even more to preserve profit unless gross margin exceeds 50%.`
    } else {
      answer = `Unable to answer with AI right now: **${sqlError}**.`
    }
  } else if (llm && llmReachable && rows.length > 0) {
    try {
      const resultsPreview = JSON.stringify(rows.slice(0, 40)).slice(0, 4000)
      const summaryMessages = [
        {
          role: 'system',
          content: `You are an expert Business Intelligence Data Analyst assistant.
Use the executed SQL query and exact query results below to answer the user's question accurately in clear, concise Markdown.
Rules:
- Use ONLY numbers and values present in the Query Execution Results. Never fabricate or extrapolate missing rows.
- When helpful for multi-row comparisons, include key figures cleanly (bullet points or a compact Markdown table).
- The UI ALREADY renders an interactive chart (when applicable) and "Inspect SQL" / "View Table" buttons. Do NOT write Python, matplotlib, ASCII bar charts (█), or duplicate SQL code blocks in your text unless the user explicitly asks for code or SQL.

Context:
${schemaPrompt.slice(0, 2500)}
${executedSql ? `\nExecuted SQL Query: ${executedSql}` : ''}
Query Execution Results (${rows.length} row(s) returned, showing up to 40): ${resultsPreview}`
        },
        ...(Array.isArray(chatHistory) ? chatHistory : [])
          .slice(-4)
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            role: m.role,
            content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
          })),
        { role: 'user', content: String(query) }
      ]
      const summaryResp = await llm.chat.completions.create({
        model: llm.modelName,
        temperature: 0.2,
        max_tokens: 900,
        messages: summaryMessages
      })
      answer = summaryResp.choices?.[0]?.message?.content?.trim() || summarizeRowsDeterministically(query, rows, visualization)
    } catch {
      answer = summarizeRowsDeterministically(query, rows, visualization)
    }
  } else if (llm && llmReachable && executedSql && rows.length === 0) {
    try {
      const zeroResp = await llm.chat.completions.create({
        model: llm.modelName,
        temperature: 0.2,
        max_tokens: 450,
        messages: [
          {
            role: 'system',
            content: `You are a Business Intelligence Data Analyst assistant.
The SQL query below executed cleanly against the database but returned 0 rows.
Explain concisely what was checked, why no matching rows were found based on the query/schema, and suggest a helpful follow-up if appropriate.
Executed SQL: ${executedSql}
Schema Context:
${schemaPrompt.slice(0, 2000)}`
          },
          { role: 'user', content: String(query) }
        ]
      })
      answer = zeroResp.choices?.[0]?.message?.content?.trim() || summarizeRowsDeterministically(query, rows, visualization)
    } catch {
      answer = summarizeRowsDeterministically(query, rows, visualization)
    }
  } else {
    answer = summarizeRowsDeterministically(query, rows, visualization)
  }

  const colMeta = rows.length > 0
    ? Object.keys(rows[0]).map((name) => ({ name, type: classifyColumnValueType(rows, name) }))
    : []

  const executionStatus = executedSql
    ? usedHeuristic
      ? 'heuristic_executed'
      : 'executed'
    : sqlError
      ? 'error'
      : 'text_only'

  return res.json({
    success: !sqlError || Boolean(executedSql),
    answer,
    visualization,
    table,
    sql: executedSql,
    sqlQuery: executedSql,
    error: sqlError,
    metadata: {
      source: ctx.isFederated
        ? 'duckdb_federated'
        : target.kind === 'workspace_sqlite'
          ? 'actual_database'
          : target.kind,
      dialect,
      connectionId: target.connection?.id || connectionId || null,
      rowCount: rows.length,
      executionStatus,
      usedHeuristic,
      columns: colMeta,
      tables: tables.map((t) => t.name),
      provenance: ragChunks.slice(0, 6).map((c) => ({
        title: c.title,
        score: c.score,
        chunkType: c.chunkType || c.chunk_type || 'KNOWLEDGE',
        sourceName: c.sourceName || target.source?.source_name || null,
        origin: c.origin || 'business_rag'
      })),
      ragStats: {
        totalChunks: businessRag.totalChunks || 0,
        retrievedCount: ragChunks.length,
        latencyMs: businessRag.latencyMs || 0
      },
      relationshipsCount: relationships.length
    },
    relationships: relationships.slice(0, 10),
    confidence: executedSql ? (usedHeuristic ? 0.78 : rows.length === 0 ? 0.76 : 0.96) : sqlError ? 0.25 : 0.86,
    provider: usedHeuristic ? 'heuristic' : llm?.provider ? `${llm.provider} (${llm.modelName})` : 'heuristic'
  })
  } finally {
    await ctx?.close?.()
  }
})

export default router
