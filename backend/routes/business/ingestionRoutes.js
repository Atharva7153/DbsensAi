import express from 'express'
import multer from 'multer'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import Papa from 'papaparse'

import {
  getWorkspaceDbPath,
  dbRun,
  clearWorkspaceTables,
  closeWorkspaceDb
} from '../../config/database.js'
import { sanitizeWorkspaceId } from '../../lib/security.js'
import { parseSqlDump } from '../../lib/sqlParser.js'
import {
  parseDelimitedText,
  parseJsonOrJsonlText,
  parseXmlText,
  parseTextOrMarkdownContent
} from '../../lib/multiFormatParser.js'
import {
  getActorScope,
  saveBusinessConnection,
  getBusinessConnection,
  listBusinessConnections,
  deleteBusinessConnection,
  saveExcelWorkbookMetadata,
  listExcelWorkbooks,
  upsertBusinessSource,
  getBusinessSource,
  listBusinessSources,
  setBusinessSourceSelectedTables,
  deleteBusinessSource,
  markWorkspaceSqliteSourcesSuperseded
} from './businessDb.js'
import { inspectExcelWorkbook, parseExcelSelectedSheets } from './connectors/excelParser.js'
import {
  getBusinessConnector,
  normalizeSourceType,
  getSourceCategory,
  resolveExecutionTarget
} from './connectors/connectorRegistry.js'
import { runUnifiedSourceAnalysis, validateMultiSourceSelection } from './analysisEngine.js'

const router = express.Router()
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const MAX_DATA_UPLOAD_BYTES = 50 * 1024 * 1024

function getStagingDir(workspaceId) {
  const dir = path.resolve(path.dirname(getWorkspaceDbPath(workspaceId)), 'business_staging')
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return dir
}

const excelStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const ws = sanitizeWorkspaceId(req.headers['x-workspace-id'] || req.query.workspaceId || 'default')
    cb(null, getStagingDir(ws))
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase()
    cb(null, `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`)
  }
})

const excelUpload = multer({
  storage: excelStorage,
  limits: { fileSize: MAX_UPLOAD_BYTES }
})

const generalFileUpload = multer({
  storage: excelStorage,
  limits: { fileSize: MAX_DATA_UPLOAD_BYTES }
})

const duckdbUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const ws = sanitizeWorkspaceId(req.headers['x-workspace-id'] || req.query.workspaceId || 'default')
      const dir = path.resolve(path.dirname(getWorkspaceDbPath(ws)), 'duckdb_sources')
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      cb(null, dir)
    },
    filename: (_req, file, cb) => {
      const safeName = path.basename(file.originalname || 'data.duckdb').replace(/[^a-zA-Z0-9._-]/g, '_')
      cb(null, `${Date.now()}_${safeName}`)
    }
  }),
  limits: { fileSize: 100 * 1024 * 1024 }
})

function quoteIdent(name) {
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function sanitizeIdentifier(raw, fallback = 'dataset_table') {
  const s = String(raw || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase()
  if (!s) return fallback
  return /^\d/.test(s) ? `t_${s}` : s
}

function mapColumnSqlType(inferred) {
  const t = String(inferred || '').toUpperCase()
  if (t.includes('INT') || t === 'BOOLEAN') return 'INTEGER'
  if (t.includes('REAL') || t.includes('FLOAT') || t.includes('DOUBLE') || t.includes('NUM')) return 'REAL'
  return 'TEXT'
}

function inferColumnTypesFromObjects(colNames, rows) {
  const sample = rows.slice(0, 80)
  return colNames.map((name, idx) => {
    const vals = sample.map((r) => r?.[name]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    let inferred = 'TEXT'
    if (vals.length > 0) {
      const allInt = vals.every((v) => /^-?\d+$/.test(String(v).trim()))
      const allNum = vals.every((v) => typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v).trim()))
      const allDate = vals.every((v) => /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim()))
      if (allInt) inferred = 'INTEGER'
      else if (allNum) inferred = 'REAL'
      else if (allDate) inferred = 'DATE'
    }
    const pk = idx === 0 && /(^id$|_id$)/i.test(name) && inferred === 'INTEGER'
    return { name, type: inferred, pk }
  })
}

async function ingestTablesIntoWorkspaceSqlite(workspaceId, tablesList, replaceExisting = true) {
  if (replaceExisting) {
    await clearWorkspaceTables(workspaceId)
    await markWorkspaceSqliteSourcesSuperseded(workspaceId)
  }

  for (const tbl of tablesList) {
    const colDefs = tbl.columns
      .map((col, idx) => {
        const sqlType = mapColumnSqlType(col.type)
        const pkClause = col.pk && idx === 0 && sqlType === 'INTEGER' ? ' PRIMARY KEY' : ''
        return `${quoteIdent(col.name)} ${sqlType}${pkClause}`
      })
      .join(', ')

    await dbRun(`DROP TABLE IF EXISTS ${quoteIdent(tbl.tableName)}`, [], workspaceId)
    await dbRun(`CREATE TABLE ${quoteIdent(tbl.tableName)} (${colDefs})`, [], workspaceId)

    if (tbl.rows.length > 0) {
      const colList = tbl.columns.map((c) => quoteIdent(c.name)).join(', ')
      const rowPlaceholders = `(${tbl.columns.map(() => '?').join(', ')})`
      const batchSize = Math.max(1, Math.min(200, Math.floor(800 / Math.max(1, tbl.columns.length))))

      await dbRun('BEGIN TRANSACTION', [], workspaceId)
      try {
        for (let i = 0; i < tbl.rows.length; i += batchSize) {
          const chunk = tbl.rows.slice(i, i + batchSize)
          const placeholders = chunk.map(() => rowPlaceholders).join(', ')
          const values = []
          for (const row of chunk) {
            for (let c = 0; c < tbl.columns.length; c++) {
              const colName = tbl.columns[c].name
              let v = Array.isArray(row) ? row[c] : row?.[colName]
              if (typeof v === 'boolean') v = v ? 1 : 0
              else if (typeof v === 'object' && v !== null) v = JSON.stringify(v)
              values.push(v === undefined ? null : v)
            }
          }
          await dbRun(
            `INSERT INTO ${quoteIdent(tbl.tableName)} (${colList}) VALUES ${placeholders}`,
            values,
            workspaceId
          )
        }
        await dbRun('COMMIT', [], workspaceId)
      } catch (err) {
        await dbRun('ROLLBACK', [], workspaceId).catch(() => {})
        throw err
      }
    }
  }
}

function makeUniqueColNames(rawCols) {
  const seen = new Map()
  return rawCols.map((c, idx) => {
    const base = String(c ?? '').replace(/"/g, '').trim() || `column_${idx + 1}`
    const k = base.toLowerCase()
    const count = seen.get(k) || 0
    seen.set(k, count + 1)
    return count === 0 ? base : `${base}_${count + 1}`
  })
}

// ─── Excel Workbook Inspection & Multi-Sheet Ingestion ────────────────────────

router.post('/excel/inspect', (req, res) => {
  excelUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) {
      const msg = multerErr.code === 'LIMIT_FILE_SIZE'
        ? 'Excel workbook exceeds the 25 MB upload limit.'
        : multerErr.message
      return res.status(400).json({ error: msg })
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Please upload a valid .xlsx or .xls file.' })
    }

    const { workspaceId } = getActorScope(req)
    try {
      const inspected = await inspectExcelWorkbook(req.file)
      const stagingId = path.basename(req.file.path)
      const manifestPath = path.join(getStagingDir(workspaceId), `${stagingId}.json`)
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          stagingId,
          workspaceId,
          filePath: req.file.path,
          originalname: req.file.originalname,
          size: req.file.size,
          createdAt: new Date().toISOString()
        })
      )

      return res.json({ success: true, stagingId, ...inspected })
    } catch (err) {
      try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
      return res.status(400).json({ error: err.message || 'Failed to inspect Excel workbook.' })
    }
  })
})

router.post('/excel/import', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const { stagingId, selectedSheets = [], headerRowOverrides = {}, replaceExisting = true } = req.body || {}

  if (!stagingId || typeof stagingId !== 'string' || stagingId.includes('..') || stagingId.includes('/') || stagingId.includes('\\')) {
    return res.status(400).json({ error: 'Valid stagingId from /excel/inspect is required.' })
  }

  const manifestPath = path.join(getStagingDir(workspaceId), `${path.basename(stagingId)}.json`)
  if (!fs.existsSync(manifestPath)) {
    return res.status(404).json({ error: 'Staged Excel workbook not found or expired. Please inspect the file again.' })
  }

  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
  } catch {
    return res.status(400).json({ error: 'Corrupted workbook staging manifest.' })
  }

  if (!fs.existsSync(manifest.filePath)) {
    return res.status(404).json({ error: 'Uploaded workbook file is no longer available. Please re-upload.' })
  }

  try {
    const fileObj = {
      path: manifest.filePath,
      originalname: manifest.originalname,
      size: manifest.size
    }

    const { sheets, relationships } = await parseExcelSelectedSheets(fileObj, selectedSheets, headerRowOverrides)

    await ingestTablesIntoWorkspaceSqlite(workspaceId, sheets, replaceExisting)

    const workbookId = await saveExcelWorkbookMetadata({
      workspaceId,
      userId,
      filename: manifest.originalname,
      fileSize: manifest.size,
      sheetCount: sheets.length,
      selectedSheets: sheets.map((s) => s.sheetName),
      metadata: { crossSheetRelationships: relationships },
      sheets
    })

    // Register in unified central Business source catalog & run common analysis engine
    const registeredSource = await upsertBusinessSource({
      workspaceId,
      userId,
      sourceName: manifest.originalname,
      sourceType: 'excel',
      sourceCategory: 'file',
      availableTables: sheets.map((s) => s.tableName),
      selectedTables: sheets.map((s) => s.tableName),
      relationships,
      analysisStatus: 'pending'
    })

    const analysisOutcome = await runUnifiedSourceAnalysis({
      req,
      workspaceId,
      userId,
      sourceId: registeredSource.sourceId,
      precomputedRelationships: relationships
    })

    try { fs.unlinkSync(manifest.filePath) } catch {}
    try { fs.unlinkSync(manifestPath) } catch {}

    return res.json({
      success: true,
      workbookId,
      source: analysisOutcome.source,
      filename: manifest.originalname,
      importedSheets: sheets.map((s) => ({
        sheetName: s.sheetName,
        tableName: s.tableName,
        rowCount: s.rowCount,
        columnCount: s.columnCount
      })),
      relationships: analysisOutcome.source.relationships,
      customDetails: analysisOutcome.customDetails,
      tableCount: sheets.length
    })
  } catch (err) {
    console.error('Excel import error:', err)
    return res.status(500).json({ error: err.message || 'Failed to import selected Excel sheets.' })
  }
})

router.get('/excel/workbooks', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const workbooks = await listExcelWorkbooks(workspaceId)
    return res.json({ success: true, workbooks })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

// ─── Unified File Ingestion (CSV, JSON, SQL Dump, SQLite, Parquet) ────────────

router.post('/ingest/csv', (req, res) => {
  generalFileUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .csv file.' })

    const { workspaceId, userId } = getActorScope(req)
    const replaceExisting = String(req.body?.replaceExisting ?? 'true') !== 'false'

    try {
      const text = fs.readFileSync(req.file.path, 'utf-8')
      const parsed = Papa.parse(text, { header: true, skipEmptyLines: true, dynamicTyping: true })
      const rows = parsed.data || []
      if (rows.length === 0) {
        return res.status(400).json({ error: 'CSV file contains no data rows.' })
      }

      const rawCols = parsed.meta?.fields?.length ? parsed.meta.fields : Object.keys(rows[0] || {})
      const colNames = makeUniqueColNames(rawCols)
      const normalizedRows = rows.slice(0, 60000).map((r) => {
        const obj = {}
        rawCols.forEach((rawC, idx) => {
          obj[colNames[idx]] = r?.[rawC] ?? null
        })
        return obj
      })

      const tableName = sanitizeIdentifier(path.basename(req.file.originalname, path.extname(req.file.originalname)), 'csv_data')
      const columns = inferColumnTypesFromObjects(colNames, normalizedRows)

      await ingestTablesIntoWorkspaceSqlite(workspaceId, [{ tableName, columns, rows: normalizedRows }], replaceExisting)

      const src = await upsertBusinessSource({
        workspaceId,
        userId,
        sourceName: req.file.originalname,
        sourceType: 'csv',
        sourceCategory: 'file',
        availableTables: [tableName],
        selectedTables: [tableName]
      })

      const analysisOutcome = await runUnifiedSourceAnalysis({ req, workspaceId, userId, sourceId: src.sourceId })
      return res.json({ success: true, source: analysisOutcome.source, customDetails: analysisOutcome.customDetails })
    } catch (err) {
      return res.status(500).json({ error: err.message || 'CSV ingestion failed.' })
    } finally {
      try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
    }
  })
})

router.post('/ingest/json', (req, res) => {
  generalFileUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .json file.' })

    const { workspaceId, userId } = getActorScope(req)
    const replaceExisting = String(req.body?.replaceExisting ?? 'true') !== 'false'

    try {
      const raw = JSON.parse(fs.readFileSync(req.file.path, 'utf-8'))
      const tablesToIngest = []

      if (Array.isArray(raw)) {
        if (raw.length === 0) throw new Error('JSON array is empty.')
        const tName = sanitizeIdentifier(path.basename(req.file.originalname, '.json'), 'json_records')
        const rawCols = Object.keys(raw[0] || {})
        const colNames = makeUniqueColNames(rawCols)
        const normRows = raw.slice(0, 60000).map((r) => {
          const o = {}
          rawCols.forEach((rc, i) => { o[colNames[i]] = r?.[rc] ?? null })
          return o
        })
        tablesToIngest.push({ tableName: tName, columns: inferColumnTypesFromObjects(colNames, normRows), rows: normRows })
      } else if (raw && typeof raw === 'object') {
        for (const [k, val] of Object.entries(raw)) {
          if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'object') {
            const tName = sanitizeIdentifier(k, 'json_table')
            const rawCols = Object.keys(val[0] || {})
            const colNames = makeUniqueColNames(rawCols)
            const normRows = val.slice(0, 60000).map((r) => {
              const o = {}
              rawCols.forEach((rc, i) => { o[colNames[i]] = r?.[rc] ?? null })
              return o
            })
            tablesToIngest.push({ tableName: tName, columns: inferColumnTypesFromObjects(colNames, normRows), rows: normRows })
          }
        }
        if (tablesToIngest.length === 0) {
          const tName = sanitizeIdentifier(path.basename(req.file.originalname, '.json'), 'json_item')
          const rawCols = Object.keys(raw)
          const colNames = makeUniqueColNames(rawCols)
          tablesToIngest.push({ tableName: tName, columns: inferColumnTypesFromObjects(colNames, [raw]), rows: [raw] })
        }
      } else {
        throw new Error('JSON file must contain an object or an array of records.')
      }

      await ingestTablesIntoWorkspaceSqlite(workspaceId, tablesToIngest, replaceExisting)

      const src = await upsertBusinessSource({
        workspaceId,
        userId,
        sourceName: req.file.originalname,
        sourceType: 'json',
        sourceCategory: 'file',
        availableTables: tablesToIngest.map((t) => t.tableName),
        selectedTables: tablesToIngest.map((t) => t.tableName),
        schemaMetadata: {
          formatCategory: 'structured',
          rawStructured: Array.isArray(raw) ? raw.slice(0, 250) : raw
        }
      })

      const analysisOutcome = await runUnifiedSourceAnalysis({ req, workspaceId, userId, sourceId: src.sourceId })
      return res.json({ success: true, source: analysisOutcome.source, customDetails: analysisOutcome.customDetails })
    } catch (err) {
      return res.status(400).json({ error: err.message || 'JSON ingestion failed.' })
    } finally {
      try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
    }
  })
})

async function handleStructuredOrDocIngestion({ req, res, expectedFormat }) {
  const { workspaceId, userId } = getActorScope(req)
  const replaceExisting = String(req.body?.replaceExisting ?? 'true') !== 'false'
  const origName = req.file.originalname || 'dataset'
  const ext = path.extname(origName).toLowerCase()

  try {
    const text = fs.readFileSync(req.file.path, 'utf-8')
    let parsed
    if (expectedFormat === 'tsv' || ext === '.tsv') {
      parsed = parseDelimitedText(text, origName, '\t')
    } else if (expectedFormat === 'jsonl' || ext === '.jsonl' || ext === '.ndjson') {
      parsed = parseJsonOrJsonlText(text, origName)
    } else if (expectedFormat === 'xml' || ext === '.xml') {
      parsed = parseXmlText(text, origName)
    } else {
      parsed = parseTextOrMarkdownContent(text, origName)
    }

    await ingestTablesIntoWorkspaceSqlite(workspaceId, parsed.tables, replaceExisting)

    const src = await upsertBusinessSource({
      workspaceId,
      userId,
      sourceName: origName,
      sourceType: parsed.sourceFormat,
      sourceCategory: 'file',
      availableTables: parsed.tables.map((t) => t.tableName),
      selectedTables: parsed.tables.map((t) => t.tableName),
      schemaMetadata: {
        formatCategory: parsed.formatCategory,
        rawStructured: parsed.rawStructured || null,
        rawDocument: parsed.rawDocument || null
      }
    })

    const analysisOutcome = await runUnifiedSourceAnalysis({ req, workspaceId, userId, sourceId: src.sourceId })
    return res.json({ success: true, source: analysisOutcome.source, customDetails: analysisOutcome.customDetails })
  } catch (err) {
    return res.status(400).json({ error: err.message || `${expectedFormat.toUpperCase()} ingestion failed.` })
  } finally {
    try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
  }
}

router.post('/ingest/tsv', (req, res) => {
  generalFileUpload.single('file')(req, res, (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .tsv file.' })
    return handleStructuredOrDocIngestion({ req, res, expectedFormat: 'tsv' })
  })
})

router.post('/ingest/jsonl', (req, res) => {
  generalFileUpload.single('file')(req, res, (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .jsonl or .ndjson file.' })
    return handleStructuredOrDocIngestion({ req, res, expectedFormat: 'jsonl' })
  })
})

router.post('/ingest/xml', (req, res) => {
  generalFileUpload.single('file')(req, res, (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .xml file.' })
    return handleStructuredOrDocIngestion({ req, res, expectedFormat: 'xml' })
  })
})

router.post('/ingest/text', (req, res) => {
  generalFileUpload.single('file')(req, res, (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .txt or .md file.' })
    return handleStructuredOrDocIngestion({ req, res, expectedFormat: 'text' })
  })
})

router.post('/ingest/sql', (req, res) => {
  generalFileUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .sql file.' })

    const { workspaceId, userId } = getActorScope(req)
    const replaceExisting = String(req.body?.replaceExisting ?? 'true') !== 'false'

    try {
      const sqlText = fs.readFileSync(req.file.path, 'utf-8')
      const parsed = parseSqlDump(sqlText, req.file.originalname)
      if (!parsed?.tables?.length) {
        return res.status(400).json({ error: 'No CREATE TABLE statements found in SQL dump.' })
      }

      const tablesToIngest = parsed.tables.map((t) => {
        const tName = sanitizeIdentifier(t.name, 'sql_table')
        const rows = Array.isArray(t.rows) && t.rows.length > 0 ? t.rows : (t.sampleRows || [])
        const colNames = (t.columns || []).map((c) => c.name)
        const inferredCols = (t.columns || []).map((c, idx) => {
          const rawUpper = String(c.type || '').toUpperCase()
          let mappedType = 'TEXT'
          if (rawUpper.includes('INT')) mappedType = 'INTEGER'
          else if (rawUpper.includes('DEC') || rawUpper.includes('NUM') || rawUpper.includes('REAL') || rawUpper.includes('FLOAT')) mappedType = 'REAL'
          return { name: c.name, type: mappedType, pk: Boolean(c.pk) || (idx === 0 && /(^id$|_id$)/i.test(c.name) && mappedType === 'INTEGER') }
        })
        return {
          tableName: tName,
          columns: inferredCols.length > 0 ? inferredCols : inferColumnTypesFromObjects(colNames, rows),
          rows: rows.slice(0, 60000)
        }
      })

      await ingestTablesIntoWorkspaceSqlite(workspaceId, tablesToIngest, replaceExisting)

      const src = await upsertBusinessSource({
        workspaceId,
        userId,
        sourceName: req.file.originalname,
        sourceType: 'sql',
        sourceCategory: 'file',
        availableTables: tablesToIngest.map((t) => t.tableName),
        selectedTables: tablesToIngest.map((t) => t.tableName),
        relationships: parsed.relationships || []
      })

      const analysisOutcome = await runUnifiedSourceAnalysis({
        req,
        workspaceId,
        userId,
        sourceId: src.sourceId,
        precomputedRelationships: parsed.relationships || []
      })
      return res.json({ success: true, source: analysisOutcome.source, customDetails: analysisOutcome.customDetails })
    } catch (err) {
      return res.status(500).json({ error: err.message || 'SQL dump ingestion failed.' })
    } finally {
      try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
    }
  })
})

router.post('/ingest/sqlite', (req, res) => {
  generalFileUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .db or .sqlite file.' })

    const { workspaceId, userId } = getActorScope(req)
    try {
      const fd = fs.openSync(req.file.path, 'r')
      const header = Buffer.alloc(16)
      fs.readSync(fd, header, 0, 16, 0)
      fs.closeSync(fd)
      if (!header.toString('utf-8', 0, 15).startsWith('SQLite format 3')) {
        return res.status(400).json({ error: 'Invalid SQLite database header.' })
      }

      await closeWorkspaceDb(workspaceId)
      const destPath = getWorkspaceDbPath(workspaceId)
      fs.mkdirSync(path.dirname(destPath), { recursive: true })
      fs.copyFileSync(req.file.path, destPath)

      const target = await resolveExecutionTarget({ workspaceId, userId })
      const tableNames = await target.adapter.discoverTables(target.config)

      const src = await upsertBusinessSource({
        workspaceId,
        userId,
        sourceName: req.file.originalname,
        sourceType: 'sqlite',
        sourceCategory: 'file',
        availableTables: tableNames,
        selectedTables: tableNames
      })

      const analysisOutcome = await runUnifiedSourceAnalysis({ req, workspaceId, userId, sourceId: src.sourceId })
      return res.json({ success: true, source: analysisOutcome.source, customDetails: analysisOutcome.customDetails })
    } catch (err) {
      return res.status(500).json({ error: err.message || 'SQLite ingestion failed.' })
    } finally {
      try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
    }
  })
})

router.post('/ingest/parquet', (req, res) => {
  duckdbUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please upload a .parquet file.' })

    const { workspaceId, userId } = getActorScope(req)
    try {
      if (path.extname(req.file.originalname || '').toLowerCase() !== '.parquet') {
        throw new Error('Uploaded file must have a .parquet extension.')
      }

      const fd = fs.openSync(req.file.path, 'r')
      const magic = Buffer.alloc(4)
      fs.readSync(fd, magic, 0, 4, 0)
      fs.closeSync(fd)
      if (magic.toString('ascii') !== 'PAR1') {
        throw new Error('Invalid Parquet file signature (missing PAR1 header).')
      }

      const duckConn = getBusinessConnector('parquet')
      const config = { filePath: req.file.path }
      const schema = await duckConn.discoverSchema(config)
      const connId = await saveBusinessConnection({
        workspaceId,
        userId,
        name: req.file.originalname,
        sourceType: 'parquet',
        config,
        metadata: { sourceLabel: schema.sourceLabel, tableCount: schema.tables?.length || 0 }
      })

      const tableNames = (schema.tables || []).map((t) => t.name)
      const src = await upsertBusinessSource({
        workspaceId,
        userId,
        sourceName: req.file.originalname,
        sourceType: 'parquet',
        sourceCategory: 'file',
        connectionId: connId,
        config,
        availableTables: tableNames,
        selectedTables: tableNames
      })

      const analysisOutcome = await runUnifiedSourceAnalysis({ req, workspaceId, userId, sourceId: src.sourceId })
      return res.json({ success: true, source: analysisOutcome.source, customDetails: analysisOutcome.customDetails })
    } catch (err) {
      try { if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path) } catch {}
      return res.status(400).json({ error: err.message || 'Parquet ingestion failed.' })
    }
  })
})

// ─── DuckDB File Upload Helper ────────────────────────────────────────────────

router.post('/duckdb/upload', (req, res) => {
  duckdbUpload.single('file')(req, res, async (multerErr) => {
    if (multerErr) return res.status(400).json({ error: multerErr.message })
    if (!req.file) return res.status(400).json({ error: 'Please select a .duckdb, .ddb, .parquet, or .csv file.' })

    const ext = path.extname(req.file.originalname || '').toLowerCase()
    if (!['.duckdb', '.ddb', '.parquet', '.csv'].includes(ext)) {
      try { fs.unlinkSync(req.file.path) } catch {}
      return res.status(400).json({ error: `Unsupported DuckDB source extension '${ext}'.` })
    }
    return res.json({
      success: true,
      filePath: req.file.path,
      filename: req.file.originalname,
      size: req.file.size
    })
  })
})

// ─── Unified External Sources (PostgreSQL, MySQL, External SQLite, Snowflake, BigQuery, DuckDB) ─

router.post('/sources/test', async (req, res) => {
  const { sourceType, config } = req.body || {}
  const norm = normalizeSourceType(sourceType)
  const connector = getBusinessConnector(norm)

  if (!connector) {
    return res.status(400).json({ error: `Unsupported Business connector type '${sourceType}'.` })
  }

  try {
    const result = await connector.testConnection({ ...(config || {}), dbType: norm })
    return res.json(result)
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message || `Failed to connect to ${norm}.`
    })
  }
})

router.post('/sources/connect', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const { name, sourceType, config = {}, selectedTables = null } = req.body || {}
  const norm = normalizeSourceType(sourceType)
  const connector = getBusinessConnector(norm)

  if (!connector) {
    return res.status(400).json({ error: `Unsupported Business connector type '${sourceType}'.` })
  }

  try {
    const fullCfg = { ...config, dbType: norm }
    const testResult = await connector.testConnection(fullCfg)
    const discovered = await (connector.getSchema ? connector.getSchema(fullCfg) : connector.discoverSchema(fullCfg))
    const tables = discovered.tables || []

    const connectionName = String(name || discovered.sourceLabel || `${norm.toUpperCase()} Source`).trim()
    const connectionId = await saveBusinessConnection({
      workspaceId,
      userId,
      name: connectionName,
      sourceType: norm,
      config: fullCfg,
      metadata: {
        sourceLabel: discovered.sourceLabel,
        tableCount: tables.length,
        tableNames: tables.map((t) => t.name),
        latencyMs: testResult.latencyMs
      }
    })

    const availableTableNames = tables.map((t) => t.name)
    const activeTables = Array.isArray(selectedTables) && selectedTables.length > 0
      ? availableTableNames.filter((t) => selectedTables.includes(t))
      : availableTableNames

    const registeredSource = await upsertBusinessSource({
      workspaceId,
      userId,
      sourceName: connectionName,
      sourceType: norm,
      sourceCategory: getSourceCategory(norm),
      connectionId,
      config: fullCfg,
      availableTables: availableTableNames,
      selectedTables: activeTables
    })

    const analysisOutcome = await runUnifiedSourceAnalysis({
      req,
      workspaceId,
      userId,
      sourceId: registeredSource.sourceId,
      selectedTables: activeTables
    })

    return res.json({
      success: true,
      source: analysisOutcome.source,
      connection: {
        id: connectionId,
        sourceId: analysisOutcome.source.sourceId,
        workspaceId,
        name: connectionName,
        sourceType: norm,
        metadata: {
          sourceLabel: discovered.sourceLabel,
          tableCount: tables.length,
          tableNames: availableTableNames
        },
        hasCredentials: true
      },
      customDetails: analysisOutcome.customDetails
    })
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message || `Failed to connect and discover schema from ${norm}.`
    })
  }
})

router.get('/sources', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const sources = await listBusinessConnections(workspaceId, userId)
    return res.json({ success: true, sources })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.get('/sources/:id/schema', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const conn = await getBusinessConnection(workspaceId, req.params.id, userId)
    if (!conn) {
      return res.status(404).json({ error: 'Business data source connection not found.' })
    }
    const connector = getBusinessConnector(conn.sourceType)
    if (!connector) {
      return res.status(400).json({ error: `Unsupported sourceType '${conn.sourceType}'.` })
    }
    const schema = await (connector.getSchema ? connector.getSchema(conn.config) : connector.discoverSchema(conn.config))
    return res.json({ success: true, ...schema })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.delete('/sources/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const deleted = await deleteBusinessConnection(workspaceId, req.params.id)
    if (!deleted) {
      return res.status(404).json({ error: 'Connection not found.' })
    }
    return res.json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

// ─── Central Business Source Catalog & Management Endpoints ───────────────────

router.get('/catalog', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const sources = await listBusinessSources(workspaceId, userId)
    return res.json({ success: true, sources })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.get('/catalog/:sourceId', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const src = await getBusinessSource(workspaceId, req.params.sourceId, userId, false)
    if (!src) return res.status(404).json({ error: 'Source not found in workspace catalog.' })
    return res.json({ success: true, source: src })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.post('/catalog/:sourceId/tables', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { selectedTables = [] } = req.body || {}
    await setBusinessSourceSelectedTables(workspaceId, req.params.sourceId, selectedTables)
    const outcome = await runUnifiedSourceAnalysis({
      req,
      workspaceId,
      userId,
      sourceId: req.params.sourceId,
      selectedTables
    })
    return res.json({ success: true, source: outcome.source, customDetails: outcome.customDetails })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.post('/catalog/:sourceId/analyze', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const outcome = await runUnifiedSourceAnalysis({
      req,
      workspaceId,
      userId,
      sourceId: req.params.sourceId
    })
    return res.json({ success: true, source: outcome.source, customDetails: outcome.customDetails })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.get('/catalog/:sourceId/preview', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { table, limit = 30 } = req.query
    const target = await resolveExecutionTarget({ workspaceId, userId, sourceId: req.params.sourceId })
    const targetTable = table || target.source?.selected_tables?.[0] || target.source?.available_tables?.[0]
    if (!targetTable) return res.status(400).json({ error: 'No table specified or available to preview.' })
    const rows = await target.adapter.previewData(target.config, String(targetTable), Number(limit) || 30)
    return res.json({ success: true, table: targetTable, rows })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.post('/catalog/compatibility', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { sourceIds = [] } = req.body || {}
    const selected = []
    for (const sid of sourceIds) {
      const s = await getBusinessSource(workspaceId, sid, userId, false)
      if (s) selected.push(s)
    }
    return res.json({ success: true, ...validateMultiSourceSelection(selected) })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.delete('/catalog/:sourceId', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const src = await getBusinessSource(workspaceId, req.params.sourceId, userId, false)
    if (!src) return res.status(404).json({ error: 'Source not found.' })
    if (src.connectionId) {
      await deleteBusinessConnection(workspaceId, src.connectionId).catch(() => {})
    }
    await deleteBusinessSource(workspaceId, req.params.sourceId)
    return res.json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

export default router
