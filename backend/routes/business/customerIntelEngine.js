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

function parseIsoMs(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  const ms = Date.parse(s.slice(0, 10))
  return Number.isNaN(ms) ? null : ms
}

function toMonth(raw) {
  const s = String(raw ?? '').trim()
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7)
  const dt = new Date(s)
  if (!Number.isNaN(dt.getTime())) {
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return null
}

function monthDiff(m1, m2) {
  const [y1, mo1] = m1.split('-').map(Number)
  const [y2, mo2] = m2.split('-').map(Number)
  return (y2 - y1) * 12 + (mo2 - mo1)
}

function scoreQuintile(sortedAsc, val, invert = false) {
  if (sortedAsc.length <= 1) return 3
  let idx = 0
  while (idx < sortedAsc.length - 1 && sortedAsc[idx] < val) idx++
  const pct = idx / Math.max(1, sortedAsc.length - 1)
  const raw = Math.min(5, Math.max(1, Math.floor(pct * 4.99) + 1))
  return invert ? 6 - raw : raw
}

function classifyRfmSegment(r, f, m) {
  if (r >= 4 && f >= 4 && m >= 4) return 'Champions'
  if (f >= 3 && m >= 3 && r >= 3) return 'Loyal Customers'
  if (r >= 4 && f <= 2) return 'New / Potential Loyalists'
  if (r <= 2 && (f >= 3 || m >= 4)) return 'At Risk VIPs'
  if (r === 2 && f <= 2) return 'Hibernating'
  if (r === 1) return 'Lost / Churned'
  return 'Needs Attention'
}

/**
 * Compute RFM Customer Segmentation, Cohort Retention Matrix, CLV,
 * At-Risk VIP Signals, and Market Basket Product Affinity.
 */
export async function computeCustomerIntelligence(ctx, options = {}) {
  const { target, tables, relationships, semanticModel } = ctx
  if (!tables || tables.length === 0) {
    return { supported: false, reason: 'No tables available.' }
  }

  const allModels = Object.values(semanticModel?.tables || {})
  const salesModel =
    (options.tableName ? semanticModel?.tables?.[options.tableName] : null) ||
    allModels.find((m) => (m.domain === 'sales' || m.roles?.revenue) && m.roles?.customer_id) ||
    allModels.find((m) => m.roles?.customer_id) ||
    pickTableForDomain(semanticModel, ['sales', 'customers', 'general'])

  if (!salesModel) {
    return { supported: false, reason: 'No customer-linked table found.' }
  }

  const { rows } = await loadRowsWithJoins({ target, tableName: salesModel.tableName, tables, relationships, limit: 15000 })
  if (rows.length === 0) {
    return { supported: false, reason: 'No rows available for customer analysis.' }
  }

  const r = salesModel.roles || {}
  const keys = Object.keys(rows[0] || {})
  const custCol = r.customer_id || keys.find((k) => /customer|client|account|buyer|member|patient/i.test(k))
  const nameCol = keys.find((k) => /(customer_name|client_name|account_name|buyer_name|name)/i.test(k) && k !== custCol)
  const revCol = r.revenue || keys.find((k) => /revenue|sales|amount|total|gmv/i.test(k) && !/id$/i.test(k))
  const dateCol = r.date || keys.find((k) => /date|created_at|month/i.test(k))
  const orderCol = r.order_id || keys.find((k) => /order_id|invoice_id|transaction_id/i.test(k))
  const prodCol = r.product_id || r.category || keys.find((k) => /product|item|sku|service|category/i.test(k))

  if (!custCol) {
    return {
      supported: false,
      reason: `No customer identifier column detected in '${salesModel.tableName}'. Map a customer column in Semantic Settings to unlock RFM & Cohort Retention.`
    }
  }

  let maxDateMs = 0
  const custMap = new Map()
  const orderProductsMap = new Map()

  for (const row of rows) {
    const cid = row[custCol]
    if (cid === null || cid === undefined || String(cid).trim() === '') continue
    const cKey = String(cid).trim()
    const rev = revCol ? Math.max(0, num(row[revCol])) : 1
    const ms = dateCol ? parseIsoMs(row[dateCol]) : null
    const mo = dateCol ? toMonth(row[dateCol]) : null
    if (ms && ms > maxDateMs) maxDateMs = ms

    const entry = custMap.get(cKey) || {
      customerId: cKey,
      customerName: nameCol && row[nameCol] ? String(row[nameCol]) : cKey,
      monetary: 0,
      ordersSet: new Set(),
      rowCount: 0,
      firstMs: ms,
      lastMs: ms,
      firstMonth: mo,
      monthsActive: new Set(),
      datesMs: [],
      products: new Map()
    }
    entry.monetary += rev
    entry.rowCount += 1
    if (orderCol && row[orderCol] != null) entry.ordersSet.add(String(row[orderCol]))
    if (ms) {
      if (!entry.firstMs || ms < entry.firstMs) entry.firstMs = ms
      if (!entry.lastMs || ms > entry.lastMs) entry.lastMs = ms
      entry.datesMs.push(ms)
    }
    if (mo) {
      if (!entry.firstMonth || mo < entry.firstMonth) entry.firstMonth = mo
      entry.monthsActive.add(mo)
    }
    if (prodCol && row[prodCol] != null) {
      const pName = String(row[prodCol]).trim()
      if (pName) entry.products.set(pName, (entry.products.get(pName) || 0) + rev)
    }
    custMap.set(cKey, entry)

    if (orderCol && prodCol && row[orderCol] != null && row[prodCol] != null) {
      const oKey = String(row[orderCol])
      const pVal = String(row[prodCol]).trim()
      if (pVal) {
        if (!orderProductsMap.has(oKey)) orderProductsMap.set(oKey, new Set())
        orderProductsMap.get(oKey).add(pVal)
      }
    }
  }

  const customers = Array.from(custMap.values())
  if (customers.length === 0) {
    return { supported: false, reason: 'No valid customer records found.' }
  }

  const refMs = maxDateMs || Date.now()
  for (const c of customers) {
    c.frequency = c.ordersSet.size > 0 ? c.ordersSet.size : c.rowCount
    c.recencyDays = c.lastMs ? Math.max(0, Math.round((refMs - c.lastMs) / 86400000)) : 0
    c.avgOrderValue = c.frequency > 0 ? c.monetary / c.frequency : 0
    const sortedDates = [...c.datesMs].sort((a, b) => a - b)
    if (sortedDates.length >= 2) {
      const gaps = []
      for (let i = 1; i < sortedDates.length; i++) {
        const d = (sortedDates[i] - sortedDates[i - 1]) / 86400000
        if (d > 0) gaps.push(d)
      }
      c.avgIntervalDays = gaps.length > 0 ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 45
    } else {
      c.avgIntervalDays = 45
    }
  }

  const recVals = customers.map((c) => c.recencyDays).sort((a, b) => a - b)
  const freqVals = customers.map((c) => c.frequency).sort((a, b) => a - b)
  const monVals = customers.map((c) => c.monetary).sort((a, b) => a - b)

  const segmentAgg = new Map()
  const scoredCustomers = customers.map((c) => {
    const rScore = scoreQuintile(recVals, c.recencyDays, true)
    const fScore = scoreQuintile(freqVals, c.frequency, false)
    const mScore = scoreQuintile(monVals, c.monetary, false)
    const segment = classifyRfmSegment(rScore, fScore, mScore)
    const topProduct = Array.from(c.products.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || null

    const seg = segmentAgg.get(segment) || { segment, count: 0, revenue: 0, avgRecencySum: 0, avgFreqSum: 0 }
    seg.count += 1
    seg.revenue += c.monetary
    seg.avgRecencySum += c.recencyDays
    seg.avgFreqSum += c.frequency
    segmentAgg.set(segment, seg)

    return {
      customerId: c.customerId,
      customerName: c.customerName,
      recencyDays: c.recencyDays,
      frequency: c.frequency,
      monetary: round2(c.monetary),
      avgOrderValue: round2(c.avgOrderValue),
      rfmScore: `${rScore}${fScore}${mScore}`,
      segment,
      topProduct,
      churnRisk: c.frequency >= 2 && c.recencyDays > Math.max(45, c.avgIntervalDays * 2)
    }
  })

  const totalCustomerRev = customers.reduce((a, c) => a + c.monetary, 0)
  const rfmSegments = Array.from(segmentAgg.values())
    .map((s) => ({
      segment: s.segment,
      customers: s.count,
      customerSharePct: Number(((s.count / customers.length) * 100).toFixed(1)),
      revenue: round2(s.revenue),
      revenueSharePct: totalCustomerRev > 0 ? Number(((s.revenue / totalCustomerRev) * 100).toFixed(1)) : 0,
      avgRecencyDays: Math.round(s.avgRecencySum / s.count),
      avgFrequency: Number((s.avgFreqSum / s.count).toFixed(1))
    }))
    .sort((a, b) => b.revenue - a.revenue)

  const topCustomers = [...scoredCustomers].sort((a, b) => b.monetary - a.monetary).slice(0, 15)
  const atRiskVips = scoredCustomers
    .filter((c) => c.churnRisk || c.segment === 'At Risk VIPs')
    .sort((a, b) => b.monetary - a.monetary)
    .slice(0, 15)

  // Summary retention / LTV metrics
  const repeatCustomers = customers.filter((c) => c.frequency >= 2).length
  const repeatPurchaseRatePct = Number(((repeatCustomers / customers.length) * 100).toFixed(1))
  const avgClv = round2(totalCustomerRev / customers.length)
  const activeLast60d = customers.filter((c) => c.recencyDays <= 60).length
  const retentionRatePct = dateCol ? Number(((activeLast60d / customers.length) * 100).toFixed(1)) : repeatPurchaseRatePct
  const churnRatePct = Number((100 - retentionRatePct).toFixed(1))

  // Cohort Retention Matrix (monthly)
  const cohortMap = new Map()
  for (const c of customers) {
    if (!c.firstMonth) continue
    const ch = cohortMap.get(c.firstMonth) || { cohort: c.firstMonth, size: 0, offsets: new Map() }
    ch.size += 1
    for (const m of c.monthsActive) {
      const off = monthDiff(c.firstMonth, m)
      if (off >= 0 && off <= 11) {
        ch.offsets.set(off, (ch.offsets.get(off) || 0) + 1)
      }
    }
    cohortMap.set(c.firstMonth, ch)
  }

  const cohorts = Array.from(cohortMap.values())
    .sort((a, b) => a.cohort.localeCompare(b.cohort))
    .slice(-12)
    .map((ch) => {
      const retention = []
      for (let m = 0; m <= 6; m++) {
        const cnt = ch.offsets.get(m) || 0
        retention.push(Number(((cnt / Math.max(1, ch.size)) * 100).toFixed(1)))
      }
      return {
        cohort: ch.cohort,
        customers: ch.size,
        retentionPcts: retention
      }
    })

  // Product Affinity / Market Basket Co-occurrence
  const productCounts = new Map()
  const pairCounts = new Map()
  let multiItemOrders = 0

  for (const prodSet of orderProductsMap.values()) {
    const items = Array.from(prodSet).sort()
    for (const it of items) productCounts.set(it, (productCounts.get(it) || 0) + 1)
    if (items.length >= 2) {
      multiItemOrders++
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const key = `${items[i]}|||${items[j]}`
          pairCounts.set(key, (pairCounts.get(key) || 0) + 1)
        }
      }
    }
  }

  const totalOrders = Math.max(1, orderProductsMap.size)
  const marketBasket = Array.from(pairCounts.entries())
    .filter(([, cnt]) => cnt >= 2)
    .map(([key, cnt]) => {
      const [itemA, itemB] = key.split('|||')
      const pA = (productCounts.get(itemA) || 1) / totalOrders
      const pB = (productCounts.get(itemB) || 1) / totalOrders
      const pAB = cnt / totalOrders
      const lift = pA * pB > 0 ? Number((pAB / (pA * pB)).toFixed(2)) : 1
      return {
        itemA,
        itemB,
        coOccurrences: cnt,
        supportPct: Number((pAB * 100).toFixed(1)),
        lift
      }
    })
    .sort((a, b) => b.coOccurrences - a.coOccurrences || b.lift - a.lift)
    .slice(0, 10)

  return {
    supported: true,
    tableName: salesModel.tableName,
    summary: {
      totalCustomers: customers.length,
      repeatCustomers,
      repeatPurchaseRatePct,
      retentionRatePct,
      churnRatePct,
      avgClv,
      atRiskVipCount: atRiskVips.length,
      multiItemOrders
    },
    rfmSegments,
    topCustomers,
    atRiskVips,
    cohorts,
    marketBasket
  }
}
