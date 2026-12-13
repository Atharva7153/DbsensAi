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

const KPI_PACK_DEFINITIONS = [
  {
    id: 'ecommerce',
    name: 'E-Commerce',
    tagline: 'Orders, revenue, AOV & customer mix',
    description: 'Track total sales revenue, order volume, average order value, unique buyers, and category trends.',
    badge: 'Online Store',
    roles: [
      { key: 'revenue', label: 'Revenue / Order Total', patterns: ['revenue', 'total_amount', 'order_total', 'sales', 'amount', 'gmv', 'price', 'total'] },
      { key: 'order_id', label: 'Order Reference', patterns: ['order_id', 'invoice_id', 'transaction_id', 'order_no', 'id'] },
      { key: 'customer', label: 'Customer Identifier', patterns: ['customer_id', 'customer', 'buyer', 'client', 'user_id', 'email'] },
      { key: 'category', label: 'Product / Category', patterns: ['category', 'product_category', 'product', 'item', 'sku', 'department'] },
      { key: 'region', label: 'Region / Channel', patterns: ['region', 'country', 'city', 'state', 'channel', 'segment'] },
      { key: 'date', label: 'Order Date', patterns: ['order_date', 'created_at', 'date', 'purchased_at', 'month', 'timestamp'] }
    ]
  },
  {
    id: 'retail_pos',
    name: 'Retail POS',
    tagline: 'Store sales, units moved, basket & margin',
    description: 'Monitor register sales, unit volume, average basket size, store performance, and top products.',
    badge: 'Storefront & POS',
    roles: [
      { key: 'sales', label: 'POS Sales / Amount', patterns: ['sales', 'total_sales', 'revenue', 'net_sales', 'amount', 'total', 'price'] },
      { key: 'quantity', label: 'Units / Qty Sold', patterns: ['quantity', 'qty', 'units', 'units_sold', 'count', 'items'] },
      { key: 'cost', label: 'Cost / Discount (Optional)', patterns: ['cost', 'cogs', 'unit_cost', 'discount', 'expense'] },
      { key: 'store', label: 'Store / Branch', patterns: ['store', 'branch', 'location', 'region', 'outlet', 'register'] },
      { key: 'item', label: 'Product / SKU', patterns: ['item', 'product', 'sku', 'category', 'product_name'] },
      { key: 'date', label: 'Sale Date', patterns: ['sale_date', 'order_date', 'date', 'created_at', 'month'] }
    ]
  },
  {
    id: 'saas',
    name: 'SaaS',
    tagline: 'MRR, ARR, accounts, plans & retention',
    description: 'Analyze recurring revenue (MRR/ARR), active customer accounts, ARPA, and tier breakdown.',
    badge: 'Subscription',
    roles: [
      { key: 'mrr', label: 'MRR / Subscription Fee', patterns: ['mrr', 'arr', 'subscription', 'revenue', 'plan_price', 'amount', 'monthly_fee'] },
      { key: 'account', label: 'Account / Customer', patterns: ['account_id', 'customer_id', 'company', 'tenant', 'user_id', 'email', 'customer'] },
      { key: 'plan', label: 'Plan / Tier', patterns: ['plan', 'tier', 'subscription_tier', 'package', 'category'] },
      { key: 'status', label: 'Account Status', patterns: ['status', 'subscription_status', 'churned', 'state', 'active'] },
      { key: 'seats', label: 'Seats / Licenses', patterns: ['seats', 'licenses', 'users', 'units', 'quantity'] },
      { key: 'date', label: 'Billing / Signup Date', patterns: ['billing_date', 'signup_date', 'created_at', 'date', 'month'] }
    ]
  },
  {
    id: 'clinic',
    name: 'Clinic',
    tagline: 'Visits, patient volume, billing & departments',
    description: 'Review clinic billing, patient appointments, average fee per visit, and department workload.',
    badge: 'Healthcare',
    roles: [
      { key: 'billing', label: 'Fee / Billing Amount', patterns: ['fee', 'billing', 'bill_amount', 'charge', 'amount', 'revenue', 'cost', 'payment'] },
      { key: 'patient', label: 'Patient Identifier', patterns: ['patient_id', 'patient_name', 'patient', 'mrn', 'customer_id'] },
      { key: 'department', label: 'Department / Specialty', patterns: ['department', 'specialty', 'service', 'clinic', 'category', 'treatment'] },
      { key: 'provider', label: 'Doctor / Provider', patterns: ['doctor', 'physician', 'provider', 'practitioner', 'staff'] },
      { key: 'visit_status', label: 'Visit Type / Status', patterns: ['status', 'visit_type', 'appointment_type', 'outcome'] },
      { key: 'date', label: 'Appointment Date', patterns: ['visit_date', 'appointment_date', 'date', 'created_at', 'month'] }
    ]
  }
]

function normalizeColName(col) {
  return typeof col === 'string' ? col : col?.name || ''
}

function autoMapColumnsForPack(pack, columnNames = [], customMappings = {}) {
  const cleanCols = columnNames.map(normalizeColName).filter(Boolean)
  const mappings = {}
  const used = new Set()

  // Apply explicit user overrides first
  for (const role of pack.roles) {
    const override = customMappings?.[role.key]
    if (override && cleanCols.includes(override)) {
      mappings[role.key] = override
      used.add(override)
    } else if (override === '') {
      mappings[role.key] = ''
    }
  }

  // Auto-score remaining unmapped roles
  for (const role of pack.roles) {
    if (mappings[role.key] !== undefined) continue
    let bestCol = ''
    let bestScore = 0
    for (const col of cleanCols) {
      if (used.has(col)) continue
      const lower = col.toLowerCase()
      for (let i = 0; i < role.patterns.length; i++) {
        const pat = role.patterns[i]
        const weight = role.patterns.length - i
        let score = 0
        if (lower === pat) score = 100 + weight
        else if (lower.includes(pat)) score = 50 + weight
        else if (pat.includes(lower) && lower.length >= 3) score = 30 + weight
        if (score > bestScore) {
          bestScore = score
          bestCol = col
        }
      }
    }
    mappings[role.key] = bestCol
    if (bestCol) used.add(bestCol)
  }

  return mappings
}

function toMonthLabel(raw) {
  const str = String(raw ?? '').trim()
  if (!str) return null
  if (/^\d{4}-\d{2}/.test(str)) return str.slice(0, 7)
  const dt = new Date(str)
  if (!Number.isNaN(dt.getTime())) {
    const y = dt.getUTCFullYear()
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
    return `${y}-${m}`
  }
  return str.slice(0, 12)
}

function groupRows(rows, xCol, yCol, agg = 'sum', isDate = false, limit = 12) {
  if (!xCol || !Array.isArray(rows) || rows.length === 0) return []
  const map = new Map()
  for (const r of rows) {
    const rawX = isDate ? toMonthLabel(r?.[xCol]) : String(r?.[xCol] ?? '').trim()
    const key = rawX || 'Unknown'
    const entry = map.get(key) || { sum: 0, count: 0 }
    entry.count += 1
    if (yCol && agg !== 'count') {
      const n = extractNumericValue(r?.[yCol])
      if (n !== null) entry.sum += n
    } else {
      entry.sum += 1
    }
    map.set(key, entry)
  }

  const out = Array.from(map.entries()).map(([k, st]) => {
    const val = agg === 'avg' ? st.sum / Math.max(1, st.count) : agg === 'count' ? st.count : st.sum
    return {
      [xCol]: k,
      [yCol || 'records']: Number(val.toFixed(2)),
      records: st.count
    }
  })

  if (isDate) {
    out.sort((a, b) => String(a[xCol]).localeCompare(String(b[xCol])))
    return out.slice(-limit)
  }
  out.sort((a, b) => (b[yCol || 'records'] || 0) - (a[yCol || 'records'] || 0))
  return out.slice(0, limit)
}

function sumColumn(rows, col) {
  if (!col) return { total: 0, count: 0 }
  let total = 0
  let count = 0
  for (const r of rows) {
    const n = extractNumericValue(r?.[col])
    if (n !== null) {
      total += n
      count += 1
    }
  }
  return { total, count }
}

function countDistinct(rows, col) {
  if (!col) return rows.length
  const set = new Set()
  for (const r of rows) {
    const v = r?.[col]
    if (v !== null && v !== undefined && String(v).trim() !== '') set.add(String(v))
  }
  return set.size
}

function computePackOutputs(pack, rows, mappings, fallbackCols = []) {
  const colNames = rows.length > 0 ? Object.keys(rows[0] || {}) : fallbackCols
  const firstFallbackDim = colNames.find((c) => !/(^id$|_id$|date|time|price|revenue|amount)/i.test(c)) || colNames[0]
  const totalRows = rows.length
  const kpis = []
  const charts = []

  if (pack.id === 'ecommerce') {
    const revCol = mappings.revenue
    const ordCol = mappings.order_id
    const custCol = mappings.customer
    const catCol = mappings.category || firstFallbackDim
    const regCol = mappings.region
    const dateCol = mappings.date

    const { total: totalRev, count: revCnt } = sumColumn(rows, revCol)
    const totalOrders = ordCol ? countDistinct(rows, ordCol) : totalRows
    const aov = totalOrders > 0 ? totalRev / totalOrders : 0
    const customers = custCol ? countDistinct(rows, custCol) : totalOrders

    kpis.push(
      { id: 'ec_rev', label: 'Total Revenue', value: Number(totalRev.toFixed(2)), format: revCol ? 'currency' : 'number' },
      { id: 'ec_ord', label: 'Total Orders', value: totalOrders, format: 'number' },
      { id: 'ec_aov', label: 'Avg Order Value', value: Number(aov.toFixed(2)), format: revCol ? 'currency' : 'number' },
      { id: 'ec_cust', label: custCol ? 'Unique Customers' : 'Measured Sales Rows', value: custCol ? customers : revCnt, format: 'number' }
    )

    if (dateCol && (revCol || totalRows > 0)) {
      const yKey = revCol || 'records'
      charts.push({
        id: 'pack_ec_trend',
        title: revCol ? 'Monthly Revenue Trend' : 'Order Activity Over Time',
        type: 'line',
        xKey: dateCol,
        series: [{ dataKey: yKey, label: revCol ? 'Revenue' : 'Orders' }],
        valueFormat: revCol ? 'currency' : 'number',
        data: groupRows(rows, dateCol, yKey, revCol ? 'sum' : 'count', true, 18)
      })
    }
    if (catCol) {
      const yKey = revCol || 'records'
      charts.push({
        id: 'pack_ec_cat',
        title: `Revenue by ${catCol}`,
        type: 'bar',
        xKey: catCol,
        series: [{ dataKey: yKey, label: revCol ? 'Revenue' : 'Orders' }],
        valueFormat: revCol ? 'currency' : 'number',
        data: groupRows(rows, catCol, yKey, revCol ? 'sum' : 'count', false, 10)
      })
    }
    if (regCol) {
      const yKey = revCol || 'records'
      const regRows = groupRows(rows, regCol, yKey, revCol ? 'sum' : 'count', false, 8)
      charts.push({
        id: 'pack_ec_reg',
        title: `Share by ${regCol}`,
        type: regRows.length <= 6 ? 'pie' : 'bar',
        xKey: regCol,
        series: [{ dataKey: yKey, label: revCol ? 'Revenue' : 'Orders' }],
        valueFormat: revCol ? 'currency' : 'number',
        data: regRows
      })
    }
    if (catCol && ordCol && catCol !== regCol) {
      charts.push({
        id: 'pack_ec_vol',
        title: `Order Volume by ${catCol}`,
        type: 'bar',
        xKey: catCol,
        series: [{ dataKey: 'records', label: 'Orders' }],
        valueFormat: 'number',
        data: groupRows(rows, catCol, 'records', 'count', false, 10)
      })
    }
  } else if (pack.id === 'retail_pos') {
    const salesCol = mappings.sales
    const qtyCol = mappings.quantity
    const costCol = mappings.cost
    const storeCol = mappings.store || firstFallbackDim
    const itemCol = mappings.item
    const dateCol = mappings.date

    const { total: totalSales } = sumColumn(rows, salesCol)
    const { total: totalUnits } = sumColumn(rows, qtyCol)
    const { total: totalCost } = sumColumn(rows, costCol)
    const avgBasket = totalRows > 0 ? totalSales / totalRows : 0
    const marginPct = costCol && totalSales > 0 ? ((totalSales - totalCost) / totalSales) * 100 : null

    kpis.push(
      { id: 'pos_sales', label: 'Gross POS Sales', value: Number(totalSales.toFixed(2)), format: 'currency' },
      { id: 'pos_units', label: qtyCol ? 'Units Sold' : 'POS Transactions', value: qtyCol ? Math.round(totalUnits) : totalRows, format: 'number' },
      { id: 'pos_basket', label: 'Avg Basket Value', value: Number(avgBasket.toFixed(2)), format: 'currency' },
      marginPct !== null
        ? { id: 'pos_margin', label: 'Estimated Margin %', value: Number(marginPct.toFixed(1)), format: 'percent' }
        : { id: 'pos_stores', label: storeCol ? `Active ${storeCol}` : 'Transactions', value: storeCol ? countDistinct(rows, storeCol) : totalRows, format: 'number' }
    )

    if (dateCol) {
      const yKey = salesCol || 'records'
      charts.push({
        id: 'pack_pos_trend',
        title: 'POS Sales Trend',
        type: 'area',
        xKey: dateCol,
        series: [{ dataKey: yKey, label: salesCol ? 'Sales' : 'Transactions' }],
        valueFormat: salesCol ? 'currency' : 'number',
        data: groupRows(rows, dateCol, yKey, salesCol ? 'sum' : 'count', true, 18)
      })
    }
    if (storeCol) {
      const yKey = salesCol || 'records'
      charts.push({
        id: 'pack_pos_store',
        title: `Sales by ${storeCol}`,
        type: 'bar',
        xKey: storeCol,
        series: [{ dataKey: yKey, label: salesCol ? 'Sales' : 'Transactions' }],
        valueFormat: salesCol ? 'currency' : 'number',
        data: groupRows(rows, storeCol, yKey, salesCol ? 'sum' : 'count', false, 10)
      })
    }
    if (itemCol) {
      const yKey = qtyCol || salesCol || 'records'
      charts.push({
        id: 'pack_pos_item',
        title: `Top ${itemCol} Performance`,
        type: 'bar',
        xKey: itemCol,
        series: [{ dataKey: yKey, label: qtyCol ? 'Units' : salesCol ? 'Sales' : 'Count' }],
        valueFormat: yKey === salesCol ? 'currency' : 'number',
        data: groupRows(rows, itemCol, yKey, 'sum', false, 10)
      })
    }
    if (storeCol && qtyCol) {
      charts.push({
        id: 'pack_pos_units',
        title: `Units Moved by ${storeCol}`,
        type: 'pie',
        xKey: storeCol,
        series: [{ dataKey: qtyCol, label: 'Units' }],
        valueFormat: 'number',
        data: groupRows(rows, storeCol, qtyCol, 'sum', false, 6)
      })
    }
  } else if (pack.id === 'saas') {
    const mrrCol = mappings.mrr
    const acctCol = mappings.account
    const planCol = mappings.plan || firstFallbackDim
    const statusCol = mappings.status
    const seatsCol = mappings.seats
    const dateCol = mappings.date

    const { total: totalMrr } = sumColumn(rows, mrrCol)
    const accounts = acctCol ? countDistinct(rows, acctCol) : totalRows
    const arpa = accounts > 0 ? totalMrr / accounts : 0
    const { total: totalSeats } = sumColumn(rows, seatsCol)

    kpis.push(
      { id: 'saas_mrr', label: 'Total Recurring Revenue', value: Number(totalMrr.toFixed(2)), format: 'currency' },
      { id: 'saas_arr', label: 'Annualized Run Rate (12×)', value: Number((totalMrr * 12).toFixed(2)), format: 'currency' },
      { id: 'saas_acct', label: 'Active Accounts', value: accounts, format: 'number' },
      seatsCol
        ? { id: 'saas_seats', label: 'Total Licensed Seats', value: Math.round(totalSeats), format: 'number' }
        : { id: 'saas_arpa', label: 'Avg Revenue / Account', value: Number(arpa.toFixed(2)), format: 'currency' }
    )

    if (dateCol) {
      const yKey = mrrCol || 'records'
      charts.push({
        id: 'pack_saas_trend',
        title: mrrCol ? 'Monthly Recurring Revenue Trend' : 'Account Signups Over Time',
        type: 'line',
        xKey: dateCol,
        series: [{ dataKey: yKey, label: mrrCol ? 'MRR' : 'Accounts' }],
        valueFormat: mrrCol ? 'currency' : 'number',
        data: groupRows(rows, dateCol, yKey, mrrCol ? 'sum' : 'count', true, 18)
      })
    }
    if (planCol) {
      const yKey = mrrCol || 'records'
      charts.push({
        id: 'pack_saas_plan',
        title: `Revenue by ${planCol}`,
        type: 'bar',
        xKey: planCol,
        series: [{ dataKey: yKey, label: mrrCol ? 'MRR' : 'Accounts' }],
        valueFormat: mrrCol ? 'currency' : 'number',
        data: groupRows(rows, planCol, yKey, mrrCol ? 'sum' : 'count', false, 10)
      })
    }
    if (statusCol) {
      charts.push({
        id: 'pack_saas_status',
        title: `Accounts by ${statusCol}`,
        type: 'pie',
        xKey: statusCol,
        series: [{ dataKey: 'records', label: 'Accounts' }],
        valueFormat: 'number',
        data: groupRows(rows, statusCol, 'records', 'count', false, 6)
      })
    }
    if (planCol && seatsCol) {
      charts.push({
        id: 'pack_saas_seats',
        title: `Seats by ${planCol}`,
        type: 'bar',
        xKey: planCol,
        series: [{ dataKey: seatsCol, label: 'Seats' }],
        valueFormat: 'number',
        data: groupRows(rows, planCol, seatsCol, 'sum', false, 10)
      })
    }
  } else {
    // Clinic
    const billCol = mappings.billing
    const patCol = mappings.patient
    const deptCol = mappings.department || firstFallbackDim
    const provCol = mappings.provider
    const statusCol = mappings.visit_status
    const dateCol = mappings.date

    const { total: totalBill } = sumColumn(rows, billCol)
    const visits = totalRows
    const patients = patCol ? countDistinct(rows, patCol) : totalRows
    const avgBill = visits > 0 ? totalBill / visits : 0

    kpis.push(
      { id: 'cl_rev', label: 'Total Clinic Billing', value: Number(totalBill.toFixed(2)), format: 'currency' },
      { id: 'cl_visits', label: 'Patient Visits', value: visits, format: 'number' },
      { id: 'cl_pat', label: 'Unique Patients', value: patients, format: 'number' },
      { id: 'cl_avg', label: 'Avg Fee per Visit', value: Number(avgBill.toFixed(2)), format: 'currency' }
    )

    if (dateCol) {
      const yKey = billCol || 'records'
      charts.push({
        id: 'pack_cl_trend',
        title: billCol ? 'Clinic Billing Over Time' : 'Visit Volume Over Time',
        type: 'line',
        xKey: dateCol,
        series: [{ dataKey: yKey, label: billCol ? 'Billing' : 'Visits' }],
        valueFormat: billCol ? 'currency' : 'number',
        data: groupRows(rows, dateCol, yKey, billCol ? 'sum' : 'count', true, 18)
      })
    }
    if (deptCol) {
      const yKey = billCol || 'records'
      charts.push({
        id: 'pack_cl_dept',
        title: `Billing by ${deptCol}`,
        type: 'bar',
        xKey: deptCol,
        series: [{ dataKey: yKey, label: billCol ? 'Billing' : 'Visits' }],
        valueFormat: billCol ? 'currency' : 'number',
        data: groupRows(rows, deptCol, yKey, billCol ? 'sum' : 'count', false, 10)
      })
    }
    if (provCol) {
      charts.push({
        id: 'pack_cl_prov',
        title: `Visits by ${provCol}`,
        type: 'bar',
        xKey: provCol,
        series: [{ dataKey: 'records', label: 'Visits' }],
        valueFormat: 'number',
        data: groupRows(rows, provCol, 'records', 'count', false, 10)
      })
    }
    if (statusCol || deptCol) {
      const grpCol = statusCol || deptCol
      charts.push({
        id: 'pack_cl_mix',
        title: `Visit Distribution by ${grpCol}`,
        type: 'pie',
        xKey: grpCol,
        series: [{ dataKey: 'records', label: 'Visits' }],
        valueFormat: 'number',
        data: groupRows(rows, grpCol, 'records', 'count', false, 6)
      })
    }
  }

  return {
    kpis: kpis.slice(0, 4),
    charts: charts.filter((c) => Array.isArray(c.data) && c.data.length > 0).slice(0, 4)
  }
}

router.get('/kpi-packs', async (req, res) => {
  try {
    const packs = KPI_PACK_DEFINITIONS.map((p) => ({
      id: p.id,
      name: p.name,
      tagline: p.tagline,
      description: p.description,
      badge: p.badge,
      roles: p.roles.map((r) => ({ key: r.key, label: r.label }))
    }))

    return res.json({ success: true, packs })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to load KPI packs.' })
  }
})

router.post('/apply-kpi-pack', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const {
      packId,
      tableName = null,
      columns = [],
      sampleRows = [],
      data = [],
      customMappings = {},
      sourceId = null,
      connectionId = null,
      dbConfig = null
    } = req.body || {}

    const pack = KPI_PACK_DEFINITIONS.find((p) => p.id === packId) || KPI_PACK_DEFINITIONS[0]

    let rows = Array.isArray(sampleRows) && sampleRows.length > 0
      ? sampleRows
      : Array.isArray(data) && data.length > 0
      ? data
      : []

    let resolvedCols = Array.isArray(columns) ? columns.map(normalizeColName).filter(Boolean) : []
    let activeTableName = tableName

    // If caller did not pass full rows directly, query the active registered workspace/connection DB safely
    if (rows.length === 0) {
      let chosenSourceId = sourceId
      if (!chosenSourceId) {
        const catalog = await listBusinessSources(workspaceId, userId)
        const first = catalog.find((s) => s.connection_status === 'connected') || catalog[0]
        if (first) chosenSourceId = first.sourceId
      }

      try {
        const target = await resolveExecutionTarget({ workspaceId, userId, sourceId: chosenSourceId, connectionId, dbConfig })
        const schema = await target.adapter.getSchema(target.config, target.source?.selected_tables || null)
        const tables = schema?.tables || []
        const chosenTbl = activeTableName
          ? tables.find((t) => t.name === activeTableName) || tables[0]
          : [...tables].sort((a, b) => (b.records || 0) - (a.records || 0))[0]

        if (chosenTbl) {
          activeTableName = chosenTbl.name
          if (resolvedCols.length === 0) {
            resolvedCols = (chosenTbl.columns || []).map((c) => c.name).filter(Boolean)
          }
          const dialect = target.dialect || 'SQLite'
          rows = await executeReadOnlyForTarget(
            target,
            `SELECT * FROM ${quoteIdent(chosenTbl.name, dialect)} LIMIT 5000`,
            [],
            5000
          )
        }
      } catch {
        // Ignore if operating purely on client sample data
      }
    }

    if (resolvedCols.length === 0 && rows.length > 0) {
      resolvedCols = Object.keys(rows[0] || {})
    }

    const mappings = autoMapColumnsForPack(pack, resolvedCols, customMappings)
    const { kpis, charts } = computePackOutputs(pack, rows, mappings, resolvedCols)

    return res.json({
      success: true,
      pack: {
        id: pack.id,
        name: pack.name,
        tagline: pack.tagline,
        badge: pack.badge,
        roles: pack.roles.map((r) => ({ key: r.key, label: r.label }))
      },
      tableName: activeTableName || 'Active Dataset',
      rowCount: rows.length,
      availableColumns: resolvedCols,
      mappings,
      kpis,
      charts
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to apply KPI pack.' })
  }
})

export default router
