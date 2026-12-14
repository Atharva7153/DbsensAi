import { extractNumericValue } from './statisticsEngine.js'
import { loadRowsWithJoins } from './federatedQueryEngine.js'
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

/**
 * Automated Root-Cause Analysis (Variance & Bridge Decomposition)
 * Explains WHY revenue, profit, or expenses changed between current and baseline periods.
 */
export async function computeRootCauseAnalysis(ctx, options = {}) {
  const { target, tables, relationships, semanticModel } = ctx
  if (!tables || tables.length === 0) {
    return { supported: false, reason: 'No tables available for root-cause analysis.' }
  }

  const requestedMetric = String(options.metric || 'profit').toLowerCase()
  const allModels = Object.values(semanticModel?.tables || {})
  const salesModel =
    (options.tableName ? semanticModel?.tables?.[options.tableName] : null) ||
    allModels.find((m) => m.domain === 'sales' && m.roles?.revenue) ||
    allModels.find((m) => m.roles?.revenue) ||
    pickTableForDomain(semanticModel, ['sales', 'general'])

  if (!salesModel) {
    return { supported: false, reason: 'No transactional revenue/metric table found.' }
  }

  const expenseModel =
    allModels.find((m) => m.domain === 'expenses' && (m.roles?.operating_expense || m.roles?.cogs)) ||
    allModels.find((m) => m.tableName !== salesModel.tableName && m.roles?.operating_expense) ||
    null

  const { rows } = await loadRowsWithJoins({ target, tableName: salesModel.tableName, tables, relationships, limit: 15000 })
  if (rows.length === 0) {
    return { supported: false, reason: 'Selected table has no rows.' }
  }

  const roles = salesModel.roles || {}
  const keys = Object.keys(rows[0] || {})
  const dateCol = roles.date || keys.find((k) => /date|month|created_at/i.test(k))
  const revCol = roles.revenue || keys.find((k) => /revenue|sales|amount|gmv|total/i.test(k) && !/id$/i.test(k))
  const cogsCol = roles.cogs || keys.find((k) => /cogs|unit_cost|cost/i.test(k) && !/id$/i.test(k))
  const opexCol = roles.operating_expense || keys.find((k) => /expense|opex|spend/i.test(k))
  const profCol = roles.profit || keys.find((k) => /profit|net_income/i.test(k))
  const refCol = roles.refund || keys.find((k) => /refund|return_amount/i.test(k))
  const qtyCol = roles.quantity || keys.find((k) => /qty|quantity|units/i.test(k))

  if (!dateCol) {
    return { supported: false, reason: 'Root-cause period comparison requires a date/period column.' }
  }

  // Group records by period
  const periodTotals = new Map()
  const rowsByPeriod = new Map()
  for (const r of rows) {
    const p = toPeriod(r[dateCol])
    if (!p) continue
    const rev = (revCol ? num(r[revCol]) : 0) - (refCol ? Math.max(0, num(r[refCol])) : 0)
    const qty = qtyCol ? Math.max(0, num(r[qtyCol])) : 1
    const rawCogs = cogsCol ? num(r[cogsCol]) : 0
    const cogs = /unit_cost/i.test(cogsCol || '') && qtyCol ? rawCogs * Math.max(1, qty) : rawCogs
    const opex = opexCol ? num(r[opexCol]) : 0
    const profit = profCol ? num(r[profCol]) : rev - cogs - opex

    const cur = periodTotals.get(p) || { period: p, revenue: 0, cogs: 0, opex: 0, profit: 0, refunds: 0, qty: 0, orders: 0 }
    cur.revenue += rev
    cur.cogs += cogs
    cur.opex += opex
    cur.profit += profit
    cur.refunds += refCol ? Math.max(0, num(r[refCol])) : 0
    cur.qty += qty
    cur.orders += 1
    periodTotals.set(p, cur)

    if (!rowsByPeriod.has(p)) rowsByPeriod.set(p, [])
    rowsByPeriod.get(p).push({ ...r, _rev: rev, _cogs: cogs, _opex: opex, _profit: profit, _qty: qty })
  }

  // Include separate expenses table in period totals if present
  if (expenseModel) {
    const expLoaded = await loadRowsWithJoins({ target, tableName: expenseModel.tableName, tables, relationships, limit: 10000 })
    const eRoles = expenseModel.roles || {}
    const eKeys = Object.keys(expLoaded.rows[0] || {})
    const eDate = eRoles.date || eKeys.find((k) => /date|month|created_at/i.test(k))
    const eAmt = eRoles.operating_expense || eRoles.cogs || eRoles.revenue || eKeys.find((k) => /amount|expense|cost|spend/i.test(k))
    if (eDate && eAmt) {
      for (const er of expLoaded.rows) {
        const p = toPeriod(er[eDate])
        if (!p || !periodTotals.has(p)) continue
        const amt = Math.max(0, num(er[eAmt]))
        const pt = periodTotals.get(p)
        pt.opex += amt
        pt.profit -= amt
      }
    }
  }

  const periods = Array.from(periodTotals.keys()).sort()
  if (periods.length < 2) {
    return {
      supported: false,
      reason: `At least 2 chronological periods are needed for root-cause comparison (found ${periods.length}).`
    }
  }

  const currentPeriod = options.currentPeriod && periodTotals.has(options.currentPeriod) ? options.currentPeriod : periods[periods.length - 1]
  const curIdx = periods.indexOf(currentPeriod)
  const baselinePeriod = options.baselinePeriod && periodTotals.has(options.baselinePeriod)
    ? options.baselinePeriod
    : periods[Math.max(0, curIdx - 1)]

  if (currentPeriod === baselinePeriod) {
    return { supported: false, reason: 'Baseline period and current period must differ.' }
  }

  const cur = periodTotals.get(currentPeriod)
  const base = periodTotals.get(baselinePeriod)

  const targetField =
    requestedMetric === 'revenue' || (!profCol && !cogsCol && !opexCol && !expenseModel)
      ? 'revenue'
      : requestedMetric === 'expenses' || requestedMetric === 'opex'
      ? 'opex'
      : 'profit'

  const curVal = cur[targetField]
  const baseVal = base[targetField]
  const delta = curVal - baseVal
  const deltaPct = Math.abs(baseVal) > 1e-9 ? Number(((delta / Math.abs(baseVal)) * 100).toFixed(1)) : null

  // 1. Profit / P&L Bridge
  const profitBridge = [
    { step: `Baseline (${baselinePeriod})`, value: round2(base.profit), type: 'base' },
    { step: 'Revenue Change', value: round2(cur.revenue - base.revenue), type: cur.revenue >= base.revenue ? 'positive' : 'negative' },
    { step: 'COGS Impact', value: round2(-(cur.cogs - base.cogs)), type: cur.cogs <= base.cogs ? 'positive' : 'negative' },
    { step: 'OpEx Impact', value: round2(-(cur.opex - base.opex)), type: cur.opex <= base.opex ? 'positive' : 'negative' },
    { step: `Current (${currentPeriod})`, value: round2(cur.profit), type: 'total' }
  ]

  // 2. Price vs Volume decomposition for Revenue
  const q0 = base.qty || base.orders
  const q1 = cur.qty || cur.orders
  const p0 = q0 > 0 ? base.revenue / q0 : 0
  const p1 = q1 > 0 ? cur.revenue / q1 : 0
  const volumeEffect = (q1 - q0) * p0
  const priceMixEffect = q1 * (p1 - p0)

  const priceVolumeBreakdown = {
    baselineUnits: Math.round(q0),
    currentUnits: Math.round(q1),
    baselineAvgPrice: round2(p0),
    currentAvgPrice: round2(p1),
    volumeEffect: round2(volumeEffect),
    priceMixEffect: round2(priceMixEffect),
    totalRevenueDelta: round2(cur.revenue - base.revenue)
  }

  // 3. Dimensional Contribution Analysis
  const candidateDims = [
    roles.product_id,
    roles.category,
    roles.channel,
    roles.region,
    roles.customer_id,
    roles.status
  ].filter((c, i, arr) => c && arr.indexOf(c) === i)

  const curRows = rowsByPeriod.get(currentPeriod) || []
  const baseRows = rowsByPeriod.get(baselinePeriod) || []

  const rowMetricKey = targetField === 'revenue' ? '_rev' : targetField === 'opex' ? '_opex' : '_profit'
  const dimensionalDrivers = []

  for (const dim of candidateDims) {
    const map = new Map()
    for (const r of baseRows) {
      const k = String(r[dim] ?? 'Unknown').trim() || 'Unknown'
      const curE = map.get(k) || { segment: k, baseValue: 0, curValue: 0 }
      curE.baseValue += r[rowMetricKey]
      map.set(k, curE)
    }
    for (const r of curRows) {
      const k = String(r[dim] ?? 'Unknown').trim() || 'Unknown'
      const curE = map.get(k) || { segment: k, baseValue: 0, curValue: 0 }
      curE.curValue += r[rowMetricKey]
      map.set(k, curE)
    }

    const segments = Array.from(map.values())
      .map((s) => {
        const d = s.curValue - s.baseValue
        return {
          dimension: dim,
          segment: s.segment,
          baselineValue: round2(s.baseValue),
          currentValue: round2(s.curValue),
          delta: round2(d),
          shareOfChangePct: Math.abs(delta) > 1e-6 ? Number(((d / Math.abs(delta)) * 100).toFixed(1)) : 0
        }
      })
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))

    if (segments.length > 0) {
      dimensionalDrivers.push({
        dimension: dim,
        topDrags: segments.filter((s) => s.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 5),
        topGains: segments.filter((s) => s.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 5),
        allSegments: segments.slice(0, 10)
      })
    }
  }

  // Build plain-English executive summary
  const allDrags = dimensionalDrivers.flatMap((d) => d.topDrags).sort((a, b) => a.delta - b.delta)
  const allGains = dimensionalDrivers.flatMap((d) => d.topGains).sort((a, b) => b.delta - a.delta)
  const primaryDrag = allDrags[0]
  const primaryGain = allGains[0]

  const summaryParts = [
    `${targetField.toUpperCase()} moved from ${round2(baseVal).toLocaleString()} (${baselinePeriod}) to ${round2(curVal).toLocaleString()} (${currentPeriod}), a change of ${delta >= 0 ? '+' : ''}${round2(delta).toLocaleString()}${deltaPct !== null ? ` (${deltaPct >= 0 ? '+' : ''}${deltaPct}%)` : ''}.`
  ]
  if (targetField === 'profit') {
    const revD = round2(cur.revenue - base.revenue)
    const costD = round2(cur.cogs - base.cogs + (cur.opex - base.opex))
    summaryParts.push(`Revenue contributed ${revD >= 0 ? '+' : ''}${revD.toLocaleString()} while total costs/expenses shifted by ${costD >= 0 ? '+' : ''}${costD.toLocaleString()}.`)
  } else if (targetField === 'revenue') {
    summaryParts.push(`Volume shift accounted for ${volumeEffect >= 0 ? '+' : ''}${round2(volumeEffect).toLocaleString()} and avg price/mix accounted for ${priceMixEffect >= 0 ? '+' : ''}${round2(priceMixEffect).toLocaleString()}.`)
  }
  if (primaryDrag) {
    summaryParts.push(`Largest negative driver: ${primaryDrag.dimension} = "${primaryDrag.segment}" (${primaryDrag.delta.toLocaleString()}).`)
  }
  if (primaryGain) {
    summaryParts.push(`Largest positive offset: ${primaryGain.dimension} = "${primaryGain.segment}" (+${primaryGain.delta.toLocaleString()}).`)
  }

  return {
    supported: true,
    tableName: salesModel.tableName,
    metricAnalyzed: targetField,
    availablePeriods: periods,
    baselinePeriod,
    currentPeriod,
    baselineValue: round2(baseVal),
    currentValue: round2(curVal),
    delta: round2(delta),
    deltaPct,
    direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat',
    explanation: summaryParts.join(' '),
    profitBridge,
    priceVolumeBreakdown,
    dimensionalDrivers,
    topNegativeDrivers: allDrags.slice(0, 6),
    topPositiveDrivers: allGains.slice(0, 6)
  }
}
