import { extractNumericValue } from './statisticsEngine.js'
import { loadRowsWithJoins } from './federatedQueryEngine.js'
import { replaceWorkspaceAnomalies } from './businessDb.js'
import { pickTableForDomain } from './semanticModelEngine.js'

function toPeriod(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7)
  const dt = new Date(s)
  if (!Number.isNaN(dt.getTime())) {
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return null
}

function num(v) {
  const n = extractNumericValue(v)
  return n === null ? 0 : n
}

function round2(v) {
  return Number((Number(v) || 0).toFixed(2))
}

function median(arr) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid]
}

function detectRobustSeriesAnomalies(series, { tableName, metricName, kind = 'revenue' }) {
  if (series.length < 4) return []
  const vals = series.map((s) => s.value)
  const med = median(vals)
  const absDevs = vals.map((v) => Math.abs(v - med))
  const mad = median(absDevs)
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length
  const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length)
  const scale = mad > 0 ? 1.4826 * mad : std

  if (!scale || scale < 1e-9) return []

  const alerts = []
  for (const pt of series) {
    const z = (pt.value - med) / scale
    if (Math.abs(z) >= 1.8) {
      const isBad =
        (kind === 'revenue' && z < 0) ||
        (kind === 'expense' && z > 0) ||
        (kind === 'refund' && z > 0)
      alerts.push({
        tableName,
        metricName,
        period: pt.period,
        severity: Math.abs(z) >= 2.8 ? 'high' : isBad ? 'warning' : 'info',
        category: 'time_series',
        title: `${z > 0 ? 'Unusual Spike' : 'Unusual Drop'} in ${metricName} (${pt.period})`,
        description: `${metricName} in ${pt.period} was ${round2(pt.value).toLocaleString()} vs typical median ${round2(med).toLocaleString()} (${Math.abs(z).toFixed(1)}σ deviation).`,
        metricValue: round2(pt.value),
        baselineValue: round2(med),
        zScore: Number(z.toFixed(2))
      })
    }
  }
  return alerts
}

/**
 * Scan workspace tables for time-series spikes/drops, negative margins,
 * extreme discounts, high refund transactions, and inactive VIP customers.
 */
export async function scanBusinessAnomalies(ctx, { persist = true } = {}) {
  const { workspaceId, sourceId, target, tables, relationships, semanticModel } = ctx
  if (!tables || tables.length === 0) {
    return { alerts: [], summary: { total: 0, high: 0, warning: 0, info: 0 } }
  }

  const allAlerts = []
  const allModels = Object.values(semanticModel?.tables || {})
  const salesModel =
    allModels.find((m) => m.domain === 'sales' && m.roles?.revenue) ||
    allModels.find((m) => m.roles?.revenue) ||
    pickTableForDomain(semanticModel, ['sales', 'general'])

  if (salesModel) {
    const { rows } = await loadRowsWithJoins({ target, tableName: salesModel.tableName, tables, relationships, limit: 12000 })
    const r = salesModel.roles || {}
    const revCol = r.revenue
    const dateCol = r.date
    const refCol = r.refund
    const discCol = r.discount
    const cogsCol = r.cogs
    const profCol = r.profit
    const prodCol = r.product_id || r.category
    const custCol = r.customer_id

    // 1. Time-series revenue & refund anomalies
    if (dateCol && revCol) {
      const byPeriod = new Map()
      const refByPeriod = new Map()
      for (const row of rows) {
        const p = toPeriod(row[dateCol])
        if (!p) continue
        byPeriod.set(p, (byPeriod.get(p) || 0) + num(row[revCol]))
        if (refCol) refByPeriod.set(p, (refByPeriod.get(p) || 0) + Math.max(0, num(row[refCol])))
      }
      const revSeries = Array.from(byPeriod.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([period, value]) => ({ period, value }))
      allAlerts.push(...detectRobustSeriesAnomalies(revSeries, { tableName: salesModel.tableName, metricName: revCol, kind: 'revenue' }))

      if (refCol) {
        const refSeries = Array.from(refByPeriod.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([period, value]) => ({ period, value }))
        allAlerts.push(...detectRobustSeriesAnomalies(refSeries, { tableName: salesModel.tableName, metricName: refCol, kind: 'refund' }))
      }
    }

    // 2. Behavioral / transaction anomalies (extreme discounts, negative margin bursts)
    let negMarginCount = 0
    let extremeDiscCount = 0
    let negRevCount = 0
    const customerLastOrder = new Map()
    let maxDateStr = ''

    for (const row of rows) {
      const rev = revCol ? num(row[revCol]) : 0
      const cogs = cogsCol ? num(row[cogsCol]) : 0
      const prof = profCol ? num(row[profCol]) : cogsCol ? rev - cogs : null
      const disc = discCol ? Math.max(0, num(row[discCol])) : 0

      if (rev < 0) negRevCount++
      if (prof !== null && prof < 0) negMarginCount++
      if (rev > 0 && disc / (rev + disc) > 0.35) extremeDiscCount++

      if (custCol && dateCol && row[custCol] && row[dateCol]) {
        const dStr = String(row[dateCol]).slice(0, 10)
        if (dStr > maxDateStr) maxDateStr = dStr
        const cKey = String(row[custCol])
        const prev = customerLastOrder.get(cKey) || { total: 0, count: 0, lastDate: '' }
        prev.total += Math.max(0, rev)
        prev.count += 1
        if (dStr > prev.lastDate) prev.lastDate = dStr
        customerLastOrder.set(cKey, prev)
      }
    }

    if (negMarginCount > 0) {
      allAlerts.push({
        tableName: salesModel.tableName,
        metricName: profCol || 'margin',
        severity: negMarginCount > rows.length * 0.05 ? 'high' : 'warning',
        category: 'financial',
        title: `${negMarginCount} Negative-Margin Transaction(s) Detected`,
        description: `${negMarginCount} record(s) in '${salesModel.tableName}' (${((negMarginCount / Math.max(1, rows.length)) * 100).toFixed(1)}% of rows) lost money after costs.`,
        metricValue: negMarginCount,
        baselineValue: 0
      })
    }

    if (extremeDiscCount > 0) {
      allAlerts.push({
        tableName: salesModel.tableName,
        metricName: discCol,
        severity: 'warning',
        category: 'pricing',
        title: `${extremeDiscCount} Heavy Discount Order(s) (>35% Off)`,
        description: `Detected ${extremeDiscCount} transaction(s) in '${salesModel.tableName}' where discounts exceeded 35% of gross value.`,
        metricValue: extremeDiscCount,
        baselineValue: 0
      })
    }

    if (negRevCount > 0) {
      allAlerts.push({
        tableName: salesModel.tableName,
        metricName: revCol,
        severity: 'warning',
        category: 'financial',
        title: `${negRevCount} Negative ${revCol} Entry/Refund(s)`,
        description: `Found ${negRevCount} negative values in '${prodCol ? `${salesModel.tableName}.${revCol}` : salesModel.tableName}'. Verify refunds, chargebacks, or entry errors.`,
        metricValue: negRevCount,
        baselineValue: 0
      })
    }

    // Check high-value repeat customers silent for > 60 days relative to latest dataset date
    if (maxDateStr && customerLastOrder.size >= 5) {
      const maxMs = Date.parse(maxDateStr)
      if (!Number.isNaN(maxMs)) {
        const spenders = Array.from(customerLastOrder.entries()).filter(([, v]) => v.count >= 2).sort((a, b) => b[1].total - a[1].total)
        const silentVips = spenders.slice(0, 15).filter(([, v]) => {
          const lastMs = Date.parse(v.lastDate)
          return !Number.isNaN(lastMs) && (maxMs - lastMs) / 86400000 >= 60
        })
        if (silentVips.length > 0) {
          allAlerts.push({
            tableName: salesModel.tableName,
            metricName: custCol,
            severity: 'warning',
            category: 'customer',
            title: `${silentVips.length} High-Value Repeat Customer(s) Inactive 60+ Days`,
            description: `Top repeat buyers including ${silentVips.slice(0, 3).map(([k]) => k).join(', ')} have not ordered in 60+ days before ${maxDateStr}.`,
            metricValue: silentVips.length,
            baselineValue: 0
          })
        }
      }
    }
  }

  // 3. Expense spike anomalies
  const expenseModel = allModels.find((m) => m.domain === 'expenses' && (m.roles?.operating_expense || m.roles?.cogs || m.roles?.revenue))
  if (expenseModel) {
    const { rows } = await loadRowsWithJoins({ target, tableName: expenseModel.tableName, tables, relationships, limit: 10000 })
    const r = expenseModel.roles || {}
    const amtCol = r.operating_expense || r.cogs || r.revenue
    const dateCol = r.date
    if (amtCol && dateCol) {
      const byPeriod = new Map()
      for (const row of rows) {
        const p = toPeriod(row[dateCol])
        if (!p) continue
        byPeriod.set(p, (byPeriod.get(p) || 0) + Math.max(0, num(row[amtCol])))
      }
      const expSeries = Array.from(byPeriod.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([period, value]) => ({ period, value }))
      allAlerts.push(...detectRobustSeriesAnomalies(expSeries, { tableName: expenseModel.tableName, metricName: amtCol, kind: 'expense' }))
    }
  }

  const sevRank = { high: 0, warning: 1, info: 2 }
  allAlerts.sort((a, b) => (sevRank[a.severity] ?? 3) - (sevRank[b.severity] ?? 3))

  if (persist && workspaceId) {
    await replaceWorkspaceAnomalies(workspaceId, sourceId, allAlerts).catch(() => {})
  }

  return {
    alerts: allAlerts,
    summary: {
      total: allAlerts.length,
      high: allAlerts.filter((a) => a.severity === 'high').length,
      warning: allAlerts.filter((a) => a.severity === 'warning').length,
      info: allAlerts.filter((a) => a.severity === 'info').length
    }
  }
}
