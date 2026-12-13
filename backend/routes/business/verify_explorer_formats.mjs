import express from 'express'
import http from 'node:http'
import assert from 'node:assert/strict'
import businessRoutes from './index.js'
import uploadRoutes from '../uploadRoutes.js'
import {
  detectColumnsSchema,
  applyFiltersAndSort,
  computeFilteredMetricSummary
} from '../../../frontend/src/shared/lib/filterEngine.js'

// 1. Direct shared filterEngine tests
const movies = [
  { Movie_Name: 'Night Shift', Genre: 'Horror', Release_Year: 2019, IMDb_Rating: 7.4, Revenue: '$120M', Budget: 15000000, Director: 'A. Aster', Runtime: 118, Is_Sequel: false },
  { Movie_Name: 'Silent Vault', Genre: 'Horror', Release_Year: 2014, IMDb_Rating: 6.2, Revenue: '$45M', Budget: 8000000, Director: 'J. Wan', Runtime: 102, Is_Sequel: true },
  { Movie_Name: 'Skyward', Genre: 'Action', Release_Year: 2021, IMDb_Rating: 8.3, Revenue: '$350M', Budget: 90000000, Director: 'C. Nolan', Runtime: 145, Is_Sequel: false },
  { Movie_Name: 'Deep Glass', Genre: 'Drama', Release_Year: 2020, IMDb_Rating: 8.1, Revenue: '$80M', Budget: 22000000, Director: 'D. Villeneuve', Runtime: 132, Is_Sequel: false },
  { Movie_Name: 'Lost Echo', Genre: 'Horror', Release_Year: 2022, IMDb_Rating: 7.9, Revenue: '$150M', Budget: 20000000, Director: '', Runtime: 126, Is_Sequel: true }
]

const schemas = detectColumnsSchema(movies)
assert.equal(schemas.find((c) => c.name === 'IMDb_Rating').dataType, 'number')
assert.equal(schemas.find((c) => c.name === 'Is_Sequel').dataType, 'boolean')

const horrorHigh = applyFiltersAndSort(movies, {
  columnSchemas: schemas,
  logic: 'AND',
  filters: [
    { enabled: true, column: 'Genre', operator: 'eq', value: 'Horror' },
    { enabled: true, column: 'IMDb_Rating', operator: 'gt', value: '7' }
  ]
})
assert.equal(horrorHigh.length, 2)
const revSum = computeFilteredMetricSummary(horrorHigh, 'Revenue', 'Genre')
assert.equal(revSum.numeric.sum, 270000000)
assert.equal(revSum.numeric.avg, 135000000)

const betweenRes = applyFiltersAndSort(movies, {
  columnSchemas: schemas,
  filters: [{ enabled: true, column: 'IMDb_Rating', operator: 'between', value: '7', valueEnd: '9' }]
})
assert.equal(betweenRes.length, 4)

const emptyDir = applyFiltersAndSort(movies, {
  columnSchemas: schemas,
  filters: [{ enabled: true, column: 'Director', operator: 'is_empty' }]
})
assert.equal(emptyDir.length, 1)

const orRes = applyFiltersAndSort(movies, {
  columnSchemas: schemas,
  logic: 'OR',
  filters: [
    { enabled: true, column: 'Genre', operator: 'eq', value: 'Action' },
    { enabled: true, column: 'Runtime', operator: 'gt', value: '130' }
  ]
})
assert.equal(orRes.length, 2)
console.log('PASS: Shared filterEngine handles Number, String, Categorical, Boolean, Null, Suffixes ($120M), AND/OR, Filtered Stats')

// 2. End-to-End Business & AI HTTP Ingestion + Unified Explorer
const app = express()
app.use(express.json())
app.use('/', uploadRoutes)
app.use('/api/business', businessRoutes)
const srv = http.createServer(app)
await new Promise((r) => srv.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${srv.address().port}`
const wsHdr = { 'x-workspace-id': 'ws_explorer_e2e' }

// TSV ingest (Movie dataset)
const tsvContent =
  'Movie_Name\tGenre\tRelease_Year\tIMDb_Rating\tRevenue\tDirector\tRuntime\n' +
  'Night Shift\tHorror\t2019\t7.4\t120000000\tA. Aster\t118\n' +
  'Silent Vault\tHorror\t2014\t6.2\t45000000\tJ. Wan\t102\n' +
  'Skyward\tAction\t2021\t8.3\t350000000\tC. Nolan\t145\n'
const tsvForm = new FormData()
tsvForm.append('file', new Blob([tsvContent]), 'movies.tsv')
const tsvRes = await fetch(`${base}/api/business/ingest/tsv`, { method: 'POST', headers: wsHdr, body: tsvForm })
const tsvData = await tsvRes.json()
assert.equal(tsvRes.status, 200)
assert.equal(tsvData.source.sourceType, 'tsv')

// Explorer query with AND filters + metricSummary + groupBy
const qRes = await fetch(`${base}/api/business/explorer/query`, {
  method: 'POST',
  headers: { ...wsHdr, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sourceId: tsvData.source.sourceId,
    logic: 'AND',
    filters: [
      { enabled: true, column: 'Genre', operator: 'eq', value: 'Horror' },
      { enabled: true, column: 'IMDb_Rating', operator: 'gt', value: '7' }
    ],
    summaryMetricCol: 'Revenue',
    groupByCol: 'Genre'
  })
})
const qData = await qRes.json()
assert.equal(qRes.status, 200)
assert.equal(qData.filteredRecords, 1)
assert.equal(qData.metricSummary.numeric.avg, 120000000)

// JSONL ingest
const jsonlForm = new FormData()
jsonlForm.append('file', new Blob(['{"event":"signup","plan":"Pro","mrr":99}\n{"event":"upgrade","plan":"Team","mrr":299}\n']), 'events.jsonl')
jsonlForm.append('replaceExisting', 'false')
const jlRes = await fetch(`${base}/api/business/ingest/jsonl`, { method: 'POST', headers: wsHdr, body: jsonlForm })
const jlData = await jlRes.json()
assert.equal(jlRes.status, 200)
assert.equal(jlData.source.schema_metadata.formatCategory, 'structured')

// XML ingest
const xmlForm = new FormData()
xmlForm.append('file', new Blob(['<catalog><item><sku>A1</sku><price>49.5</price></item><item><sku>B2</sku><price>99</price></item></catalog>']), 'products.xml')
xmlForm.append('replaceExisting', 'false')
const xmlRes = await fetch(`${base}/api/business/ingest/xml`, { method: 'POST', headers: wsHdr, body: xmlForm })
const xmlData = await xmlRes.json()
assert.equal(xmlRes.status, 200)
assert.equal(xmlData.source.schema_metadata.formatCategory, 'structured')

// Markdown Document ingest
const mdForm = new FormData()
mdForm.append('file', new Blob(['# Q1 Executive Brief\nRevenue grew 22% QoQ.\n## Key Highlights\nElectronics led all regions.\n']), 'exec_brief.md')
mdForm.append('replaceExisting', 'false')
const mdRes = await fetch(`${base}/api/business/ingest/text`, { method: 'POST', headers: wsHdr, body: mdForm })
const mdData = await mdRes.json()
assert.equal(mdRes.status, 200)
assert.equal(mdData.source.schema_metadata.formatCategory, 'text')
assert.equal(mdData.source.schema_metadata.rawDocument.headings.length, 2)

// Multi-dataset list & filtered export
const dsRes = await fetch(`${base}/api/business/explorer/datasets`, { headers: wsHdr })
const dsData = await dsRes.json()
assert.ok(dsData.datasets.length >= 4)

const expRes = await fetch(`${base}/api/business/explorer/export`, {
  method: 'POST',
  headers: { ...wsHdr, 'Content-Type': 'application/json' },
  body: JSON.stringify({ sourceId: tsvData.source.sourceId, format: 'csv', filters: [{ enabled: true, column: 'Genre', operator: 'eq', value: 'Action' }] })
})
const csvOut = await expRes.text()
assert.ok(csvOut.includes('Skyward') && !csvOut.includes('Silent Vault'))

// AI Studio /api/upload-file test with TSV
const aiForm = new FormData()
aiForm.append('file', new Blob([tsvContent]), 'ai_movies.tsv')
const aiRes = await fetch(`${base}/api/upload-file`, { method: 'POST', headers: { 'x-workspace-id': 'ws_ai_multi_test' }, body: aiForm })
const aiData = await aiRes.json()
assert.equal(aiRes.status, 200)
assert.equal(aiData.customDetails.totalRecords, 3)

srv.close()
console.log('PASS: Multi-format ingestion (TSV, JSONL, XML, MD), Unified Explorer query, filtered metrics, CSV export & AI /api/upload-file verified!')
