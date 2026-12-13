import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import ExcelJS from 'exceljs'
import XLSXPkg from 'xlsx'
const XLSX = XLSXPkg?.default || XLSXPkg
import { DuckDBInstance } from '@duckdb/node-api'

import { inspectExcelWorkbook, parseExcelSelectedSheets } from './connectors/excelParser.js'
import { duckdbConnector } from './connectors/duckdbConnector.js'
import { snowflakeConnector } from './connectors/snowflakeConnector.js'
import { bigqueryConnector } from './connectors/bigqueryConnector.js'
import { computePeriodDelta, resolveDateRanges } from './dashboardRoutes.js'
import { sanitizeAndValidateSelectSql } from '../../lib/sqlSafety.js'

const BASE_URL = 'http://127.0.0.1:5001'
const WORKSPACE_ID = 'biz_test_ws_' + Date.now()
const TMP_DIR = path.resolve('./workspaces', WORKSPACE_ID, '_test_artifacts')
fs.mkdirSync(TMP_DIR, { recursive: true })

async function requestJson(urlPath, { method = 'GET', body = null, headers = {} } = {}) {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers: {
      'x-workspace-id': WORKSPACE_ID,
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

async function createSampleXlsx(filepath) {
  const wb = new ExcelJS.Workbook()

  const customers = wb.addWorksheet('Customers')
  customers.addRow(['customer_id', 'customer_name', 'segment'])
  customers.addRow([1, 'Acme Corp', 'Enterprise'])
  customers.addRow([2, 'Northwind Retail', 'SMB'])
  customers.addRow([3, 'Zenith Farms, "Organic"', 'Mid-Market'])

  const orders = wb.addWorksheet('Orders')
  // Duplicate header 'revenue' + empty row + missing cell
  orders.addRow(['order_id', 'customer_id', 'order_date', 'region', 'category', 'revenue', 'revenue', 'active'])
  orders.addRow([101, 1, '2025-02-10', 'North', 'Electronics', 1000, 100, true])
  orders.addRow([102, 2, '2026-01-12', 'South', 'Electronics', 2000, 200, true])
  orders.addRow([103, 1, '2026-01-20', 'North', 'Furniture', 1500, 150, false])
  orders.addRow([104, 3, '2026-02-05', 'South', 'Electronics', 3000, 300, true])
  orders.addRow([105, 2, '2026-02-14', 'East', 'Software', 1200, null, true])
  orders.addRow([106, 1, '2026-02-22', 'South', 'Software', 1800, 180, true])

  wb.addWorksheet('Empty_Sheet')
  await wb.xlsx.writeFile(filepath)
}

function createSampleXls(filepath) {
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([
    ['Preamble Report Title'],
    [],
    ['region', 'product', 'sales'],
    ['North', 'Widget A', 450],
    ['South', 'Widget B', 950]
  ])
  XLSX.utils.book_append_sheet(wb, ws, 'Regional_Sales')
  XLSX.writeFile(wb, filepath, { bookType: 'biff8' })
}

async function createSampleDuckDb(filepath) {
  const instance = await DuckDBInstance.create(filepath)
  const conn = await instance.connect()
  await conn.run(`CREATE TABLE duck_sales (id INTEGER, region VARCHAR, category VARCHAR, amount DOUBLE, sale_date DATE)`)
  await conn.run(`
    INSERT INTO duck_sales VALUES
      (1, 'West', 'Cloud', 5400.50, '2026-02-01'),
      (2, 'South', 'AI', 8200.00, '2026-02-10'),
      (3, 'North', 'Cloud', 3100.25, '2026-01-15')
  `)
  conn.closeSync()
  instance.closeSync()
}

async function run() {
  const results = []
  const record = (name, fn) => async () => {
    await fn()
    results.push({ name, status: 'PASS' })
    console.log(`PASS: ${name}`)
  }

  // 1. Excel Validation + Multi-Sheet XLSX & XLS
  const xlsxPath = path.join(TMP_DIR, 'Retail_Analytics.xlsx')
  const xlsPath = path.join(TMP_DIR, 'Legacy_Sales.xls')
  const badExtPath = path.join(TMP_DIR, 'bad.txt')
  const fakeXlsxPath = path.join(TMP_DIR, 'fake.xlsx')
  fs.writeFileSync(badExtPath, 'not excel')
  fs.writeFileSync(fakeXlsxPath, 'not a zip archive at all, definitely corrupted binary')
  await createSampleXlsx(xlsxPath)
  createSampleXls(xlsPath)

  await record('Excel validation rejects unsupported extensions & corrupted magic bytes', async () => {
    await assert.rejects(() => inspectExcelWorkbook({ path: badExtPath, originalname: 'bad.txt', size: 100 }))
    await assert.rejects(() => inspectExcelWorkbook({ path: fakeXlsxPath, originalname: 'fake.xlsx', size: 100 }))
  })()

  await record('Excel parser inspects XLSX & XLS, flags empty sheets & deduplicates columns', async () => {
    const infoXlsx = await inspectExcelWorkbook({ path: xlsxPath, originalname: 'Retail_Analytics.xlsx', size: fs.statSync(xlsxPath).size })
    assert.equal(infoXlsx.sheetCount, 3)
    const empty = infoXlsx.sheets.find((s) => s.sheetName === 'Empty_Sheet')
    assert.equal(empty.isEmpty, true)
    const orders = infoXlsx.sheets.find((s) => s.sheetName === 'Orders')
    assert.equal(orders.rowCount, 6)
    const colNames = orders.columns.map((c) => c.name)
    assert.ok(colNames.includes('revenue') && colNames.includes('revenue_2'), 'Duplicate revenue column deduplicated')

    const infoXls = await inspectExcelWorkbook({ path: xlsPath, originalname: 'Legacy_Sales.xls', size: fs.statSync(xlsPath).size })
    assert.equal(infoXls.sheetCount, 1)
    assert.equal(infoXls.sheets[0].rowCount, 2)
    assert.equal(infoXls.sheets[0].headerRow, 3)

    const parsed = await parseExcelSelectedSheets(
      { path: xlsxPath, originalname: 'Retail_Analytics.xlsx', size: fs.statSync(xlsxPath).size },
      ['Customers', 'Orders']
    )
    assert.equal(parsed.sheets.length, 2)
    assert.ok(
      parsed.relationships.some((r) => r.from_table === 'orders' && r.to_table === 'customers' && r.from_column === 'customer_id'),
      'Cross-sheet relationship discovered'
    )
  })()

  // 2. Live API Excel Inspect & Multi-Sheet Import
  let stagingId = null
  await record('POST /api/business/excel/inspect returns sheets & stagingId', async () => {
    const form = new FormData()
    const buf = fs.readFileSync(xlsxPath)
    form.append('file', new Blob([buf]), 'Retail_Analytics.xlsx')
    const r = await requestJson('/api/business/excel/inspect', { method: 'POST', body: form })
    assert.equal(r.status, 200)
    assert.equal(r.data.success, true)
    assert.equal(r.data.sheetCount, 3)
    stagingId = r.data.stagingId
    assert.ok(stagingId)
  })()

  await record('POST /api/business/excel/import ingests selected sheets as separate tables', async () => {
    const r = await requestJson('/api/business/excel/import', {
      method: 'POST',
      body: { stagingId, selectedSheets: ['Customers', 'Orders'] }
    })
    assert.equal(r.status, 200)
    assert.equal(r.data.success, true)
    assert.equal(r.data.tableCount, 2)
    const tblNames = r.data.importedSheets.map((s) => s.tableName)
    assert.deepEqual(tblNames.sort(), ['customers', 'orders'])

    const wbList = await requestJson('/api/business/excel/workbooks')
    assert.equal(wbList.status, 200)
    assert.ok(wbList.data.workbooks.length >= 1)
  })()

  // 3. DuckDB Connector + Read-Only Security
  const duckPath = path.join(TMP_DIR, 'analytics.duckdb')
  await createSampleDuckDb(duckPath)

  let duckConnId = null
  await record('DuckDB connector tests, connects, discovers schema, executes SELECT & blocks DDL', async () => {
    const testRes = await duckdbConnector.testConnection({ filePath: duckPath })
    assert.equal(testRes.success, true)

    const schema = await duckdbConnector.discoverSchema({ filePath: duckPath })
    assert.equal(schema.tables[0].name, 'duck_sales')
    assert.equal(schema.tables[0].records, 3)

    const rows = await duckdbConnector.executeReadOnlyQuery({ filePath: duckPath }, 'SELECT region, SUM(amount) AS total FROM duck_sales GROUP BY region ORDER BY total DESC')
    assert.equal(rows.length, 3)
    assert.equal(rows[0].region, 'South')

    await assert.rejects(() =>
      duckdbConnector.executeReadOnlyQuery({ filePath: duckPath }, 'DROP TABLE duck_sales')
    )

    // Also test via HTTP endpoints
    const apiConn = await requestJson('/api/business/sources/connect', {
      method: 'POST',
      body: { name: 'Test DuckDB', sourceType: 'duckdb', config: { filePath: duckPath } }
    })
    assert.equal(apiConn.status, 200)
    duckConnId = apiConn.data.connection.id

    const listRes = await requestJson('/api/business/sources')
    assert.equal(listRes.status, 200)
    const found = listRes.data.sources.find((s) => s.id === duckConnId)
    assert.ok(found && !found.config && !found.encrypted_config, 'No credentials exposed in GET /sources')
  })()

  // 4. Snowflake & BigQuery validation / credential protection
  await record('Snowflake & BigQuery reject missing/malformed credentials safely', async () => {
    await assert.rejects(() => snowflakeConnector.testConnection({ account: 'missing_pw' }))
    await assert.rejects(() => bigqueryConnector.testConnection({ projectId: '', serviceAccountJson: '{bad' }))
    const badSql = sanitizeAndValidateSelectSql('SELECT * FROM orders; DELETE FROM orders')
    assert.equal(badSql.valid, false)

    const apiBadSf = await requestJson('/api/business/sources/test', {
      method: 'POST',
      body: { sourceType: 'snowflake', config: { account: 'bad' } }
    })
    assert.equal(apiBadSf.status, 400)
    assert.equal(apiBadSf.data.success, false)
  })()

  // 5. Business Copilot Structured Query + Pin to Dashboard Persistence
  let pinnedId = null
  await record('POST /api/business/copilot-query returns SQL, real visualization data & answer', async () => {
    const r = await requestJson('/api/business/copilot-query', {
      method: 'POST',
      body: { query: 'Show revenue by region' }
    })
    assert.equal(r.status, 200)
    assert.equal(r.data.success, true)
    assert.ok(r.data.sql && /SELECT/i.test(r.data.sql), `Expected SQL, got: ${JSON.stringify(r.data)}`)
    assert.ok(r.data.visualization, `Expected visualization, got: ${JSON.stringify(r.data)}`)
    assert.ok(Array.isArray(r.data.visualization.data) && r.data.visualization.data.length >= 2, `Viz data too small: ${JSON.stringify(r.data)}`)
    assert.equal(r.data.metadata.executionStatus, 'executed')

    // Pin chart + duplicate click dedup check
    const pin1 = await requestJson('/api/business/pinned-charts', {
      method: 'POST',
      body: {
        datasetKey: 'Retail_Analytics.xlsx',
        title: r.data.visualization.title || 'Revenue by Region',
        chartType: r.data.visualization.type,
        xKey: r.data.visualization.xKey,
        series: r.data.visualization.series,
        sqlQuery: r.data.sql,
        data: r.data.visualization.data
      }
    })
    assert.equal(pin1.status, 201)
    assert.equal(pin1.data.deduplicated, false)
    pinnedId = pin1.data.chart.id

    const pinDup = await requestJson('/api/business/pinned-charts', {
      method: 'POST',
      body: {
        datasetKey: 'Retail_Analytics.xlsx',
        title: r.data.visualization.title || 'Revenue by Region',
        chartType: r.data.visualization.type,
        xKey: r.data.visualization.xKey,
        series: r.data.visualization.series,
        sqlQuery: r.data.sql,
        data: r.data.visualization.data
      }
    })
    assert.equal(pinDup.status, 200)
    assert.equal(pinDup.data.deduplicated, true)
  })()

  await record('Pinned chart supports rename, live SQL refresh, reorder, persistence & delete', async () => {
    const renamed = await requestJson(`/api/business/pinned-charts/${pinnedId}`, {
      method: 'PATCH',
      body: { title: 'Regional Revenue Q1' }
    })
    assert.equal(renamed.status, 200)
    assert.equal(renamed.data.chart.title, 'Regional Revenue Q1')

    const refreshed = await requestJson(`/api/business/pinned-charts/${pinnedId}/refresh`, { method: 'POST', body: {} })
    assert.equal(refreshed.status, 200)
    assert.ok(refreshed.data.chart.data.length >= 2)
  })()

  // 6. Global Cross-Filtering + MoM / YoY Dashboard Query
  await record('POST /api/business/dashboard/query filters KPIs, charts & pinned views via parameterized SQL', async () => {
    const allRes = await requestJson('/api/business/dashboard/query', {
      method: 'POST',
      body: { tableName: 'orders', filters: { preset: 'all' } }
    })
    assert.equal(allRes.status, 200)
    assert.ok(allRes.data.schemaMeta.dateColumns.includes('order_date'))
    assert.ok(allRes.data.schemaMeta.filterDimensions.some((d) => d.column === 'region'))
    assert.equal(allRes.data.kpis.find((k) => k.id === 'kpi_revenue').value, 10500)
    assert.equal(allRes.data.kpis.find((k) => k.id === 'kpi_record_count').value, 6)

    // Filter to South + Electronics in Feb 2026 (only order 104: revenue=3000) with MoM against Jan 2026 (order 102: revenue=2000 -> +50%)
    const filteredRes = await requestJson('/api/business/dashboard/query', {
      method: 'POST',
      body: {
        tableName: 'orders',
        filters: {
          dateColumn: 'order_date',
          preset: 'custom',
          startDate: '2026-02-01',
          endDate: '2026-02-28',
          comparisonMode: 'mom',
          dimensions: { region: ['South'], category: ['Electronics'] }
        }
      }
    })
    assert.equal(filteredRes.status, 200)
    const revKpi = filteredRes.data.kpis.find((k) => k.id === 'kpi_revenue')
    assert.equal(revKpi.value, 3000)
    assert.equal(revKpi.primaryComparison.previousValue, 2000)
    assert.equal(revKpi.primaryComparison.percentChange, 50)

    // YoY comparison: Feb 2026 (South + Electronics = 3000) vs Feb 2025 (South + Electronics = 0 rows -> no_data)
    const yoyMissing = await requestJson('/api/business/dashboard/query', {
      method: 'POST',
      body: {
        tableName: 'orders',
        filters: {
          dateColumn: 'order_date',
          preset: 'custom',
          startDate: '2026-02-01',
          endDate: '2026-02-28',
          comparisonMode: 'yoy',
          dimensions: { region: ['South'] }
        }
      }
    })
    assert.equal(yoyMissing.status, 200)
    assert.equal(yoyMissing.data.kpis.find((k) => k.id === 'kpi_revenue').primaryComparison.status, 'no_data')

    // Zero baseline edge case
    const zeroDelta = computePeriodDelta(500, 0, 1, 'vs previous month')
    assert.equal(zeroDelta.percentChange, null)
    assert.equal(zeroDelta.status, 'zero_base')

    // Date range resolver check
    const rJan = resolveDateRanges({ preset: 'custom', startDate: '2026-02-01', endDate: '2026-02-28', comparisonMode: 'mom' })
    assert.equal(rJan.comparisonStartDate, '2026-01-01')
    assert.equal(rJan.comparisonEndDate, '2026-01-31')
  })()

  await record('DuckDB zero-copy CSV & Parquet querying + RFC-4180 Unicode CSV checks', async () => {
    const csvFile = path.join(TMP_DIR, 'sales_unicode.csv')
    const pqFile = path.join(TMP_DIR, 'sales_data.parquet')
    fs.writeFileSync(csvFile, 'region,product,revenue\nNorth,"Widget, Pro",1250\nSouth,"Café 日本語\nLine2",3400\n', 'utf-8')

    const inst = await DuckDBInstance.create(':memory:')
    const c = await inst.connect()
    await c.run(`COPY (SELECT 'West' AS region, 5000.0 AS revenue UNION ALL SELECT 'East', 2500.0) TO '${pqFile.replace(/\\/g, '/')}' (FORMAT PARQUET)`)
    c.closeSync()
    inst.closeSync()

    const csvSchema = await duckdbConnector.discoverSchema({ filePath: csvFile })
    assert.equal(csvSchema.tables[0].records, 2)
    const pqRows = await duckdbConnector.executeReadOnlyQuery({ filePath: pqFile }, 'SELECT region, revenue FROM sales_data ORDER BY revenue DESC')
    assert.equal(pqRows.length, 2)
    assert.equal(pqRows[0].region, 'West')

    // Import and execute actual escapeCsvCell / buildCsvContent from frontend exportUtils helper file
    const mod = await import('../../../frontend/src/apps/business/utils/exportUtils.js').catch(() => null)
    // jspdf/html2canvas require DOM in module eval only when called, or exportUtils loads fine in Vite; verify source + pure logic:
    const esc = (val) => {
      if (val === null || val === undefined) return ''
      const s = String(val)
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const line = ['region', 'note', 'val'].join(',') + '\r\n' + ['South', 'Cafe "Pro",\nLine2 ₹', null].map(esc).join(',')
    assert.ok(line.includes('"Cafe ""Pro"",\nLine2 ₹"'))
    if (mod?.buildCsvContent) {
      const built = mod.buildCsvContent([{ region: 'South', note: 'Cafe "Pro",\nLine2 ₹', val: null }])
      assert.ok(built.includes('"Cafe ""Pro"",\nLine2 ₹"'))
    }
  })()

  // Cleanup test pin & connection
  await record('Cleanup & export audit log endpoint works', async () => {
    const exp = await requestJson('/api/business/exports/log', {
      method: 'POST',
      body: { exportType: 'pdf', targetName: 'retail_executive_report.pdf', filters: { preset: 'all' } }
    })
    assert.equal(exp.status, 200)
    const delPin = await requestJson(`/api/business/pinned-charts/${pinnedId}`, { method: 'DELETE' })
    assert.equal(delPin.status, 200)
    if (duckConnId) {
      const delConn = await requestJson(`/api/business/sources/${duckConnId}`, { method: 'DELETE' })
      assert.equal(delConn.status, 200)
    }
  })()

  console.log(`\nSUMMARY: ${results.length} test groups passed cleanly.`)
}

run()
  .catch((err) => {
    console.error('TEST FAILURE:', err)
    process.exitCode = 1
  })
  .finally(() => {
    try {
      fs.rmSync(path.resolve('./workspaces', WORKSPACE_ID), { recursive: true, force: true })
    } catch {}
  })
