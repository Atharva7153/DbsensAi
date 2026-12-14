import { getSemanticModel, saveSemanticModel } from './businessDb.js'
import { extractNumericValue } from './statisticsEngine.js'

const ROLE_DEFINITIONS = [
  {
    key: 'revenue',
    label: 'Revenue / Sales',
    kind: 'numeric',
    patterns: ['net_revenue', 'gross_revenue', 'revenue', 'total_sales', 'net_sales', 'gross_sales', 'sales_amount', 'total_amount', 'order_total', 'gmv', 'sales', 'income', 'billing_amount', 'invoice_total', 'amount']
  },
  {
    key: 'profit',
    label: 'Profit / Net Income',
    kind: 'numeric',
    patterns: ['net_profit', 'gross_profit', 'profit', 'net_income', 'ebitda', 'margin_amount', 'operating_profit']
  },
  {
    key: 'cogs',
    label: 'Cost of Goods / Direct Cost',
    kind: 'numeric',
    patterns: ['cogs', 'cost_of_goods', 'total_cost', 'unit_cost', 'product_cost', 'food_cost', 'material_cost', 'direct_cost', 'cost']
  },
  {
    key: 'operating_expense',
    label: 'Operating Expense / Spend',
    kind: 'numeric',
    patterns: ['operating_expense', 'opex', 'expense_amount', 'expense', 'expenses', 'spend', 'ad_spend', 'marketing_spend', 'payroll', 'overhead', 'rent', 'utility_cost', 'outflow']
  },
  {
    key: 'discount',
    label: 'Discount',
    kind: 'numeric',
    patterns: ['discount_amount', 'discount', 'promo_discount', 'markdown', 'rebate']
  },
  {
    key: 'refund',
    label: 'Refund / Return Amount',
    kind: 'numeric',
    patterns: ['refund_amount', 'refund', 'return_amount', 'credit_note', 'chargeback']
  },
  {
    key: 'quantity',
    label: 'Quantity / Units / Hours',
    kind: 'numeric',
    patterns: ['quantity', 'qty', 'units_sold', 'units', 'items_sold', 'billable_hours', 'hours', 'covers', 'volume', 'produced_qty']
  },
  {
    key: 'unit_price',
    label: 'Unit Price / Rate',
    kind: 'numeric',
    patterns: ['unit_price', 'selling_price', 'price', 'hourly_rate', 'rate', 'fee']
  },
  {
    key: 'date',
    label: 'Transaction / Activity Date',
    kind: 'date',
    patterns: ['order_date', 'sale_date', 'transaction_date', 'expense_date', 'invoice_date', 'billing_date', 'visit_date', 'date', 'created_at', 'timestamp', 'month', 'period']
  },
  {
    key: 'fulfillment_date',
    label: 'Fulfillment / Ship / Completion Date',
    kind: 'date',
    patterns: ['ship_date', 'shipped_at', 'delivery_date', 'delivered_at', 'fulfillment_date', 'completed_at', 'resolved_at', 'closed_at']
  },
  {
    key: 'order_id',
    label: 'Order / Invoice / Batch ID',
    kind: 'id',
    patterns: ['order_id', 'invoice_id', 'transaction_id', 'receipt_id', 'batch_id', 'project_id', 'ticket_id', 'order_no', 'invoice_no']
  },
  {
    key: 'customer_id',
    label: 'Customer / Client / Account',
    kind: 'dimension',
    patterns: ['customer_id', 'client_id', 'account_id', 'buyer_id', 'patient_id', 'member_id', 'customer_name', 'client_name', 'account_name', 'customer', 'client', 'buyer']
  },
  {
    key: 'product_id',
    label: 'Product / Service / SKU',
    kind: 'dimension',
    patterns: ['product_name', 'item_name', 'sku', 'product_id', 'item_id', 'service_name', 'menu_item', 'product', 'item', 'service']
  },
  {
    key: 'category',
    label: 'Category / Expense Type / Department',
    kind: 'dimension',
    patterns: ['expense_category', 'cost_center', 'category', 'product_category', 'department', 'service_type', 'segment', 'line_of_business']
  },
  {
    key: 'channel',
    label: 'Channel / Store / Branch',
    kind: 'dimension',
    patterns: ['channel', 'sales_channel', 'store', 'branch', 'outlet', 'platform', 'warehouse', 'plant', 'shift']
  },
  {
    key: 'region',
    label: 'Region / Location',
    kind: 'dimension',
    patterns: ['region', 'country', 'state', 'city', 'territory', 'zone', 'location', 'market']
  },
  {
    key: 'status',
    label: 'Status / Stage',
    kind: 'dimension',
    patterns: ['order_status', 'payment_status', 'invoice_status', 'status', 'stage', 'outcome', 'churned', 'is_returned']
  },
  {
    key: 'stock_on_hand',
    label: 'Inventory / Stock On Hand',
    kind: 'numeric',
    patterns: ['stock_on_hand', 'inventory_qty', 'on_hand', 'stock_qty', 'stock', 'available_qty', 'qty_in_stock']
  },
  {
    key: 'reorder_level',
    label: 'Reorder / Safety Stock Level',
    kind: 'numeric',
    patterns: ['reorder_level', 'reorder_point', 'safety_stock', 'min_stock']
  },
  {
    key: 'lead_time_days',
    label: 'Lead Time / Cycle Time',
    kind: 'numeric',
    patterns: ['lead_time_days', 'lead_time', 'cycle_time_hours', 'cycle_time', 'delivery_days', 'downtime_hours', 'processing_minutes']
  },
  {
    key: 'defect_count',
    label: 'Defects / Waste / Scrap',
    kind: 'numeric',
    patterns: ['defect_count', 'defects', 'scrap_qty', 'waste_qty', 'waste_cost', 'rejected_qty', 'rework_count', 'returns_qty']
  },
  {
    key: 'supplier_id',
    label: 'Supplier / Vendor',
    kind: 'dimension',
    patterns: ['vendor_name', 'supplier_name', 'vendor', 'supplier', 'vendor_id', 'supplier_id']
  },
  {
    key: 'employee_id',
    label: 'Staff / Rep / Provider',
    kind: 'dimension',
    patterns: ['employee_name', 'sales_rep', 'rep_name', 'employee_id', 'staff_id', 'provider', 'operator', 'assigned_to']
  }
]

export function getSemanticRoleDefinitions() {
  return ROLE_DEFINITIONS.map(({ key, label, kind }) => ({ key, label, kind }))
}

function classifyTableDomain(tableName, columns = []) {
  const tLow = String(tableName || '').toLowerCase()
  const colText = columns.map((c) => String(c.name || '').toLowerCase()).join(' ')

  if (/(expense|opex|spend|cost_ledger|overhead|payroll|bills|ap_)/i.test(tLow)) return 'expenses'
  if (/(inventory|stock|warehouse|sku_stock)/i.test(tLow)) return 'inventory'
  if (/(customer|client|account|buyer|crm|member)/i.test(tLow) && !/(order|sale|invoice|transaction)/i.test(tLow)) return 'customers'
  if (/(product|catalog|menu|item|bom|sku)/i.test(tLow) && !/(order|sale|invoice|transaction)/i.test(tLow)) return 'products'
  if (/(supplier|vendor|procurement|purchase_order)/i.test(tLow)) return 'suppliers'
  if (/(production|manufacturing|plant|shift|ticket|support|delivery|shipment|timesheet|operation)/i.test(tLow)) return 'operations'
  if (/(order|sale|invoice|transaction|pos|revenue|payment|billing|project)/i.test(tLow)) return 'sales'

  if (/(expense|opex|payroll|spend|overhead)/i.test(colText) && !/(revenue|sales|order_total)/i.test(colText)) return 'expenses'
  if (/(stock_on_hand|reorder_level|safety_stock)/i.test(colText)) return 'inventory'
  if (/(revenue|sales|amount|price|gmv|total_amount)/i.test(colText)) return 'sales'
  return 'general'
}

function isColumnNumeric(col, sampleRows = []) {
  const tu = String(col?.type || '').toUpperCase()
  if (tu.includes('INT') || tu.includes('REAL') || tu.includes('FLOAT') || tu.includes('DOUBLE') || tu.includes('NUM') || tu.includes('DEC')) {
    return true
  }
  const vals = sampleRows.map((r) => r?.[col.name]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
  if (vals.length === 0) return false
  const numericHits = vals.slice(0, 15).filter((v) => extractNumericValue(v) !== null).length
  return numericHits / Math.min(vals.length, 15) >= 0.75
}

function isColumnDate(col, sampleRows = []) {
  const tu = String(col?.type || '').toUpperCase()
  const nl = String(col?.name || '').toLowerCase()
  if (tu.includes('DATE') || tu.includes('TIME')) return true
  if (/(^date$|_date$|_at$|timestamp|created|updated)/i.test(nl)) return true
  const vals = sampleRows.map((r) => r?.[col.name]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
  if (vals.length === 0) return false
  const dateHits = vals.slice(0, 10).filter((v) => /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim())).length
  return dateHits / Math.min(vals.length, 10) >= 0.6
}

function scoreColumnForRole(col, role, tableDomain, sampleRows) {
  const nl = String(col?.name || '').toLowerCase()
  if (!nl) return 0

  const isNum = isColumnNumeric(col, sampleRows)
  const isDt = isColumnDate(col, sampleRows)

  if (role.kind === 'numeric' && !isNum) return 0
  if (role.kind === 'date' && !isDt) return 0

  // Prevent IDs from matching monetary/quantity roles
  if (role.kind === 'numeric' && /(^id$|_id$|_code$|_key$|^zip|^postal)/i.test(nl)) {
    return 0
  }

  // Domain disambiguation: in an expense table, generic "amount" should map to operating_expense, not revenue
  if (tableDomain === 'expenses' && role.key === 'revenue' && /^(amount|total|cost|spend)$/i.test(nl)) {
    return 0
  }
  if (tableDomain === 'expenses' && role.key === 'operating_expense' && /(amount|total|cost|spend|expense)/i.test(nl)) {
    return 115
  }
  if (tableDomain === 'sales' && role.key === 'operating_expense' && /^(amount|total)$/i.test(nl)) {
    return 0
  }

  let best = 0
  for (let i = 0; i < role.patterns.length; i++) {
    const pat = role.patterns[i]
    const priorityBoost = (role.patterns.length - i) * 2
    if (nl === pat) {
      best = Math.max(best, 120 + priorityBoost)
    } else if (nl.endsWith(`_${pat}`) || nl.startsWith(`${pat}_`)) {
      best = Math.max(best, 90 + priorityBoost)
    } else if (nl.includes(pat)) {
      best = Math.max(best, 65 + priorityBoost)
    }
  }
  return best
}

/**
 * Build a complete semantic model across all tables in a workspace/source,
 * merging persisted user overrides when available.
 */
export async function buildWorkspaceSemanticModel({
  workspaceId,
  sourceId = 'workspace_default',
  tables = [],
  relationships = []
}) {
  const saved = await getSemanticModel(workspaceId, sourceId || 'workspace_default').catch(() => null)
  const savedTables = saved?.model?.tables || {}

  const tableModels = {}
  const globalRoles = {}

  for (const tbl of tables) {
    const tName = tbl.name
    const cols = tbl.columns || []
    const samples = tbl.sampleRows || []
    const domain = savedTables[tName]?.domain || classifyTableDomain(tName, cols)
    const userOverrides = savedTables[tName]?.roles || {}

    const roles = {}
    const usedCols = new Set()

    // 1. Apply explicit overrides first
    for (const role of ROLE_DEFINITIONS) {
      const ov = userOverrides[role.key]
      if (ov === '') {
        roles[role.key] = null
      } else if (ov && cols.some((c) => c.name === ov)) {
        roles[role.key] = ov
        usedCols.add(ov)
      }
    }

    // 2. Score remaining roles deterministically
    for (const role of ROLE_DEFINITIONS) {
      if (roles[role.key] !== undefined) continue
      let bestCol = null
      let bestScore = 0
      for (const col of cols) {
        if (usedCols.has(col.name)) continue
        const s = scoreColumnForRole(col, role, domain, samples)
        if (s > bestScore) {
          bestScore = s
          bestCol = col.name
        }
      }
      if (bestCol && bestScore >= 60) {
        roles[role.key] = bestCol
        usedCols.add(bestCol)
      }
    }

    tableModels[tName] = {
      tableName: tName,
      domain,
      rowCount: tbl.records ?? samples.length ?? 0,
      roles,
      columns: cols.map((c) => c.name)
    }

    // Record best primary table per semantic role
    for (const [roleKey, colName] of Object.entries(roles)) {
      if (!colName) continue
      const existing = globalRoles[roleKey]
      const domainPriority =
        (roleKey === 'revenue' && domain === 'sales') ||
        (roleKey === 'operating_expense' && domain === 'expenses') ||
        (roleKey === 'stock_on_hand' && domain === 'inventory') ||
        (roleKey === 'customer_id' && (domain === 'sales' || domain === 'customers'))
          ? 2
          : 1
      const score = domainPriority * 1000 + (tbl.records || 0)
      if (!existing || score > existing.score) {
        globalRoles[roleKey] = { tableName: tName, column: colName, domain, score }
      }
    }
  }

  return {
    workspaceId,
    sourceId: sourceId || 'workspace_default',
    tables: tableModels,
    globalRoles,
    relationships,
    updatedAt: saved?.updatedAt || null
  }
}

export async function updateWorkspaceSemanticOverrides({
  workspaceId,
  sourceId = 'workspace_default',
  tableOverrides = {}
}) {
  const existing = await getSemanticModel(workspaceId, sourceId || 'workspace_default').catch(() => null)
  const currentModel = existing?.model || { tables: {} }
  const mergedTables = { ...(currentModel.tables || {}) }

  for (const [tblName, patch] of Object.entries(tableOverrides || {})) {
    mergedTables[tblName] = {
      ...(mergedTables[tblName] || {}),
      ...(patch.domain ? { domain: patch.domain } : {}),
      roles: {
        ...((mergedTables[tblName] && mergedTables[tblName].roles) || {}),
        ...(patch.roles || {})
      }
    }
  }

  return saveSemanticModel(workspaceId, sourceId || 'workspace_default', {
    ...currentModel,
    tables: mergedTables
  })
}

export function pickTableForDomain(semanticModel, preferredDomains = []) {
  const all = Object.values(semanticModel?.tables || {})
  for (const d of preferredDomains) {
    const match = all.filter((t) => t.domain === d).sort((a, b) => (b.rowCount || 0) - (a.rowCount || 0))[0]
    if (match) return match
  }
  return all.sort((a, b) => (b.rowCount || 0) - (a.rowCount || 0))[0] || null
}
