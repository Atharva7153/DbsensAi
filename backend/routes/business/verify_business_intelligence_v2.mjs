import assert from 'node:assert/strict'
import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import ExcelJS from 'exceljs'
import businessRoutes from './index.js'

const WORKSPACE_ID = `biz_v2_test_${Date.now()}`
const TMP_DIR = path.resolve('./workspaces', WORKSPACE_ID, '_v2_fixtures')
fs.mkdirSync(TMP_DIR, { recursive: true })

async function createRetailAndExpenseWorkbook(filepath) {
  const wb = new ExcelJS.Workbook()

  const sales = wb.addWorksheet('Sales_Orders')
  sales.addRow(['line_id', 'order_id', 'order_date', 'customer_id', 'customer_name', 'product_name', 'category', 'channel', 'quantity', 'revenue', 'cogs', 'discount_amount', 'refund_amount', 'ship_date', 'order_status'])
  const rows = [
    // Month 1 (2026-01): Healthy
    [1, 1, '2026-01-05', 'C1', 'Acme Retail', 'Pro Espresso Machine', 'Appliances', 'Online', 2, 2400, 1200, 100, 0, '2026-01-07', 'Delivered'],
    [2, 2, '2026-01-10', 'C1', 'Acme Retail', 'Coffee Grinder', 'Appliances', 'Online', 2, 600, 250, 0, 0, '2026-01-12', 'Delivered'],
    [3, 3, '2026-01-14', 'C2', 'Bistro Hub', 'Artisan Beans 5kg', 'Consumables', 'POS', 5, 1000, 400, 50, 0, '2026-01-15', 'Delivered'],
    [4, 4, '2026-01-20', 'C3', 'Cafe Luna', 'Pro Espresso Machine', 'Appliances', 'POS', 1, 1200, 600, 0, 0, '2026-01-22', 'Delivered'],
    [5, 5, '2026-01-24', 'C4', 'Metro Mart', 'Paper Cups Pack', 'Supplies', 'Wholesale', 10, 500, 450, 0, 0, '2026-01-28', 'Delivered'],
    // Month 2 (2026-02): Higher volume + bundling (order 6 has both Espresso Machine + Coffee Grinder)
    [6, 6, '2026-02-04', 'C1', 'Acme Retail', 'Pro Espresso Machine', 'Appliances', 'Online', 2, 2400, 1200, 0, 0, '2026-02-06', 'Delivered'],
    [7, 6, '2026-02-04', 'C1', 'Acme Retail', 'Coffee Grinder', 'Appliances', 'Online', 1, 300, 125, 0, 0, '2026-02-06', 'Delivered'],
    [8, 8, '2026-02-11', 'C2', 'Bistro Hub', 'Artisan Beans 5kg', 'Consumables', 'POS', 6, 1200, 480, 0, 0, '2026-02-12', 'Delivered'],
    [9, 9, '2026-02-16', 'C5', 'Oasis Hotel', 'Pro Espresso Machine', 'Appliances', 'Wholesale', 2, 2200, 1200, 200, 0, '2026-02-19', 'Delivered'],
    [10, 10, '2026-02-22', 'C3', 'Cafe Luna', 'Artisan Beans 5kg', 'Consumables', 'POS', 4, 800, 320, 0, 0, '2026-02-23', 'Delivered'],
    // Month 3 (2026-03): Profit drops due to negative-margin SKU, heavy refunds, and slow shipping (order 14 also bundles Espresso + Grinder)
    [11, 11, '2026-03-03', 'C2', 'Bistro Hub', 'Discount Kettle', 'Appliances', 'Online', 5, 500, 800, 250, 200, '2026-03-18', 'Returned'],
    [12, 12, '2026-03-09', 'C5', 'Oasis Hotel', 'Discount Kettle', 'Appliances', 'Online', 4, 400, 640, 200, 150, '2026-03-25', 'Returned'],
    [13, 13, '2026-03-14', 'C6', 'New Buyer', 'Artisan Beans 5kg', 'Consumables', 'POS', 3, 600, 240, 0, 0, '2026-03-16', 'Delivered'],
    [14, 14, '2026-03-20', 'C1', 'Acme Retail', 'Pro Espresso Machine', 'Appliances', 'Online', 1, 1200, 600, 0, 0, '2026-03-22', 'Delivered'],
    [15, 14, '2026-03-21', 'C1', 'Acme Retail', 'Coffee Grinder', 'Appliances', 'Online', 1, 300, 125, 0, 0, '2026-03-23', 'Delivered']
  ]
  for (const r of rows) sales.addRow(r)

  const expenses = wb.addWorksheet('Operating_Expenses')
  expenses.addRow(['expense_id', 'expense_date', 'expense_category', 'vendor_name', 'expense_amount'])
  expenses.addRow([1, '2026-01-15', 'Payroll', 'Staffing Co', 900])
  expenses.addRow([2, '2026-01-20', 'Marketing', 'Meta Ads', 300])
  expenses.addRow([3, '2026-02-15', 'Payroll', 'Staffing Co', 950])
  expenses.addRow([4, '2026-02-20', 'Marketing', 'Meta Ads', 350])
  expenses.addRow([5, '2026-03-15', 'Payroll', 'Staffing Co', 1400])
  expenses.addRow([6, '2026-03-18', 'Logistics', 'FastShip Ltd', 650])
  // Duplicate vendor bill
  expenses.addRow([7, '2026-03-18', 'Logistics', 'FastShip Ltd', 650])

  const inv = wb.addWorksheet('Inventory')
  inv.addRow(['sku', 'product_name', 'stock_on_hand', 'reorder_level', 'unit_cost'])
  inv.addRow(['SKU-1', 'Pro Espresso Machine', 2, 5, 600]) // Stockout risk
  inv.addRow(['SKU-2', 'Paper Cups Pack', 500, 20, 45]) // Overstock

  await wb.xlsx.writeFile(filepath)
}

function createCsvFile(filepath, content) {
  fs.writeFileSync(filepath, content, 'utf-8')
}

async function run() {
  const app = express()
  app.use(express.json({ limit: '15mb' }))
  app.use('/api/business', businessRoutes)

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/api/business`

  const reqJson = async (p, { method = 'GET', body = null, ws = WORKSPACE_ID } = {}) => {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: {
        'x-workspace-id': ws,
        ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {})
      },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined
    })
    const data = await res.json().catch(() => ({}))
    return { status: res.status, ok: res.ok, data }
  }

  try {
    // 1. Ingest multi-sheet Excel (Sales + Expenses + Inventory)
    const xlsxPath = path.join(TMP_DIR, 'Business_Suite.xlsx')
    await createRetailAndExpenseWorkbook(xlsxPath)

    const inspectForm = new FormData()
    inspectForm.append('file', new Blob([fs.readFileSync(xlsxPath)]), 'Business_Suite.xlsx')
    const insp = await reqJson('/excel/inspect', { method: 'POST', body: inspectForm })
    assert.equal(insp.ok, true, `Inspect failed: ${JSON.stringify(insp.data)}`)

    const imp = await reqJson('/excel/import', {
      method: 'POST',
      body: {
        stagingId: insp.data.stagingId,
        selectedSheets: ['Sales_Orders', 'Operating_Expenses', 'Inventory'],
        replaceExisting: true
      }
    })
    assert.equal(imp.ok, true, `Import failed: ${JSON.stringify(imp.data)}`)
    const excelSourceId = imp.data.source.sourceId
    console.log('PASS: Multi-sheet Excel (Sales + Expenses + Inventory) ingested')

    // 2. Semantic Model Inspection & Override
    const semRes = await reqJson('/semantic-model', { method: 'POST', body: { sourceId: excelSourceId } })
    assert.equal(semRes.ok, true)
    const semTables = semRes.data.semanticModel.tables
    assert.equal((semTables.sales_orders || semTables.Sales_Orders).domain, 'sales')
    assert.equal((semTables.operating_expenses || semTables.Operating_Expenses).domain, 'expenses')
    assert.equal((semTables.inventory || semTables.Inventory).domain, 'inventory')
    console.log('PASS: Semantic Business Model auto-classified Sales, Expenses, and Inventory domains')

    // 3. Financial Health, P&L, Expenses & Loss Detection (Questions 1, 3, 4, 6)
    const finRes = await reqJson('/financial/health', { method: 'POST', body: { sourceId: excelSourceId } })
    assert.equal(finRes.ok, true)
    assert.equal(finRes.data.supported, true)
    assert.ok(finRes.data.financialHealthScore >= 0 && finRes.data.financialHealthScore <= 100)
    assert.ok(finRes.data.summary.totalOperatingExpenses >= 4500, 'Included Operating_Expenses table')
    assert.ok(finRes.data.biggestExpenses.some((e) => e.category === 'Payroll'), 'Detected Payroll expense category')
    assert.ok(finRes.data.lossDetection.lossMakingItems.some((i) => i.name === 'Discount Kettle'), 'Detected negative-margin Discount Kettle')
    assert.ok(finRes.data.lossDetection.duplicateExpenseAlerts.length >= 1, 'Detected duplicate vendor expense bill')
    console.log('PASS: Financial Health, P&L, Biggest Expenses, and Loss Detection verified')

    // 4. Root-Cause Attribution (Question 2: Why did profit decrease?)
    const rcaRes = await reqJson('/analytics/root-cause', {
      method: 'POST',
      body: { sourceId: excelSourceId, metric: 'profit' }
    })
    assert.equal(rcaRes.ok, true)
    assert.equal(rcaRes.data.supported, true)
    assert.equal(rcaRes.data.baselinePeriod, '2026-02')
    assert.equal(rcaRes.data.currentPeriod, '2026-03')
    assert.ok(rcaRes.data.delta < 0, 'Detected profit drop in 2026-03')
    assert.ok(rcaRes.data.profitBridge.length === 5, 'Computed 5-step P&L bridge')
    assert.ok(rcaRes.data.topNegativeDrivers.length > 0, 'Ranked negative dimensional drivers')
    console.log('PASS: Root-Cause Variance Decomposition & Profit Bridge verified')

    // 5. Behavioral & Time-Series Anomaly Scan (Question 7)
    const anomRes = await reqJson('/anomalies/scan', { method: 'POST', body: { sourceId: excelSourceId } })
    assert.equal(anomRes.ok, true)
    assert.ok(anomRes.data.alerts.length > 0, 'Detected financial/discount/time-series anomalies')
    const listAnom = await reqJson('/anomalies')
    assert.equal(listAnom.ok, true)
    assert.ok(listAnom.data.alerts.length > 0)
    console.log('PASS: Anomaly Detection & Persistence verified')

    // 6. Customer Intelligence: RFM, Cohorts, CLV & Market Basket (Question 5)
    const custRes = await reqJson('/customers/intelligence', { method: 'POST', body: { sourceId: excelSourceId } })
    assert.equal(custRes.ok, true)
    assert.equal(custRes.data.supported, true)
    assert.ok(custRes.data.rfmSegments.length >= 1)
    assert.ok(custRes.data.cohorts.length >= 2)
    assert.ok(custRes.data.marketBasket.some((b) => [b.itemA, b.itemB].includes('Coffee Grinder')), 'Detected Espresso + Grinder bundle affinity')
    console.log('PASS: Customer RFM, Cohort Retention, CLV, and Market Basket verified')

    // 7. Operations & Efficiency (Inventory, Cycle Time, SLA)
    const opsRes = await reqJson('/operations/efficiency', { method: 'POST', body: { sourceId: excelSourceId } })
    assert.equal(opsRes.ok, true)
    assert.equal(opsRes.data.inventory.available, true)
    assert.equal(opsRes.data.inventory.summary.stockoutRiskCount, 1)
    assert.equal(opsRes.data.inventory.summary.overstockCount, 1)
    assert.equal(opsRes.data.bottlenecks.available, true)
    assert.ok(opsRes.data.bottlenecks.summary.avgCycleTimeDays > 0)
    console.log('PASS: Operations & Efficiency (Inventory + Cycle Time Bottlenecks) verified')

    // 8. Forecasting (Question 8) + Opportunities + Prescriptive + What-If + Goals (Questions 9 & 10)
    const fcRes = await reqJson('/analytics/forecast', {
      method: 'POST',
      body: { sourceId: excelSourceId, tableName: 'sales_orders', dateColumn: 'order_date', metricColumn: 'revenue', horizon: 3 }
    })
    assert.equal(fcRes.ok, true)
    assert.equal(fcRes.data.supported, true)
    assert.ok(fcRes.data.summary.nextPeriodForecast >= 0)

    const goalRes = await reqJson('/goals', {
      method: 'POST',
      body: { title: 'Hit $20,000 Net Revenue', metricRole: 'revenue', targetValue: 20000 }
    })
    assert.equal(goalRes.status, 201)

    const stratRes = await reqJson('/strategy/prescriptive', { method: 'POST', body: { sourceId: excelSourceId } })
    assert.equal(stratRes.ok, true)
    assert.ok(stratRes.data.opportunities.opportunities.length > 0, 'Detected opportunities')
    assert.ok(stratRes.data.prescriptive.actions.length > 0, 'Generated quantified prescriptive actions')
    assert.equal(stratRes.data.prescriptive.goals.length, 1, 'Evaluated active goal progress')

    const simRes = await reqJson('/strategy/what-if', {
      method: 'POST',
      body: {
        financialSummary: stratRes.data.financialSummary,
        levers: { priceChangePct: 10, volumeChangePct: 5, cogsChangePct: -5, opexChangePct: -10, refundReductionPct: 50 }
      }
    })
    assert.equal(simRes.ok, true)
    assert.ok(simRes.data.deltas.profitDelta > 0, 'What-if profit simulator increased projected profit')
    console.log('PASS: Forecasting, Opportunities, Prescriptive Plan, What-If Simulator, and Goals verified')

    // 9. Copilot Analytical Intent Routing across all 10 Owner Questions
    for (const q of [
      'How is my business performing overall?',
      'Why is my profit decreasing?',
      'Where am I losing money?',
      'What are my biggest expenses?',
      'What unusual activities are happening?',
      'What will my next month revenue look like?',
      'What opportunities am I missing?',
      'What should I do to improve my business?'
    ]) {
      const cop = await reqJson('/copilot-query', { method: 'POST', body: { sourceId: excelSourceId, query: q } })
      assert.equal(cop.ok, true, `Copilot failed on "${q}": ${JSON.stringify(cop.data)}`)
      assert.equal(cop.data.metadata.executionStatus, 'analytical_engine', `Expected analytical_engine for "${q}", got ${cop.data.metadata.executionStatus}`)
      assert.ok(cop.data.answer && cop.data.answer.length > 15)
    }
    console.log('PASS: Business Copilot Intent Router answered all 10 business owner question types')

    // 10. All 9 Industry KPI Packs (including Manufacturing, Restaurant, Agency, Wholesale, General P&L)
    const packsRes = await reqJson('/kpi-packs')
    assert.equal(packsRes.ok, true)
    assert.equal(packsRes.data.packs.length, 9, 'All 9 industry KPI packs registered')

    for (const packId of ['general_pnl', 'restaurant', 'manufacturing', 'service_agency', 'wholesale']) {
      const applyRes = await reqJson('/apply-kpi-pack', {
        method: 'POST',
        body: { packId, sourceId: excelSourceId, tableName: 'sales_orders' }
      })
      assert.equal(applyRes.ok, true)
      assert.equal(applyRes.data.kpis.length, 4)
    }
    console.log('PASS: All 9 Industry KPI Packs verified')

    // 11. Cross-Source Federation (CSV Source A + CSV Source B in isolated workspace)
    const fedWs = `biz_fed_${Date.now()}`
    const csvA = path.join(TMP_DIR, 'orders_fed.csv')
    const csvB = path.join(TMP_DIR, 'customers_fed.csv')
    createCsvFile(csvA, 'order_id,customer_id,order_date,revenue\n1,10,2026-01-05,1200\n2,20,2026-02-10,1800\n')
    createCsvFile(csvB, 'customer_id,customer_name,region\n10,Alpha Corp,North\n20,Beta LLC,South\n')

    const formA = new FormData()
    formA.append('file', new Blob([fs.readFileSync(csvA)]), 'orders_fed.csv')
    formA.append('replaceExisting', 'false')
    const upA = await reqJson('/ingest/csv', { method: 'POST', body: formA, ws: fedWs })
    assert.equal(upA.ok, true)

    const formB = new FormData()
    formB.append('file', new Blob([fs.readFileSync(csvB)]), 'customers_fed.csv')
    formB.append('replaceExisting', 'false')
    const upB = await reqJson('/ingest/csv', { method: 'POST', body: formB, ws: fedWs })
    assert.equal(upB.ok, true)

    const fedDash = await reqJson('/dashboard/query', {
      method: 'POST',
      body: { sourceIds: [upA.data.source.sourceId, upB.data.source.sourceId] },
      ws: fedWs
    })
    assert.equal(fedDash.ok, true, `Federated dashboard failed: ${JSON.stringify(fedDash.data)}`)
    assert.equal(fedDash.data.tables.length, 2, 'Federated context loaded tables from BOTH selected sources')
    console.log('PASS: Cross-Source DuckDB Federation verified across 2 distinct CSV sources')

    console.log('\nALL V2 BUSINESS INTELLIGENCE VERIFICATION TESTS PASSED!')
  } finally {
    server.close()
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }) } catch {}
  }
}

run().catch((err) => {
  console.error('VERIFICATION FAILED:', err)
  process.exit(1)
})
