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

async function inspectTargetTables(target, schemaContext = null) {
  if (target.adapter?.getSchema) {
    try {
      const allowed = target.source?.selected_tables?.length > 0 ? target.source.selected_tables : null
      const discovered = await target.adapter.getSchema(target.config, allowed)
      if (discovered?.tables?.length > 0) return discovered.tables
    } catch {}
  }

  return Array.isArray(schemaContext?.tables) ? schemaContext.tables : []
}

function buildCompactSchemaPrompt(tables, ragChunks, relationships = [], glossaryMetrics = []) {
  const parts = []
  if (Array.isArray(tables) && tables.length > 0) {
    parts.push('LIVE DATABASE TABLES & COLUMNS:')
    for (const t of tables.slice(0, 20)) {
      const colDesc = (t.columns || [])
        .map((c) => `${c.name} (${c.type || 'TEXT'})`)
        .join(', ')
      const tag = t.domainTag ? ` [${t.domainTag}]` : ''
      parts.push(`- ${t.name}${tag} [${t.records ?? '?'} rows]: ${colDesc}`)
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
    for (const ch of ragChunks.slice(0, 6)) {
      const label = ch.chunkType ? `[${ch.chunkType}] ${ch.title || 'Context'}` : (ch.title || 'Context')
      parts.push(`- ${label}: ${String(ch.content || '').slice(0, 500)}`)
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

/**
 * Validate and auto-select the best visualization for real SQL output rows.
 */
export function selectAndValidateVisualization({ query, rows, aiPlan, defaultTitle }) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { visualization: null, table: null }
  }

  const columns = Object.keys(rows[0] || {})
  if (columns.length === 0) {
    return { visualization: null, table: null }
  }

  const colMeta = columns.map((name) => ({
    name,
    kind: classifyColumnValueType(rows, name)
  }))

  const numericCols = colMeta.filter((c) => c.kind === 'number').map((c) => c.name)
  const dateCols = colMeta.filter((c) => c.kind === 'date').map((c) => c.name)
  const categoryCols = colMeta.filter((c) => c.kind === 'string').map((c) => c.name)

  const tablePayload = {
    columns,
    rows: rows.slice(0, 200)
  }

  // Scalar 1x1 answer or pure text-only answer -> no forced chart
  if (rows.length === 1 && columns.length === 1) {
    return { visualization: null, table: tablePayload }
  }

  // Explicitly tabular or too many text columns without clean grouping
  if (isTableRequested(query) || (columns.length > 5 && numericCols.length === 0)) {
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

  if (numericCols.length === 0) {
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

  // Determine X axis
  let xKey = aiPlan?.xKey && columns.includes(aiPlan.xKey) ? aiPlan.xKey : null
  if (!xKey) {
    xKey = dateCols[0] || categoryCols[0] || columns.find((c) => !numericCols.includes(c)) || columns[0]
  }

  // Determine Y series
  let yKeys = Array.isArray(aiPlan?.seriesKeys)
    ? aiPlan.seriesKeys.filter((k) => columns.includes(k) && k !== xKey && numericCols.includes(k))
    : []
  if (yKeys.length === 0) {
    yKeys = numericCols.filter((c) => c !== xKey).slice(0, 3)
  }
  if (yKeys.length === 0) {
    yKeys = [numericCols[0]]
  }

  // Determine compatible chart type (backend validation overrides invalid suggestions)
  let chartType = String(aiPlan?.recommendedChartType || '').toLowerCase()
  const isTimeSeries = dateCols.includes(xKey) || isTimeLikeName(xKey)

  if (!['bar', 'line', 'area', 'pie', 'table'].includes(chartType)) {
    chartType = ''
  }

  if (isTimeSeries && yKeys.length >= 1) {
    if (chartType !== 'bar' && chartType !== 'area') chartType = 'line'
  } else if (chartType === 'pie' && (rows.length > 8 || yKeys.length > 1 || isTimeSeries)) {
    chartType = 'bar'
  } else if (!chartType) {
    if (isPartToWholeQuestion(query) && rows.length <= 7 && yKeys.length === 1 && !isTimeSeries) {
      chartType = 'pie'
    } else {
      chartType = 'bar'
    }
  }

  // Check currency formatting cue
  const isCurrency = yKeys.some((k) => /(revenue|sales|amount|price|cost|profit|spend|budget|income|value)/i.test(k))
  const isPercent = yKeys.some((k) => /(rate|pct|percent|margin|share|ratio)/i.test(k))

  const normalizedData = normalizeRowsNumericValues(rows.slice(0, 50), yKeys)

  const visualization = {
    type: chartType,
    title: aiPlan?.chartTitle || defaultTitle || `${yKeys.join(', ')} by ${xKey}`,
    xKey,
    series: yKeys.map((k) => ({
      dataKey: k,
      label: k.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())
    })),
    data: normalizedData,
    valueFormat: isCurrency ? 'currency' : isPercent ? 'percent' : 'number'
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
    const top = visualization.data[0]
    const total = visualization.data.reduce((acc, r) => acc + (Number(r[yK]) || 0), 0)
    const fmt = (v) =>
      visualization.valueFormat === 'currency'
        ? `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
        : Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })
    return `Analyzed **${rows.length}** result groups for "${query}". Highest group is **${top[xK]}** at **${fmt(top[yK])}** (combined displayed total: **${fmt(total)}**).`
  }
  return `Retrieved **${rows.length}** row(s) from the active database.`
}

function detectCopilotAnalyticalIntent(query) {
  const q = String(query || '').toLowerCase()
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

async function runIntentAnalyticalEngine(intent, ctx, req) {
  if (!intent) return null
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
        series: [{ dataKey: 'impact', label: 'Impact ($)' }],
        valueFormat: 'currency',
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
        ? `Detected **${losers.length}** loss-making product/service(s) and **$${fin.lossDetection.totalLossExposure.toLocaleString()}** total loss/leakage exposure (including **$${fin.summary.totalRefunds.toLocaleString()}** in refunds). Worst item: **${losers[0].name}** ($${losers[0].profit.toLocaleString()} profit, ${losers[0].marginPct}% margin).`
        : `No negative-margin items detected. Total refunds are **$${fin.summary.totalRefunds.toLocaleString()}** and discounts are **$${fin.summary.totalDiscounts.toLocaleString()}**.`
      return {
        answer,
        visualization: rows.length > 0 ? {
          type: 'bar',
          title: 'Loss & Margin Leakage by Item',
          xKey: 'item',
          series: [{ dataKey: losers.length ? 'profit' : 'refunds', label: losers.length ? 'Profit' : 'Refunds' }],
          valueFormat: 'currency',
          data: rows
        } : null,
        table: rows.length > 0 ? { columns: Object.keys(rows[0]), rows } : null,
        engine: 'financialHealthEngine'
      }
    }
    if (intent.type === 'expense_analysis') {
      const exps = fin.biggestExpenses.slice(0, 10)
      const answer = exps.length > 0
        ? `Total costs/expenses are **$${fin.summary.totalExpenses.toLocaleString()}** (${fin.summary.expenseRatioPct}% of net revenue${fin.summary.expenseGrowthPct !== null ? `, ${fin.summary.expenseGrowthPct >= 0 ? '+' : ''}${fin.summary.expenseGrowthPct}% MoM` : ''}). Top expense category: **${exps[0].category}** at **$${exps[0].amount.toLocaleString()}** (${exps[0].sharePct}% share).`
        : `No explicit cost or expense columns were found in the active tables.`
      return {
        answer,
        visualization: exps.length > 0 ? {
          type: 'bar',
          title: 'Biggest Expenses by Category',
          xKey: 'category',
          series: [{ dataKey: 'amount', label: 'Amount' }],
          valueFormat: 'currency',
          data: exps
        } : null,
        table: exps.length > 0 ? { columns: ['category', 'amount', 'sharePct', 'momGrowthPct'], rows: exps } : null,
        engine: 'financialHealthEngine'
      }
    }
    const s = fin.summary
    const answer = `**Financial Health Score: ${fin.financialHealthScore}/100 (${fin.healthGrade})**\n- **Net Revenue**: $${s.netRevenue.toLocaleString()}${s.revenueGrowthPct !== null ? ` (${s.revenueGrowthPct >= 0 ? '+' : ''}${s.revenueGrowthPct}% MoM)` : ''}\n- **Total Expenses**: $${s.totalExpenses.toLocaleString()}\n- **Net Profit**: $${s.netProfit.toLocaleString()} (**${s.netMarginPct}%** net margin)\n- **Loss/Leakage Exposure**: $${fin.lossDetection.totalLossExposure.toLocaleString()}`
    return {
      answer,
      visualization: fin.pnlTimeline.length > 0 ? {
        type: 'line',
        title: 'Monthly Revenue vs Net Profit',
        xKey: 'period',
        series: [{ dataKey: 'revenue', label: 'Revenue' }, { dataKey: 'netProfit', label: 'Net Profit' }],
        valueFormat: 'currency',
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
      answer: `Using **${fc.selectedModel.label}**, next period (**${fc.summary.nextPeriod}**) ${revCol} is projected at **$${fc.summary.nextPeriodForecast.toLocaleString()}** (${fc.summary.nextPeriodChangePct >= 0 ? '+' : ''}${fc.summary.nextPeriodChangePct}% vs ${fc.summary.lastActualPeriod}). 3-month projected total: **$${fc.summary.projectedHorizonTotal.toLocaleString()}**.`,
      visualization: {
        type: 'line',
        title: `${revCol} Forecast (${fc.selectedModel.label})`,
        xKey: 'period',
        series: [{ dataKey: 'actual', label: 'Actual' }, { dataKey: 'forecast', label: 'Forecast' }],
        valueFormat: 'currency',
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
      answer: `Analyzed **${s.totalCustomers}** customers: **${s.repeatPurchaseRatePct}%** repeat-purchase rate, **${s.retentionRatePct}%** retention, **$${s.avgClv.toLocaleString()}** average CLV, and **${s.atRiskVipCount}** At-Risk VIPs. Top segment by revenue: **${cust.rfmSegments[0]?.segment}** ($${cust.rfmSegments[0]?.revenue.toLocaleString()}).`,
      visualization: {
        type: 'bar',
        title: 'Customer RFM Segments by Revenue',
        xKey: 'segment',
        series: [{ dataKey: 'revenue', label: 'Revenue' }],
        valueFormat: 'currency',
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
    if (ops.inventory.available) bits.push(`**Inventory**: ${ops.inventory.summary.stockoutRiskCount} stockout-risk SKU(s), ${ops.inventory.summary.overstockCount} overstocked ($${ops.inventory.summary.totalStockValue.toLocaleString()} total stock value).`)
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
          ? `Found **${opps.totalOpportunities}** growth/margin opportunities totaling **$${opps.totalEstimatedUpside.toLocaleString()}** estimated upside. Top opportunity: **${opps.opportunities[0].title}** — ${opps.opportunities[0].evidence}`
          : 'No clear uncaptured margin or cross-sell gaps detected in the current dataset.',
        visualization: rows.length > 0 ? {
          type: 'bar',
          title: 'Estimated Upside by Opportunity',
          xKey: 'title',
          series: [{ dataKey: 'estimatedMonthlyUpside', label: 'Estimated Upside ($)' }],
          valueFormat: 'currency',
          data: rows
        } : null,
        table: rows.length > 0 ? { columns: ['type', 'title', 'estimatedMonthlyUpside', 'evidence'], rows } : null,
        engine: 'opportunityEngine'
      }
    }
    const plan = await generatePrescriptivePlan({ req, financial, rootCause, anomalies, customerIntel, operations, opportunities: opps })
    const rows = plan.actions.map((a) => ({ priority: a.priority, area: a.area, title: a.title, estimatedImpact: a.estimatedImpact, action: a.action }))
    return {
      answer: `${plan.executiveSummary}\n\n` + plan.actions.slice(0, 4).map((a, i) => `${i + 1}. **[${a.priority}] ${a.title}** (~$${a.estimatedImpact.toLocaleString()} impact): ${a.action}`).join('\n'),
      visualization: rows.length > 0 ? {
        type: 'bar',
        title: 'Prioritized Actions by Estimated Impact',
        xKey: 'title',
        series: [{ dataKey: 'estimatedImpact', label: 'Estimated Impact ($)' }],
        valueFormat: 'currency',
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

  const tables = await inspectTargetTables(target, schemaContext)
  const storedTables = target.source?.schema_metadata?.tables || []
  const enrichedTables = tables.map((t) => {
    const meta = storedTables.find((m) => m.name === t.name)
    return meta ? { ...t, domainTag: meta.domainTag } : t
  })
  const relationships = Array.isArray(target.source?.relationships) ? target.source.relationships : []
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

  // 2. Plan analytical query + visualization via LLM (or heuristic fallback)
  let llm = null
  let aiPlan = null
  try {
    llm = getLLMClient(req)
  } catch {
    llm = null
  }

  const dialect = target.dialect || 'SQLite'
  if (llm && tables.length > 0) {
    const historySnippet = (Array.isArray(chatHistory) ? chatHistory : [])
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content || '').slice(0, 600)}`)
      .join('\n')

    const followUpContext = previousSql
      ? `\nPrevious SQL executed in conversation:\n${String(previousSql).slice(0, 900)}\nPrevious output columns: ${(previousColumns || []).join(', ') || 'Unknown'}`
      : ''

    const filterContext = activeFilters && typeof activeFilters === 'object' && Object.values(activeFilters).some((v) => v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
      ? `\nActive Dashboard Filters: ${JSON.stringify(activeFilters).slice(0, 400)}`
      : ''

    const plannerPrompt = `You are DBSense Business Copilot — an enterprise BI SQL & analytics architect.
Active SQL Dialect: ${dialect}

${schemaPrompt}
${followUpContext}${filterContext}

Recent conversation:
${historySnippet || 'None'}

Respond ONLY with a single valid JSON object (no extra text) matching this contract:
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
- If the user asks a follow-up ("filter that", "top 5", "break down by month", "compare with..."), refine Previous SQL using DISCOVERED TABLE RELATIONSHIPS when joining.
- Aggregate metrics cleanly (SUM, COUNT, AVG) with clear snake_case aliases (e.g. total_revenue, order_count).
- For monthly/time trends in SQLite use substr(date_col, 1, 7) AS month (and appropriate dialect syntax otherwise).
- For purely conversational greetings or schema explanation questions where SQL adds no value, set needsSql=false and recommendedChartType="none".`

    try {
      const resp = await llm.chat.completions.create({
        model: llm.modelName,
        temperature: 0.1,
        max_tokens: 700,
        messages: [
          { role: 'system', content: plannerPrompt },
          { role: 'user', content: String(query) }
        ]
      })
      aiPlan = tryParseJsonObject(resp.choices?.[0]?.message?.content || '')
    } catch (err) {
      console.warn('Copilot planner LLM error:', err.message)
      aiPlan = null
    }
  }

  // Use deterministic SQL plan if LLM unavailable or omitted SQL for a data question
  const wantsTextOnly = aiPlan && aiPlan.needsSql === false && !/\b(revenue|sales|profit|orders|top|compare|by|count|average|growth|trend|total|show|chart|plot)\b/i.test(query)
  if (!aiPlan && !wantsTextOnly) {
    aiPlan = buildHeuristicFollowUpSql(query, previousSql, tables)
  } else if (aiPlan && aiPlan.needsSql && !aiPlan.sql) {
    aiPlan = { ...aiPlan, ...buildHeuristicFollowUpSql(query, previousSql, tables) }
  }

  // 3. Execute read-only SQL with validation & 1 self-correction retry
  let executedSql = null
  let rows = []
  let sqlError = null

  if (!wantsTextOnly && aiPlan?.sql) {
    const candidateCheck = sanitizeAndValidateSelectSql(aiPlan.sql, 200)
    if (!candidateCheck.valid) {
      sqlError = candidateCheck.error || 'Generated query failed read-only validation.'
      // Try safe heuristic fallback if LLM wrote unsafe/invalid SQL
      const fallbackPlan = buildHeuristicFollowUpSql(query, previousSql, tables)
      if (fallbackPlan?.sql) {
        const fbCheck = sanitizeAndValidateSelectSql(fallbackPlan.sql, 200)
        if (fbCheck.valid) {
          try {
            rows = await executeReadOnlyForTarget(target, fbCheck.sql, [], 200)
            executedSql = fbCheck.sql
            aiPlan = fallbackPlan
            sqlError = null
          } catch (fbErr) {
            sqlError = fbErr.message
          }
        }
      }
    } else {
      try {
        rows = await executeReadOnlyForTarget(target, candidateCheck.sql, [], 200)
        executedSql = candidateCheck.sql
      } catch (execErr) {
        sqlError = execErr.message
        // One self-correction attempt via LLM
        if (llm) {
          try {
            const fixResp = await llm.chat.completions.create({
              model: llm.modelName,
              temperature: 0.05,
              max_tokens: 400,
              messages: [
                {
                  role: 'system',
                  content: `Fix this ${dialect} SELECT query. Error: ${execErr.message}\n\n${schemaPrompt}\nReturn ONLY valid JSON: {"sql": "SELECT ...", "xKey": "...", "seriesKeys": ["..."]}`
                },
                { role: 'user', content: `Broken SQL: ${candidateCheck.sql}\nOriginal Question: ${query}` }
              ]
            })
            const fixed = tryParseJsonObject(fixResp.choices?.[0]?.message?.content || '')
            if (fixed?.sql) {
              const fixedCheck = sanitizeAndValidateSelectSql(fixed.sql, 200)
              if (fixedCheck.valid) {
                rows = await executeReadOnlyForTarget(target, fixedCheck.sql, [], 200)
                executedSql = fixedCheck.sql
                aiPlan = { ...aiPlan, ...fixed }
                sqlError = null
              }
            }
          } catch {}
        }

        // Heuristic fallback if self-correction also failed
        if (sqlError) {
          const fallbackPlan = buildHeuristicFollowUpSql(query, previousSql, tables)
          if (fallbackPlan?.sql) {
            try {
              const fbCheck = sanitizeAndValidateSelectSql(fallbackPlan.sql, 200)
              if (fbCheck.valid) {
                rows = await executeReadOnlyForTarget(target, fbCheck.sql, [], 200)
                executedSql = fbCheck.sql
                aiPlan = fallbackPlan
                sqlError = null
              }
            } catch {}
          }
        }
      }
    }
  }

  // 4. Backend chart validation & selection
  const { visualization, table } = selectAndValidateVisualization({
    query,
    rows,
    aiPlan,
    defaultTitle: String(query).slice(0, 60)
  })

  // 5. Grounded natural-language executive answer
  let answer = ''
  if (wantsTextOnly && aiPlan?.answerPrefix) {
    answer = aiPlan.answerPrefix
  } else if (sqlError && !executedSql) {
    answer = `I could not execute an analytical query against the active dataset (${sqlError}). Ensure a dataset or cloud connection is loaded.`
  } else if (llm && rows.length > 0) {
    try {
      const sampleJson = JSON.stringify(rows.slice(0, 12))
      const summaryResp = await llm.chat.completions.create({
        model: llm.modelName,
        temperature: 0.2,
        max_tokens: 350,
        messages: [
          {
            role: 'system',
            content: 'You are a Business Intelligence analyst. Summarize the EXACT SQL query results below in 2-3 concise Markdown sentences. Use ONLY numbers present in the data. Never fabricate values.'
          },
          {
            role: 'user',
            content: `Question: ${query}\nRows (${rows.length} total): ${sampleJson}`
          }
        ]
      })
      answer = summaryResp.choices?.[0]?.message?.content?.trim() || summarizeRowsDeterministically(query, rows, visualization)
    } catch {
      answer = summarizeRowsDeterministically(query, rows, visualization)
    }
  } else {
    answer = summarizeRowsDeterministically(query, rows, visualization)
  }

  const colMeta = rows.length > 0
    ? Object.keys(rows[0]).map((name) => ({ name, type: classifyColumnValueType(rows, name) }))
    : []

  return res.json({
    success: !sqlError || Boolean(executedSql),
    answer,
    visualization,
    table,
    sql: executedSql,
    sqlQuery: executedSql,
    error: sqlError,
    metadata: {
      source: target.kind === 'workspace_sqlite' ? 'actual_database' : target.kind,
      dialect,
      connectionId: target.connection?.id || connectionId || null,
      rowCount: rows.length,
      executionStatus: executedSql ? 'executed' : sqlError ? 'error' : 'text_only',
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
    confidence: executedSql ? 0.94 : 0.72,
    provider: llm?.provider || 'heuristic'
  })
  } finally {
    await ctx?.close?.()
  }
})

export default router
