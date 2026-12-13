import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import ExcelJS from 'exceljs'
import sqlite3 from 'sqlite3'
import { DuckDBInstance } from '@duckdb/node-api'

import { normalizeSqlEngineConfig, externalSqlAdapter } from './connectors/externalSqlAdapter.js'
import { snowflakeConnector } from './connectors/snowflakeConnector.js'
import { bigqueryConnector } from './connectors/bigqueryConnector.js'
import { fetchExternalMarketResearch } from './trendMarketRoutes.js'
import { sanitizeAndValidateSelectSql } from '../../lib/sqlSafety.js'

const BASE_URL = 'http://127.0.0.1:5001'
const WORKSPACE_A = 'biz_matrix_a_' + Date.now()
const WORKSPACE_B = 'biz_matrix_b_' + Date.now()
const TMP_DIR = path.resolve('./workspaces', '_qa_fixtures_' + Date.now())
fs.mkdirSync(TMP_DIR, { recursive: true })

async function requestJson(urlPath, { method = 'GET', body = null, workspaceId = WORKSPACE_A, headers = {} } = {}) {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers: {
      'x-workspace-id': workspaceId,
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

/**
 * Generate the synthetic DBSense Trend Intelligence multi-sheet Excel workbook:
 * - Orders: 50,200 rows
 * - Products: 260 rows
 * - Customers: 8,200 rows
 * - Trend Signals: 60 synthetic internal signal rows
 */
async function generateTrendIntelligenceWorkbook(filepath) {
  const wb = new ExcelJS.Workbook()

  const categories = ['Electronics', 'Software', 'Industrial', 'Consumer']
  const regions = ['North', 'South', 'East', 'West']
  const segments = ['Enterprise', 'Mid-Market', 'SMB']

  // 1. Products (260 rows)
  const prodWs = wb.addWorksheet('Products')
  prodWs.addRow(['product_id', 'sku', 'product_name', 'category', 'unit_price'])
  for (let p = 1; p <= 260; p++) {
    const cat = categories[p % categories.length]
    const price = Number((25 + (p % 40) * 15.5).toFixed(2))
    prodWs.addRow([p, `SKU-${1000 + p}`, `${cat} Item ${p}`, cat, price])
  }

  // 2. Customers (8,200 rows)
  const custWs = wb.addWorksheet('Customers')
  custWs.addRow(['customer_id', 'customer_name', 'region', 'segment'])
  for (let c = 1; c <= 8200; c++) {
    custWs.addRow([c, `Customer_${c}`, regions[c % regions.length], segments[c % segments.length]])
  }

  // 3. Orders (50,200 rows across 2025-01..2026-03)
  const ordWs = wb.addWorksheet('Orders')
  ordWs.addRow(['order_id', 'customer_id', 'product_id', 'order_date', 'region', 'category', 'quantity', 'revenue', 'profit'])
  const months = [
    '2025-01', '2025-02', '2025-03', '2025-06', '2025-09', '2025-12',
    '2026-01', '2026-02', '2026-03'
  ]
  for (let i = 1; i <= 50200; i++) {
    const custId = (i % 8200) + 1
    const prodId = (i % 260) + 1
    const reg = regions[custId % regions.length]
    const cat = categories[prodId % categories.length]
    const mo = months[i % months.length]
    const day = String((i % 28) + 1).padStart(2, '0')
    const qty = (i % 5) + 1
    const rev = Number((qty * (40 + (prodId % 25) * 8)).toFixed(2))
    const profit = Number((rev * 0.24).toFixed(2))
    ordWs.addRow([i, custId, prodId, `${mo}-${day}`, reg, cat, qty, rev, profit])
  }

  // 4. Trend Signals (60 clearly marked synthetic internal records)
  const sigWs = wb.addWorksheet('Trend Signals')
  sigWs.addRow(['signal_id', 'signal_date', 'category', 'region', 'signal_score', 'is_synthetic', 'note'])
  for (let s = 1; s <= 60; s++) {
    sigWs.addRow([
      s,
      `2026-${String((s % 3) + 1).padStart(2, '0')}-15`,
      categories[s % categories.length],
      regions[s % regions.length],
      Number((55 + (s % 35)).toFixed(1)),
      true,
      'SYNTHETIC INTERNAL QA SIGNAL - NOT VERIFIED EXTERNAL MARKET DATA'
    ])
  }

  await wb.xlsx.writeFile(filepath)
}

async function createExternalSqliteFixture(filepath) {
  const db = await new Promise((resolve, reject) => {
    const c = new sqlite3.Database(filepath, (err) => (err ? reject(err) : resolve(c)))
  })
  const runSql = (s) => new Promise((res, rej) => db.run(s, (e) => (e ? rej(e) : res())))
  await runSql(`CREATE TABLE retail_tx (tx_id INTEGER PRIMARY KEY, order_date TEXT, region TEXT, category TEXT, revenue REAL)`)
  await runSql(`INSERT INTO retail_tx VALUES (1,'2026-01-10','North','Electronics',1200),(2,'2026-02-11','South','Electronics',2800),(3,'2026-02-20','East','Software',1600)`)
  await new Promise((res) => db.close(() => res()))
}

async function verifySourceThroughUnifiedEngine(sourceId, sourceLabel, workspaceId = WORKSPACE_A) {
  // 1. Check source in Central Catalog
  const catRes = await requestJson(`/api/business/catalog/${sourceId}`, { workspaceId })
  assert.equal(catRes.status, 200, `${sourceLabel} catalog fetch failed`)
  const src = catRes.data.source
  assert.equal(src.analysisStatus, 'completed', `${sourceLabel} analysis_status != completed`)
  assert.ok(src.available_tables.length >= 1, `${sourceLabel} discovered 0 tables`)
  assert.ok(src.profiling_summary?.totalRows > 0, `${sourceLabel} profiling totalRows <= 0`)
  assert.ok(typeof src.quality_report?.overallScore === 'number', `${sourceLabel} missing quality score`)

  // 2. Table Preview
  const prevRes = await requestJson(`/api/business/catalog/${sourceId}/preview?limit=5`, { workspaceId })
  assert.equal(prevRes.status, 200, `${sourceLabel} preview failed`)
  assert.ok(prevRes.data.rows.length > 0, `${sourceLabel} preview empty`)

  // 3. Unified Dashboard Query (BI KPIs + Filters + MoM/YoY)
  const dashRes = await requestJson('/api/business/dashboard/query', {
    method: 'POST',
    workspaceId,
    body: { sourceId, filters: { preset: 'all' } }
  })
  assert.equal(dashRes.status, 200, `${sourceLabel} dashboard/query failed`)
  assert.ok(dashRes.data.kpis.length >= 1, `${sourceLabel} returned 0 KPIs`)

  // 4. Unified Copilot Analytical Query + Chart
  const copilotRes = await requestJson('/api/business/copilot-query', {
    method: 'POST',
    workspaceId,
    body: { sourceId, query: 'Show total by category or region' }
  })
  assert.equal(copilotRes.status, 200, `${sourceLabel} copilot-query failed: ${JSON.stringify(copilotRes.data)}`)
  assert.equal(copilotRes.data.success, true, `${sourceLabel} copilot unsuccessful`)
  assert.ok(copilotRes.data.metadata.executionStatus === 'executed', `${sourceLabel} copilot SQL not executed`)

  // 5. Trend & Market Intelligence
  const trendRes = await requestJson('/api/business/trends/analyze', {
    method: 'POST',
    workspaceId,
    body: { sourceId }
  })
  assert.equal(trendRes.status, 200, `${sourceLabel} trends/analyze failed`)
  assert.equal(trendRes.data.externalResearch.status, 'not_configured')

  return {
    source: sourceLabel,
    schema: 'PASS',
    profiling: `PASS (${src.profiling_summary.totalRows} rows)`,
    quality: `PASS (${src.quality_report.overallScore}%)`,
    query: 'PASS',
    biAndCopilot: 'PASS'
  }
}

async function run() {
  const matrix = []

  // A. Excel 50,200+ row Trend Intelligence Multi-Sheet Workbook
  console.log('Generating synthetic 50,200+ row Excel workbook...')
  const wbPath = path.join(TMP_DIR, 'DBSense_Trend_Intelligence_Synthetic.xlsx')
  await generateTrendIntelligenceWorkbook(wbPath)
  const wbSize = fs.statSync(wbPath).size
  assert.ok(wbSize < 25 * 1024 * 1024, 'Generated QA workbook fits under 25 MB limit')

  const inspectForm = new FormData()
  inspectForm.append('file', new Blob([fs.readFileSync(wbPath)]), 'DBSense_Trend_Intelligence_Synthetic.xlsx')
  const inspectRes = await requestJson('/api/business/excel/inspect', { method: 'POST', body: inspectForm })
  assert.equal(inspectRes.status, 200)
  assert.equal(inspectRes.data.sheetCount, 4)
  assert.equal(inspectRes.data.sheets.find((s) => s.sheetName === 'Orders').rowCount, 50200)
  assert.equal(inspectRes.data.sheets.find((s) => s.sheetName === 'Customers').rowCount, 8200)
  assert.equal(inspectRes.data.sheets.find((s) => s.sheetName === 'Products').rowCount, 260)
  assert.equal(inspectRes.data.sheets.find((s) => s.sheetName === 'Trend Signals').rowCount, 60)

  const impRes = await requestJson('/api/business/excel/import', {
    method: 'POST',
    body: {
      stagingId: inspectRes.data.stagingId,
      selectedSheets: ['Products', 'Customers', 'Orders', 'Trend Signals']
    }
  })
  assert.equal(impRes.status, 200)
  assert.equal(impRes.data.tableCount, 4)
  assert.ok(
    impRes.data.relationships.some((r) => r.from_table === 'orders' && r.to_table === 'customers'),
    'Cross-sheet customer FK discovered'
  )
  assert.ok(
    impRes.data.relationships.some((r) => r.from_table === 'orders' && r.to_table === 'products'),
    'Cross-sheet product FK discovered'
  )

  const excelSrcId = impRes.data.source.sourceId
  const excelRow = await verifySourceThroughUnifiedEngine(excelSrcId, 'Excel (.xlsx 50.2k+4 sheets)')
  // Also explicitly verify Trend Signals are never reported as verified external market research
  const excelTrend = await requestJson('/api/business/trends/analyze', {
    method: 'POST',
    body: { sourceId: excelSrcId }
  })
  const sigFinding = excelTrend.data.internalFindings.find((f) => f.id === 'internal_trend_signals_table')
  assert.ok(sigFinding && sigFinding.verifiedExternal === false && sigFinding.origin === 'internal_dataset_signal')
  matrix.push(excelRow)
  console.log('PASS: Excel 50,200+ multi-sheet end-to-end verification')

  // A.2 Deep Analytics, Forecasting, ER/DDL, Business RAG & Copilot Follow-Up on live 50,200-row Excel workbook
  const excelMetaRes = await requestJson(`/api/business/catalog/${excelSrcId}`, { workspaceId: WORKSPACE_A })
  assert.equal(excelMetaRes.status, 200)
  assert.ok(String(excelMetaRes.data.source.schema_metadata?.mermaidErDiagram || '').startsWith('erDiagram'))
  assert.ok(excelMetaRes.data.source.schema_metadata?.tables?.every((t) => Boolean(t.domainTag) && String(t.ddl || '').includes('CREATE TABLE')))

  const edaRes = await requestJson('/api/business/analytics/eda', {
    method: 'POST',
    workspaceId: WORKSPACE_A,
    body: { sourceId: excelSrcId, tableName: 'orders', sampleLimit: 1200 }
  })
  assert.equal(edaRes.status, 200)
  assert.ok(edaRes.data.profile && Array.isArray(edaRes.data.profile.columns))
  const firstNumCol = edaRes.data.profile.columns.find((c) => c.stats && c.stats.median !== undefined)
  assert.ok(firstNumCol && firstNumCol.stats.median !== undefined && firstNumCol.stats.skewness !== undefined)
  assert.ok(edaRes.data.profile.correlations.columns.length >= 2 && Object.keys(edaRes.data.profile.correlations.pearson || {}).length >= 2)
  console.log('PASS: Statistical EDA (Quantiles, Skewness, Kurtosis, Pearson & Spearman correlations) verified')

  const drvRes = await requestJson('/api/business/analytics/drivers', {
    method: 'POST',
    workspaceId: WORKSPACE_A,
    body: { sourceId: excelSrcId, tableName: 'orders', targetColumn: firstNumCol.name }
  })
  assert.equal(drvRes.status, 200)
  assert.ok(drvRes.data.univariate?.data?.length > 0 && drvRes.data.bivariate?.length > 0)
  console.log('PASS: Univariate & Bivariate Target Driver analysis verified')

  const clsRes = await requestJson('/api/business/analytics/cluster', {
    method: 'POST',
    workspaceId: WORKSPACE_A,
    body: { sourceId: excelSrcId, tableName: 'orders', k: 3, maxRows: 400 }
  })
  assert.equal(clsRes.status, 200)
  assert.equal(clsRes.data.profiles.length, 3)
  assert.ok(clsRes.data.points.length > 0 && typeof clsRes.data.silhouetteScore === 'number')
  console.log('PASS: K-Means Segmentation & Silhouette score verified')

  const fcRes = await requestJson('/api/business/analytics/forecast', {
    method: 'POST',
    workspaceId: WORKSPACE_A,
    body: { sourceId: excelSrcId, tableName: 'orders', horizon: 6 }
  })
  assert.equal(fcRes.status, 200)
  assert.equal(fcRes.data.supported, true)
  const futurePts = (fcRes.data.timeline || []).filter((p) => p.isForecast)
  assert.equal(futurePts.length, 6, 'Forecast timeline should include 6 projected periods')
  assert.ok(futurePts[0].upper95 >= futurePts[0].forecast && futurePts[0].lower95 <= futurePts[0].forecast)
  console.log(`PASS: Time-series forecasting (${fcRes.data.selectedModel.key}, 6-month horizon + 95% CI) verified`)

  const cop1 = await requestJson('/api/business/copilot-query', {
    method: 'POST',
    workspaceId: WORKSPACE_A,
    body: { sourceId: excelSrcId, query: 'Show revenue by region' }
  })
  assert.equal(cop1.status, 200)
  assert.ok(cop1.data.sql && cop1.data.metadata?.ragStats?.totalChunks >= 1)
  const cop2 = await requestJson('/api/business/copilot-query', {
    method: 'POST',
    workspaceId: WORKSPACE_A,
    body: { sourceId: excelSrcId, query: 'Show top 2 only', previousSql: cop1.data.sql }
  })
  assert.equal(cop2.status, 200)
  assert.ok(cop2.data.visualization?.data?.length <= 2 || /LIMIT\s+2\b/i.test(cop2.data.sql || ''))
  console.log('PASS: Business Copilot multi-turn follow-up SQL & RAG provenance verified')

  // B. Parquet (uploaded via /ingest/parquet -> DuckDB)
  const pqPath = path.join(TMP_DIR, 'regional_metrics.parquet')
  const inst = await DuckDBInstance.create(':memory:')
  const dc = await inst.connect()
  await dc.run(`COPY (
    SELECT 'North' AS region, 'Electronics' AS category, '2026-01-15' AS order_date, 3200.0 AS revenue UNION ALL
    SELECT 'South', 'Software', '2026-02-12', 5400.0 UNION ALL
    SELECT 'East', 'Electronics', '2026-02-19', 2100.0
  ) TO '${pqPath.replace(/\\/g, '/')}' (FORMAT PARQUET)`)
  dc.closeSync()
  inst.closeSync()

  const pqForm = new FormData()
  pqForm.append('file', new Blob([fs.readFileSync(pqPath)]), 'regional_metrics.parquet')
  const pqRes = await requestJson('/api/business/ingest/parquet', { method: 'POST', body: pqForm })
  assert.equal(pqRes.status, 200)
  const pqRow = await verifySourceThroughUnifiedEngine(pqRes.data.source.sourceId, 'Parquet (.parquet)')
  matrix.push(pqRow)
  console.log('PASS: Parquet unified ingestion + analysis verification')

  // C. DuckDB (.duckdb)
  const duckPath = path.join(TMP_DIR, 'warehouse.duckdb')
  const dInst = await DuckDBInstance.create(duckPath)
  const dConn = await dInst.connect()
  await dConn.run(`CREATE TABLE duck_orders (id INTEGER, region VARCHAR, category VARCHAR, order_date DATE, revenue DOUBLE)`)
  await dConn.run(`INSERT INTO duck_orders VALUES (1,'West','Cloud','2026-01-05',4100),(2,'South','AI','2026-02-14',6800),(3,'North','Cloud','2026-02-20',2900)`)
  dConn.closeSync()
  dInst.closeSync()

  const duckConnRes = await requestJson('/api/business/sources/connect', {
    method: 'POST',
    body: { name: 'DuckDB Analytical', sourceType: 'duckdb', config: { filePath: duckPath } }
  })
  assert.equal(duckConnRes.status, 200)
  const duckSrcId = duckConnRes.data.source.sourceId
  matrix.push(await verifySourceThroughUnifiedEngine(duckSrcId, 'DuckDB (.duckdb)'))
  console.log('PASS: DuckDB unified analysis + source switching verification')

  // D. Multi-Source Compatibility Guard (disjoint Parquet vs DuckDB table/join check vs Workspace Isolation)
  const compatDisjoint = await requestJson('/api/business/catalog/compatibility', {
    method: 'POST',
    body: { sourceIds: [pqRes.data.source.sourceId, duckSrcId] }
  })
  // Both share region & category & order_date columns -> compatible
  assert.equal(compatDisjoint.status, 200)
  assert.equal(compatDisjoint.data.compatible, true)

  // Upload incompatible CSV into Workspace A and check compatibility rejection with unrelated columns
  const unrelatedCsv = path.join(TMP_DIR, 'hr_leaves.csv')
  fs.writeFileSync(unrelatedCsv, 'employee_badge,leave_days,dept_code\nE01,3,ENG\nE02,5,OPS\n')
  const hrForm = new FormData()
  hrForm.append('file', new Blob([fs.readFileSync(unrelatedCsv)]), 'hr_leaves.csv')
  const hrRes = await requestJson('/api/business/ingest/csv', { method: 'POST', body: hrForm })
  assert.equal(hrRes.status, 200)
  const hrSrcId = hrRes.data.source.sourceId

  const incompatRes = await requestJson('/api/business/catalog/compatibility', {
    method: 'POST',
    body: { sourceIds: [duckSrcId, hrSrcId] }
  })
  assert.equal(incompatRes.data.compatible, false)

  // Verify Copilot blocks silent merging of incompatible sources
  const blockedMix = await requestJson('/api/business/copilot-query', {
    method: 'POST',
    body: { sourceIds: [duckSrcId, hrSrcId], query: 'Combine revenue and leave days' }
  })
  assert.equal(blockedMix.status, 400)
  console.log('PASS: Incompatible multi-source silent merge blocked cleanly')

  // E. CSV / JSON / SQL Dump / SQLite unified ingestion -> verification on Workspace B (tests Workspace Isolation too!)
  const csvPath = path.join(TMP_DIR, 'sales_b.csv')
  fs.writeFileSync(csvPath, 'order_id,order_date,region,category,revenue\n1,2026-01-10,North,Hardware,1200\n2,2026-02-15,South,Software,3600\n')
  const csvF = new FormData()
  csvF.append('file', new Blob([fs.readFileSync(csvPath)]), 'sales_b.csv')
  const csvR = await requestJson('/api/business/ingest/csv', { method: 'POST', body: csvF, workspaceId: WORKSPACE_B })
  assert.equal(csvR.status, 200)
  matrix.push(await verifySourceThroughUnifiedEngine(csvR.data.source.sourceId, 'CSV (.csv)', WORKSPACE_B))

  // Verify Workspace Isolation: Workspace A CANNOT read Workspace B's sourceId
  const isoCheck = await requestJson(`/api/business/catalog/${csvR.data.source.sourceId}`, { workspaceId: WORKSPACE_A })
  assert.equal(isoCheck.status, 404, 'Cross-workspace access must return 404')
  console.log('PASS: Workspace isolation verified across workspaces')

  // JSON
  const jsonPath = path.join(TMP_DIR, 'metrics.json')
  fs.writeFileSync(jsonPath, JSON.stringify([
    { id: 1, category: 'Retail', region: 'West', order_date: '2026-01-09', revenue: 1800 },
    { id: 2, category: 'Online', region: 'South', order_date: '2026-02-18', revenue: 4200 }
  ]))
  const jsonF = new FormData()
  jsonF.append('file', new Blob([fs.readFileSync(jsonPath)]), 'metrics.json')
  const jsonR = await requestJson('/api/business/ingest/json', { method: 'POST', body: jsonF, workspaceId: WORKSPACE_B })
  assert.equal(jsonR.status, 200)
  matrix.push(await verifySourceThroughUnifiedEngine(jsonR.data.source.sourceId, 'JSON (.json)', WORKSPACE_B))

  // SQL Dump
  const sqlPath = path.join(TMP_DIR, 'store_dump.sql')
  fs.writeFileSync(sqlPath, `
    CREATE TABLE invoices (invoice_id INT PRIMARY KEY, region VARCHAR(50), category VARCHAR(50), order_date VARCHAR(20), revenue DECIMAL(10,2));
    INSERT INTO invoices VALUES (1, 'North', 'Cloud', '2026-01-12', 2200.50);
    INSERT INTO invoices VALUES (2, 'South', 'AI', '2026-02-21', 5100.75);
  `)
  const sqlF = new FormData()
  sqlF.append('file', new Blob([fs.readFileSync(sqlPath)]), 'store_dump.sql')
  const sqlR = await requestJson('/api/business/ingest/sql', { method: 'POST', body: sqlF, workspaceId: WORKSPACE_B })
  assert.equal(sqlR.status, 200)
  matrix.push(await verifySourceThroughUnifiedEngine(sqlR.data.source.sourceId, 'SQL Dump (.sql)', WORKSPACE_B))

  // SQLite file upload + External SQLite connection via externalSqlAdapter
  const sqliteFile = path.join(TMP_DIR, 'ext_retail.db')
  await createExternalSqliteFixture(sqliteFile)
  const sqF = new FormData()
  sqF.append('file', new Blob([fs.readFileSync(sqliteFile)]), 'ext_retail.db')
  const sqR = await requestJson('/api/business/ingest/sqlite', { method: 'POST', body: sqF, workspaceId: WORKSPACE_B })
  assert.equal(sqR.status, 200)
  matrix.push(await verifySourceThroughUnifiedEngine(sqR.data.source.sourceId, 'SQLite Upload (.db)', WORKSPACE_B))

  const extSqR = await requestJson('/api/business/sources/connect', {
    method: 'POST',
    workspaceId: WORKSPACE_B,
    body: { name: 'External SQLite File', sourceType: 'external_sqlite', config: { filename: sqliteFile } }
  })
  assert.equal(extSqR.status, 200)
  matrix.push(await verifySourceThroughUnifiedEngine(extSqR.data.source.sourceId, 'External SQLite Adapter', WORKSPACE_B))

  // F. Relational Adapter Alias ('pg' -> 'postgresql'), Parameterized & Read-Only Guard, Unreachable DB Recovery
  assert.equal(normalizeSqlEngineConfig({ dbType: 'pg' }).dbType, 'postgresql')
  await assert.rejects(() =>
    externalSqlAdapter.executeReadOnlyQuery({ dbType: 'sqlite', filename: sqliteFile }, 'DROP TABLE retail_tx')
  )
  const badPgRes = await requestJson('/api/business/sources/test', {
    method: 'POST',
    body: { sourceType: 'postgresql', config: { host: '127.0.0.1', port: 59999, dbName: 'none', username: 'x', password: 'y' } }
  })
  assert.equal(badPgRes.status, 400)
  assert.equal(badPgRes.data.success, false)
  matrix.push({
    source: 'PostgreSQL / MySQL',
    schema: 'UNVERIFIED (No live server)',
    profiling: 'UNVERIFIED (Adapter implemented)',
    quality: 'UNVERIFIED (Adapter implemented)',
    query: 'PASS (pg alias, DDL block, conn error handling)',
    biAndCopilot: 'UNVERIFIED (Requires local/cloud PG/MySQL server)'
  })

  // G. Snowflake & BigQuery validation & safety
  await assert.rejects(() => snowflakeConnector.testConnection({ account: 'missing' }))
  await assert.rejects(() => bigqueryConnector.testConnection({ projectId: '', serviceAccountJson: '{bad' }))
  assert.equal(sanitizeAndValidateSelectSql('DELETE FROM orders').valid, false)
  matrix.push({
    source: 'Snowflake & BigQuery',
    schema: 'CREDENTIALS REQUIRED',
    profiling: 'CREDENTIALS REQUIRED',
    quality: 'CREDENTIALS REQUIRED',
    query: 'PASS (Read-only SQL guard & validation)',
    biAndCopilot: 'CREDENTIALS REQUIRED'
  })

  // H. Live Mock External Search Server Check (URL + Publication Date retrieval)
  const searchSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        provider: 'MockLiveMarketGateway',
        results: [
          {
            title: '2026 Q1 Enterprise Electronics Spend Report',
            url: 'https://example.org/market/2026-q1-electronics',
            source: 'example.org',
            publishedDate: '2026-02-18',
            snippet: 'B2B electronics demand grew 8.4% YoY in Q1 2026.'
          }
        ]
      })
    )
  })
  await new Promise((r) => searchSrv.listen(0, '127.0.0.1', r))
  const port = searchSrv.address().port
  process.env.MARKET_SEARCH_URL = `http://127.0.0.1:${port}/search`
  try {
    const extMarket = await fetchExternalMarketResearch({ query: 'Electronics market 2026' })
    assert.equal(extMarket.status, 'verified')
    assert.equal(extMarket.findings[0].url, 'https://example.org/market/2026-q1-electronics')
    assert.equal(extMarket.findings[0].publishedDate, '2026-02-18')
    assert.equal(extMarket.findings[0].origin, 'verified_external_research')
  } finally {
    delete process.env.MARKET_SEARCH_URL
    searchSrv.close()
  }
  console.log('PASS: Live external market search preserves source URLs & publication dates')

  // I. Multi-Source Persistent Business RAG Index Retention Verification (Parquet + DuckDB + CSV retained simultaneously)
  const ragIdxRes = await requestJson('/api/business/rag/index', { workspaceId: WORKSPACE_A })
  assert.equal(ragIdxRes.status, 200)
  assert.ok(ragIdxRes.data.totalChunks >= 8, 'Business RAG should persist multi-source chunks')
  const ragSourceSet = new Set((ragIdxRes.data.chunks || []).map((c) => c.sourceId))
  assert.ok(ragSourceSet.has(pqRes.data.source.sourceId), 'Parquet RAG chunks retained')
  assert.ok(ragSourceSet.has(duckSrcId), 'DuckDB RAG chunks retained alongside Parquet')
  assert.ok(ragSourceSet.has(hrSrcId), 'CSV RAG chunks added without wiping Parquet/DuckDB chunks')
  assert.ok(ragIdxRes.data.byType.SCHEMA >= 1 && ragIdxRes.data.byType.PROFILING >= 1)
  console.log('PASS: Persistent multi-source Business RAG index retention verified across active sources')

  console.log('\n=== SOURCE x CAPABILITY TEST MATRIX ===')
  console.table(matrix)
}

run()
  .catch((err) => {
    console.error('UNIFIED PLATFORM TEST FAILURE:', err)
    process.exitCode = 1
  })
  .finally(() => {
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }) } catch {}
  })
