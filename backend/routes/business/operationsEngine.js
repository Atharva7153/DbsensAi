import { extractNumericValue } from './statisticsEngine.js'
import { loadRowsWithJoins } from './federatedQueryEngine.js'
import { pickTableForDomain } from './semanticModelEngine.js'

function num(v) {
  const n = extractNumericValue(v)
  return n === null ? 0 : n
}

function round2(v) {
  return Number((Number(v) || 0).toFixed(2))
}

function quantileSorted(sorted, q) {
  if (!sorted.length) return 0
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.min(sorted.length - 1, lo + 1)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Operations & Efficiency Engine:
 * - Inventory health (stockouts, overstock / tied-up capital)
 * - Cycle time & SLA bottlenecks (order -> fulfillment / lead time)
 * - Defect / waste / return rates
 * - Resource / staff / store productivity
 */
export async function computeOperationsEfficiency(ctx) {
  const { target, tables, relationships, semanticModel } = ctx
  if (!tables || tables.length === 0) {
    return { supported: false, reason: 'No tables available.' }
  }

  const allModels = Object.values(semanticModel?.tables || {})
  const inventoryModel = allModels.find((m) => m.domain === 'inventory' || m.roles?.stock_on_hand)
  const opsModel =
    allModels.find((m) => m.domain === 'operations' || m.roles?.lead_time_days || m.roles?.defect_count || m.roles?.fulfillment_date) ||
    allModels.find((m) => m.domain === 'sales' && m.roles?.revenue) ||
    pickTableForDomain(semanticModel, ['operations', 'sales', 'general'])

  // 1. Inventory & Supply Chain Diagnostics
  let inventory = { available: false, stockoutRisks: [], overstockItems: [], summary: {} }
  if (inventoryModel) {
    const { rows } = await loadRowsWithJoins({ target, tableName: inventoryModel.tableName, tables, relationships, limit: 10000 })
    const r = inventoryModel.roles || {}
    const keys = Object.keys(rows[0] || {})
    const stockCol = r.stock_on_hand || keys.find((k) => /stock|on_hand|inventory/i.test(k))
    const reorderCol = r.reorder_level || keys.find((k) => /reorder|min_stock|safety/i.test(k))
    const costCol = r.cogs || r.unit_price || keys.find((k) => /cost|price|value/i.test(k))
    const itemCol = r.product_id || r.category || keys.find((k) => /product|sku|item|name/i.test(k))
    const leadCol = r.lead_time_days

    if (stockCol && rows.length > 0) {
      let totalUnits = 0
      let totalStockValue = 0
      const stockoutRisks = []
      const overstockItems = []

      for (const row of rows) {
        const stock = Math.max(0, num(row[stockCol]))
        const reorder = reorderCol ? Math.max(0, num(row[reorderCol])) : 10
        const unitCost = costCol ? Math.max(0, num(row[costCol])) : 0
        const item = String((itemCol && row[itemCol]) || 'Item').trim()
        const leadDays = leadCol ? num(row[leadCol]) : null

        totalUnits += stock
        totalStockValue += stock * unitCost

        if (stock <= reorder) {
          stockoutRisks.push({
            item,
            stockOnHand: stock,
            reorderLevel: reorder,
            leadTimeDays: leadDays,
            status: stock === 0 ? 'Out of Stock' : 'Low Stock'
          })
        } else if (reorder > 0 && stock >= reorder * 5) {
          overstockItems.push({
            item,
            stockOnHand: stock,
            reorderLevel: reorder,
            tiedCapital: round2(stock * unitCost)
          })
        }
      }

      inventory = {
        available: true,
        tableName: inventoryModel.tableName,
        summary: {
          skuCount: rows.length,
          totalUnits: Math.round(totalUnits),
          totalStockValue: round2(totalStockValue),
          stockoutRiskCount: stockoutRisks.length,
          overstockCount: overstockItems.length
        },
        stockoutRisks: stockoutRisks.slice(0, 12),
        overstockItems: overstockItems.sort((a, b) => b.tiedCapital - a.tiedCapital).slice(0, 12)
      }
    }
  }

  // 2. Process Bottlenecks, Cycle Time, Defects & Resource Productivity
  let bottlenecks = { available: false, statusBreakdown: [], supplierPerformance: [], summary: {} }
  let qualityEfficiency = { available: false, bySegment: [], summary: {} }
  let productivity = { available: false, dimension: null, leaderboard: [] }

  if (opsModel) {
    const { rows } = await loadRowsWithJoins({ target, tableName: opsModel.tableName, tables, relationships, limit: 12000 })
    const r = opsModel.roles || {}
    const keys = Object.keys(rows[0] || {})
    const dateCol = r.date
    const fulfCol = r.fulfillment_date
    const leadCol = r.lead_time_days
    const statusCol = r.status
    const supCol = r.supplier_id
    const defectCol = r.defect_count
    const qtyCol = r.quantity
    const revCol = r.revenue
    const empCol = r.employee_id || r.channel || r.region
    const lineCol = r.channel || r.product_id || r.category || r.supplier_id

    // Cycle times
    const cycleTimes = []
    const supTimes = new Map()
    const statusMap = new Map()
    let delayedCount = 0

    for (const row of rows) {
      let ct = null
      if (leadCol && row[leadCol] != null) {
        ct = num(row[leadCol])
      } else if (dateCol && fulfCol && row[dateCol] && row[fulfCol]) {
        const d1 = Date.parse(String(row[dateCol]).slice(0, 10))
        const d2 = Date.parse(String(row[fulfCol]).slice(0, 10))
        if (!Number.isNaN(d1) && !Number.isNaN(d2) && d2 >= d1) {
          ct = (d2 - d1) / 86400000
        }
      }

      if (ct !== null && Number.isFinite(ct) && ct >= 0) {
        cycleTimes.push(ct)
        if (ct > 7) delayedCount++
        if (supCol && row[supCol]) {
          const sName = String(row[supCol]).trim()
          const s = supTimes.get(sName) || { supplier: sName, sum: 0, count: 0, max: 0 }
          s.sum += ct
          s.count += 1
          if (ct > s.max) s.max = ct
          supTimes.set(sName, s)
        }
      }

      if (statusCol && row[statusCol] != null) {
        const st = String(row[statusCol]).trim() || 'Unknown'
        statusMap.set(st, (statusMap.get(st) || 0) + 1)
      }
    }

    if (cycleTimes.length > 0 || statusMap.size > 0) {
      const sortedCt = [...cycleTimes].sort((a, b) => a - b)
      const avgCt = cycleTimes.length > 0 ? cycleTimes.reduce((a, b) => a + b, 0) / cycleTimes.length : null
      const p90Ct = cycleTimes.length > 0 ? quantileSorted(sortedCt, 0.9) : null

      bottlenecks = {
        available: true,
        tableName: opsModel.tableName,
        summary: {
          recordsAnalyzed: rows.length,
          avgCycleTimeDays: avgCt !== null ? round2(avgCt) : null,
          p90CycleTimeDays: p90Ct !== null ? round2(p90Ct) : null,
          slaBreachCount: delayedCount,
          slaBreachPct: cycleTimes.length > 0 ? Number(((delayedCount / cycleTimes.length) * 100).toFixed(1)) : null
        },
        statusBreakdown: Array.from(statusMap.entries())
          .map(([status, count]) => ({
            status,
            count,
            sharePct: Number(((count / Math.max(1, rows.length)) * 100).toFixed(1))
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        supplierPerformance: Array.from(supTimes.values())
          .map((s) => ({
            supplier: s.supplier,
            avgLeadTime: round2(s.sum / s.count),
            maxLeadTime: round2(s.max),
            orders: s.count
          }))
          .sort((a, b) => b.avgLeadTime - a.avgLeadTime)
          .slice(0, 10)
      }
    }

    // Defect / Waste / Return efficiency
    if (defectCol || r.refund) {
      const defKey = defectCol || r.refund
      let totalDef = 0
      let totalVol = 0
      const segMap = new Map()

      for (const row of rows) {
        const dVal = Math.max(0, num(row[defKey]))
        const vol = defectCol && qtyCol ? Math.max(1, num(row[qtyCol])) : revCol ? Math.max(1, num(row[revCol])) : 1
        totalDef += dVal
        totalVol += vol

        const segName = String((lineCol && row[lineCol]) || 'General').trim() || 'General'
        const cur = segMap.get(segName) || { segment: segName, wasteOrDefects: 0, volume: 0, records: 0 }
        cur.wasteOrDefects += dVal
        cur.volume += vol
        cur.records += 1
        segMap.set(segName, cur)
      }

      qualityEfficiency = {
        available: true,
        metric: defKey,
        summary: {
          totalWasteOrDefects: round2(totalDef),
          ratePct: totalVol > 0 ? Number(((totalDef / totalVol) * 100).toFixed(2)) : 0
        },
        bySegment: Array.from(segMap.values())
          .map((s) => ({
            ...s,
            wasteOrDefects: round2(s.wasteOrDefects),
            ratePct: s.volume > 0 ? Number(((s.wasteOrDefects / s.volume) * 100).toFixed(2)) : 0
          }))
          .sort((a, b) => b.wasteOrDefects - a.wasteOrDefects)
          .slice(0, 10)
      }
    }

    // Productivity leaderboard (rep / provider / store / channel)
    if (empCol && (revCol || qtyCol)) {
      const pMap = new Map()
      for (const row of rows) {
        const key = String(row[empCol] ?? 'Unassigned').trim() || 'Unassigned'
        const cur = pMap.get(key) || { entity: key, output: 0, volume: 0, tasks: 0 }
        cur.output += revCol ? num(row[revCol]) : 0
        cur.volume += qtyCol ? num(row[qtyCol]) : 1
        cur.tasks += 1
        pMap.set(key, cur)
      }
      const list = Array.from(pMap.values())
        .map((p) => ({
          ...p,
          output: round2(p.output),
          volume: round2(p.volume),
          avgPerTask: round2((revCol ? p.output : p.volume) / Math.max(1, p.tasks))
        }))
        .sort((a, b) => b.output - a.output || b.volume - a.volume)
      if (list.length >= 2) {
        productivity = {
          available: true,
          dimension: empCol,
          leaderboard: list.slice(0, 12)
        }
      }
    }
  }

  return {
    supported: inventory.available || bottlenecks.available || qualityEfficiency.available || productivity.available,
    inventory,
    bottlenecks,
    qualityEfficiency,
    productivity
  }
}
