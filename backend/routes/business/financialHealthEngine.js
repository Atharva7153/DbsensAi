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

function pctChange(cur, prev) {
  if (prev === null || prev === undefined || Math.abs(prev) < 1e-9) return null
  return Number((((cur - prev) / Math.abs(prev)) * 100).toFixed(1))
}

function round2(v) {
  return Number((Number(v) || 0).toFixed(2))
}

/**
 * Compute comprehensive P&L, Financial Health Score, Expense Breakdown,
 * Product/Segment Profitability, and Loss & Leakage Detection across single or multi-table sources.
 */
export async function computeFinancialHealth(ctx, options = {}) {
  const { target, tables, relationships, semanticModel } = ctx
  if (!tables || tables.length === 0) {
    return { supported: false, reason: 'No dataset tables available in workspace.' }
  }

  const allModels = Object.values(semanticModel?.tables || {})
  const salesModel =
    (options.tableName ? semanticModel?.tables?.[options.tableName] : null) ||
    allModels.find((m) => m.domain === 'sales' && m.roles?.revenue) ||
    allModels.find((m) => m.roles?.revenue) ||
    pickTableForDomain(semanticModel, ['sales', 'general'])

  const expenseModel =
    allModels.find((m) => m.domain === 'expenses' && (m.roles?.operating_expense || m.roles?.cogs || m.roles?.revenue)) ||
    allModels.find((m) => m.tableName !== salesModel?.tableName && m.roles?.operating_expense) ||
    null

  if (!salesModel && !expenseModel) {
    return { supported: false, reason: 'No numeric financial columns (revenue, cost, profit, or expenses) detected.' }
  }

  const salesLoaded = salesModel
    ? await loadRowsWithJoins({ target, tableName: salesModel.tableName, tables, relationships, limit: 15000 })
    : { rows: [], joinedTables: [] }
  const expenseLoaded = expenseModel
    ? await loadRowsWithJoins({ target, tableName: expenseModel.tableName, tables, relationships, limit: 15000 })
    : { rows: [], joinedTables: [] }

  const sRoles = salesModel?.roles || {}
  const eRoles = expenseModel?.roles || {}

  // Resolve joined columns if cost/category came from a joined product/category dimension
  const salesSampleKeys = salesLoaded.rows.length > 0 ? Object.keys(salesLoaded.rows[0]) : []
  const revCol = sRoles.revenue || salesSampleKeys.find((k) => /revenue|sales|amount|gmv|total/i.test(k) && !/id$/i.test(k))
  const profCol = sRoles.profit || salesSampleKeys.find((k) => /profit|net_income|ebitda/i.test(k))
  const cogsCol = sRoles.cogs || salesSampleKeys.find((k) => /cogs|unit_cost|product_cost|food_cost|material_cost|cost/i.test(k) && !/id$/i.test(k))
  const opexInSalesCol = sRoles.operating_expense || salesSampleKeys.find((k) => /expense|opex|overhead|spend/i.test(k))
  const discCol = sRoles.discount || salesSampleKeys.find((k) => /discount/i.test(k))
  const refCol = sRoles.refund || salesSampleKeys.find((k) => /refund|return_amount/i.test(k))
  const qtyCol = sRoles.quantity || salesSampleKeys.find((k) => /qty|quantity|units/i.test(k))
  const sDateCol = sRoles.date || salesSampleKeys.find((k) => /date|month|created_at/i.test(k))
  const prodCol = sRoles.product_id || salesSampleKeys.find((k) => /product|item|sku|service|menu/i.test(k) && !/id$/i.test(k)) || sRoles.category
  const catCol = sRoles.category || salesSampleKeys.find((k) => /category|department|segment/i.test(k))
  const custCol = sRoles.customer_id || salesSampleKeys.find((k) => /customer|client|account/i.test(k))
  const chCol = sRoles.channel || sRoles.region

  let grossRevenue = 0
  let totalDiscounts = 0
  let totalRefunds = 0
  let totalCogs = 0
  let inlineOpex = 0
  let explicitProfitSum = 0
  let hasExplicitProfit = Boolean(profCol)

  const monthlyMap = new Map()
  const itemMap = new Map()
  const channelRefundMap = new Map()
  const lossRecords = []

  const ensurePeriod = (p) => {
    const key = p || 'All'
    if (!monthlyMap.has(key)) {
      monthlyMap.set(key, { period: key, revenue: 0, cogs: 0, operatingExpenses: 0, discounts: 0, refunds: 0, grossProfit: 0, netProfit: 0, orders: 0 })
    }
    return monthlyMap.get(key)
  }

  for (let idx = 0; idx < salesLoaded.rows.length; idx++) {
    const r = salesLoaded.rows[idx]
    const rev = revCol ? num(r[revCol]) : 0
    const disc = discCol ? Math.max(0, num(r[discCol])) : 0
    const ref = refCol ? Math.max(0, num(r[refCol])) : 0
    const qty = qtyCol ? Math.max(1, num(r[qtyCol]) || 1) : 1

    // If joined cogs column is unit_cost, multiply by quantity; otherwise treat as line cost
    let rowCogs = 0
    if (cogsCol) {
      const rawCost = num(r[cogsCol])
      rowCogs = /unit_cost/i.test(cogsCol) && qtyCol ? rawCost * qty : rawCost
    }
    const rowOpex = opexInSalesCol ? num(r[opexInSalesCol]) : 0
    const rowExplicitProf = profCol ? num(r[profCol]) : null

    const netRev = rev - ref
    const rowProfit = rowExplicitProf !== null ? rowExplicitProf : netRev - rowCogs - rowOpex

    grossRevenue += rev
    totalDiscounts += disc
    totalRefunds += ref
    totalCogs += rowCogs
    inlineOpex += rowOpex
    if (rowExplicitProf !== null) explicitProfitSum += rowExplicitProf

    const period = sDateCol ? toPeriod(r[sDateCol]) : null
    const mp = ensurePeriod(period)
    mp.revenue += netRev
    mp.cogs += rowCogs
    mp.operatingExpenses += rowOpex
    mp.discounts += disc
    mp.refunds += ref
    mp.grossProfit += netRev - rowCogs
    mp.netProfit += rowProfit
    mp.orders += 1

    const itemName = String((prodCol && r[prodCol]) || (catCol && r[catCol]) || 'General').trim() || 'General'
    const it = itemMap.get(itemName) || { name: itemName, revenue: 0, cost: 0, profit: 0, discounts: 0, refunds: 0, units: 0, orders: 0 }
    it.revenue += netRev
    it.cost += rowCogs + rowOpex
    it.profit += rowProfit
    it.discounts += disc
    it.refunds += ref
    it.units += qty
    it.orders += 1
    itemMap.set(itemName, it)

    if (chCol) {
      const ch = String(r[chCol] ?? 'Unknown').trim() || 'Unknown'
      const cm = channelRefundMap.get(ch) || { channel: ch, revenue: 0, refunds: 0, discounts: 0, orders: 0 }
      cm.revenue += rev
      cm.refunds += ref
      cm.discounts += disc
      cm.orders += 1
      channelRefundMap.set(ch, cm)
    }

    if ((rowProfit < 0 || rev < 0) && lossRecords.length < 25) {
      lossRecords.push({
        type: rev < 0 ? 'Negative Revenue / Chargeback' : 'Negative Margin Transaction',
        entity: itemName,
        customer: custCol ? r[custCol] : null,
        period: period || 'N/A',
        revenue: round2(rev),
        cost: round2(rowCogs + rowOpex),
        lossAmount: round2(Math.min(rowProfit, rev))
      })
    }
  }

  // Process separate Expenses table (if present)
  let separateExpensesTotal = 0
  const expenseCategoriesMap = new Map()
  const vendorBillCount = new Map()
  const duplicateExpenseAlerts = []

  if (expenseModel && expenseLoaded.rows.length > 0) {
    const eKeys = Object.keys(expenseLoaded.rows[0] || {})
    const eAmtCol = eRoles.operating_expense || eRoles.cogs || eRoles.revenue || eKeys.find((k) => /amount|expense|cost|spend|total/i.test(k) && !/id$/i.test(k))
    const eCatCol = eRoles.category || eKeys.find((k) => /category|type|department|cost_center|account/i.test(k))
    const eVendorCol = eRoles.supplier_id || eKeys.find((k) => /vendor|supplier|payee|merchant/i.test(k))
    const eDateCol = eRoles.date || eKeys.find((k) => /date|month|created_at/i.test(k))

    for (const r of expenseLoaded.rows) {
      const amt = eAmtCol ? Math.max(0, num(r[eAmtCol])) : 0
      separateExpensesTotal += amt
      const p = eDateCol ? toPeriod(r[eDateCol]) : null
      const mp = ensurePeriod(p)
      mp.operatingExpenses += amt
      mp.netProfit -= amt

      const cat = String((eCatCol && r[eCatCol]) || 'Operating Expense').trim() || 'Operating Expense'
      const curCat = expenseCategoriesMap.get(cat) || { category: cat, amount: 0, count: 0, periods: new Map() }
      curCat.amount += amt
      curCat.count += 1
      if (p) curCat.periods.set(p, (curCat.periods.get(p) || 0) + amt)
      expenseCategoriesMap.set(cat, curCat)

      if (eVendorCol && eDateCol && amt > 0) {
        const sig = `${r[eVendorCol]}|${amt.toFixed(2)}|${String(r[eDateCol]).slice(0, 10)}`
        vendorBillCount.set(sig, (vendorBillCount.get(sig) || 0) + 1)
        if (vendorBillCount.get(sig) === 2 && duplicateExpenseAlerts.length < 10) {
          duplicateExpenseAlerts.push({
            type: 'Potential Duplicate Expense Bill',
            entity: String(r[eVendorCol]),
            period: String(r[eDateCol]).slice(0, 10),
            lossAmount: round2(-amt)
          })
        }
      }
    }
  } else if (inlineOpex > 0 || totalCogs > 0) {
    // Derive cost breakdown from inline categories when no separate expenses table exists
    for (const it of itemMap.values()) {
      if (it.cost > 0) {
        expenseCategoriesMap.set(it.name, { category: it.name, amount: it.cost, count: it.orders, periods: new Map() })
      }
    }
  }

  const netRevenue = grossRevenue - totalRefunds
  const totalOperatingExpenses = inlineOpex + separateExpensesTotal
  const totalExpenses = totalCogs + totalOperatingExpenses
  const grossProfit = netRevenue - totalCogs
  const netProfit = hasExplicitProfit && separateExpensesTotal === 0 ? explicitProfitSum : netRevenue - totalExpenses
  const grossMarginPct = netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0
  const netMarginPct = netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0
  const expenseRatioPct = netRevenue > 0 ? (totalExpenses / netRevenue) * 100 : 0

  // Sort chronological P&L
  const pnlTimeline = Array.from(monthlyMap.values())
    .filter((m) => m.period !== 'All')
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((m) => ({
      ...m,
      revenue: round2(m.revenue),
      cogs: round2(m.cogs),
      operatingExpenses: round2(m.operatingExpenses),
      totalCosts: round2(m.cogs + m.operatingExpenses),
      grossProfit: round2(m.grossProfit),
      netProfit: round2(m.netProfit),
      netMarginPct: m.revenue > 0 ? Number(((m.netProfit / m.revenue) * 100).toFixed(1)) : 0
    }))

  let revenueGrowthPct = null
  let expenseGrowthPct = null
  let profitGrowthPct = null
  if (pnlTimeline.length >= 2) {
    const prev = pnlTimeline[pnlTimeline.length - 2]
    const cur = pnlTimeline[pnlTimeline.length - 1]
    revenueGrowthPct = pctChange(cur.revenue, prev.revenue)
    expenseGrowthPct = pctChange(cur.totalCosts, prev.totalCosts)
    profitGrowthPct = pctChange(cur.netProfit, prev.netProfit)
  }

  // Expense breakdown
  const biggestExpenses = Array.from(expenseCategoriesMap.values())
    .map((e) => {
      const sortedPeriods = Array.from(e.periods.entries()).sort((a, b) => a[0].localeCompare(b[0]))
      const momPct = sortedPeriods.length >= 2
        ? pctChange(sortedPeriods[sortedPeriods.length - 1][1], sortedPeriods[sortedPeriods.length - 2][1])
        : null
      return {
        category: e.category,
        amount: round2(e.amount),
        sharePct: totalExpenses > 0 ? Number(((e.amount / totalExpenses) * 100).toFixed(1)) : 0,
        transactions: e.count,
        momGrowthPct: momPct
      }
    })
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 12)

  // Product / service profitability ranking & loss-makers
  const profitabilityByItem = Array.from(itemMap.values())
    .map((it) => ({
      name: it.name,
      revenue: round2(it.revenue),
      cost: round2(it.cost),
      profit: round2(it.profit),
      marginPct: it.revenue > 0 ? Number(((it.profit / it.revenue) * 100).toFixed(1)) : 0,
      discounts: round2(it.discounts),
      refunds: round2(it.refunds),
      refundRatePct: it.revenue + it.refunds > 0 ? Number(((it.refunds / (it.revenue + it.refunds)) * 100).toFixed(1)) : 0,
      units: Math.round(it.units),
      orders: it.orders
    }))
    .sort((a, b) => b.profit - a.profit)

  const lossMakingItems = profitabilityByItem.filter((it) => it.profit < 0 || it.marginPct < 0)
  const highRefundItems = profitabilityByItem.filter((it) => it.refundRatePct >= 10 && it.refunds > 0)
  const highDiscountItems = profitabilityByItem.filter((it) => it.revenue > 0 && (it.discounts / (it.revenue + it.discounts)) >= 0.2)

  const channelLeakage = Array.from(channelRefundMap.values())
    .map((c) => ({
      channel: c.channel,
      revenue: round2(c.revenue),
      refunds: round2(c.refunds),
      discounts: round2(c.discounts),
      refundRatePct: c.revenue > 0 ? Number(((c.refunds / c.revenue) * 100).toFixed(1)) : 0
    }))
    .filter((c) => c.refunds > 0 || c.discounts > 0)
    .sort((a, b) => b.refunds + b.discounts - (a.refunds + a.discounts))

  const totalLossExposure = round2(
    lossMakingItems.reduce((acc, it) => acc + Math.abs(Math.min(0, it.profit)), 0) +
    totalRefunds +
    (totalDiscounts > netRevenue * 0.15 ? totalDiscounts - netRevenue * 0.15 : 0)
  )

  // Financial Health Score (0-100)
  const hasCostData = totalExpenses > 0
  const profitabilityScore = hasCostData
    ? Math.max(0, Math.min(100, 50 + netMarginPct * 2))
    : 65
  const growthScore = revenueGrowthPct !== null
    ? Math.max(0, Math.min(100, 65 + revenueGrowthPct * 1.2))
    : 65
  const expenseControlScore = !hasCostData
    ? 65
    : expenseGrowthPct !== null && revenueGrowthPct !== null
    ? Math.max(0, Math.min(100, 75 + (revenueGrowthPct - expenseGrowthPct) * 1.2))
    : Math.max(0, Math.min(100, 100 - Math.max(0, expenseRatioPct - 55)))
  const leakagePct = grossRevenue > 0 ? ((totalRefunds + totalDiscounts) / grossRevenue) * 100 : 0
  const leakageControlScore = Math.max(0, Math.min(100, 100 - leakagePct * 2.5 - lossMakingItems.length * 4))

  const financialHealthScore = Number(
    (
      profitabilityScore * 0.35 +
      growthScore * 0.25 +
      expenseControlScore * 0.25 +
      leakageControlScore * 0.15
    ).toFixed(1)
  )

  const healthGrade =
    financialHealthScore >= 80 ? 'Strong' :
    financialHealthScore >= 60 ? 'Healthy' :
    financialHealthScore >= 40 ? 'Watch' : 'At Risk'

  return {
    supported: true,
    tablesUsed: {
      salesTable: salesModel?.tableName || null,
      joinedSalesTables: salesLoaded.joinedTables,
      expensesTable: expenseModel?.tableName || null
    },
    hasCostData,
    financialHealthScore,
    healthGrade,
    scoreBreakdown: {
      profitability: round2(profitabilityScore),
      growth: round2(growthScore),
      expenseControl: round2(expenseControlScore),
      leakageControl: round2(leakageControlScore)
    },
    summary: {
      grossRevenue: round2(grossRevenue),
      netRevenue: round2(netRevenue),
      totalCogs: round2(totalCogs),
      totalOperatingExpenses: round2(totalOperatingExpenses),
      totalExpenses: round2(totalExpenses),
      grossProfit: round2(grossProfit),
      netProfit: round2(netProfit),
      grossMarginPct: Number(grossMarginPct.toFixed(1)),
      netMarginPct: Number(netMarginPct.toFixed(1)),
      expenseRatioPct: Number(expenseRatioPct.toFixed(1)),
      totalDiscounts: round2(totalDiscounts),
      totalRefunds: round2(totalRefunds),
      revenueGrowthPct,
      expenseGrowthPct,
      profitGrowthPct,
      operatingLeveragePct:
        revenueGrowthPct !== null && expenseGrowthPct !== null
          ? Number((revenueGrowthPct - expenseGrowthPct).toFixed(1))
          : null
    },
    pnlTimeline,
    biggestExpenses,
    mostProfitable: profitabilityByItem.slice(0, 10),
    leastProfitable: [...profitabilityByItem].sort((a, b) => a.profit - b.profit).slice(0, 10),
    lossDetection: {
      totalLossExposure,
      lossMakingItems,
      highRefundItems,
      highDiscountItems,
      channelLeakage,
      duplicateExpenseAlerts,
      sampleLossTransactions: lossRecords
    }
  }
}
