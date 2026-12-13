import fs from 'fs'
import path from 'path'
import ExcelJS from 'exceljs'
import XLSXPkg from 'xlsx'
const XLSX = XLSXPkg?.default || XLSXPkg

const MAX_EXCEL_BYTES = 25 * 1024 * 1024 // 25 MB safety limit
const MAX_SHEETS = 30
// Deliberately allows header rows + 50,000+ row analytical sheets without clipping at row 49,999
const MAX_ROWS_PER_SHEET = 60000

/**
 * Validate Excel file extension, size, and magic header before parsing.
 */
export function validateExcelUpload(file) {
  if (!file) {
    throw new Error('No Excel workbook uploaded.')
  }
  const ext = path.extname(file.originalname || '').toLowerCase()
  if (ext !== '.xlsx' && ext !== '.xls') {
    throw new Error(`Unsupported file extension '${ext || 'unknown'}'. Please upload a valid .xlsx or .xls workbook.`)
  }
  if (file.size > MAX_EXCEL_BYTES) {
    throw new Error(`Workbook exceeds the 25 MB upload limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`)
  }
  if (file.size < 32) {
    throw new Error('Uploaded file is empty or too small to be a valid Excel workbook.')
  }

  const fd = fs.openSync(file.path, 'r')
  try {
    const header = Buffer.alloc(8)
    fs.readSync(fd, header, 0, 8, 0)
    const isZip = header[0] === 0x50 && header[1] === 0x4b // PK (xlsx)
    const isOle =
      header[0] === 0xd0 &&
      header[1] === 0xcf &&
      header[2] === 0x11 &&
      header[3] === 0xe0 // OLE2 Compound Binary (.xls)

    if (ext === '.xlsx' && !isZip) {
      throw new Error('Invalid .xlsx file signature. The file appears corrupted or is not a valid XLSX archive.')
    }
    if (ext === '.xls' && !isOle && !isZip) {
      throw new Error('Invalid .xls file signature. The file appears corrupted or is not a valid Excel workbook.')
    }
  } finally {
    fs.closeSync(fd)
  }
  return ext
}

function normalizeCellValue(val) {
  if (val === undefined || val === null) return null
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val.toISOString().split('T')[0]
  }
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) return normalizeCellValue(val.result)
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((t) => t.text || '').join('')
    }
    if ('text' in val && val.text !== undefined) return String(val.text)
    if ('hyperlink' in val && val.text !== undefined) return String(val.text)
    if ('error' in val) return null
    return JSON.stringify(val)
  }
  if (typeof val === 'string') {
    const trimmed = val.trim()
    return trimmed === '' ? null : trimmed
  }
  return val
}

function makeUniqueHeaders(rawHeaders) {
  const seen = new Map()
  return rawHeaders.map((raw, idx) => {
    let base = String(raw ?? '').trim().replace(/[\r\n]+/g, ' ')
    if (!base) base = `column_${idx + 1}`
    // Sanitize quotes/control characters while keeping readable names
    base = base.replace(/"/g, '').trim() || `column_${idx + 1}`
    const lower = base.toLowerCase()
    const count = seen.get(lower) || 0
    seen.set(lower, count + 1)
    return count === 0 ? base : `${base}_${count + 1}`
  })
}

function detectHeaderRowIndex(matrix, requestedHeaderRow = null) {
  if (requestedHeaderRow && Number.isInteger(Number(requestedHeaderRow)) && Number(requestedHeaderRow) >= 1) {
    return Math.min(matrix.length - 1, Math.max(0, Number(requestedHeaderRow) - 1))
  }
  const scanLimit = Math.min(matrix.length, 15)
  let bestIdx = 0
  let bestScore = -1
  for (let i = 0; i < scanLimit; i++) {
    const row = matrix[i] || []
    const nonEmpty = row.filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    if (nonEmpty.length === 0) continue
    // Prefer the earliest row with the highest number of string-like non-empty headers
    const strCount = nonEmpty.filter((v) => typeof v === 'string' && isNaN(Number(v))).length
    const score = nonEmpty.length * 2 + strCount - i * 0.1
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return bestIdx
}

function inferColumns(headers, dataRows) {
  const sampleSlice = dataRows.slice(0, 100)
  return headers.map((name, idx) => {
    const values = sampleSlice.map((r) => r[name]).filter((v) => v !== null && v !== undefined && v !== '')
    let type = 'VARCHAR'
    if (values.length > 0) {
      const allBool = values.every((v) => typeof v === 'boolean' || /^(true|false)$/i.test(String(v)))
      const allNum = values.every((v) => typeof v === 'number' || (/^-?\d+(\.\d+)?$/.test(String(v).replace(/[,$]/g, ''))))
      const allDate = values.every((v) => {
        if (typeof v === 'number') return false
        const s = String(v)
        return /^\d{4}-\d{2}-\d{2}/.test(s) || (!isNaN(Date.parse(s)) && /[\/-]/.test(s))
      })

      if (allBool) type = 'BOOLEAN'
      else if (allNum) {
        const hasDecimal = values.some((v) => String(v).includes('.'))
        type = hasDecimal ? 'DECIMAL' : 'INTEGER'
      } else if (allDate) {
        type = 'TIMESTAMP'
      }
    }

    const isId = /(^id$|_id$)/i.test(name)
    return {
      name,
      type,
      pk: isId && idx === 0,
      fk: isId && idx !== 0,
      nullable: sampleSlice.some((r) => r[name] === null || r[name] === undefined || r[name] === ''),
      desc: `Excel column '${name}' (${type})`
    }
  })
}

async function readWorkbookToMatrices(filePath, ext) {
  const matrices = []

  if (ext === '.xlsx') {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(filePath)
    for (const ws of workbook.worksheets.slice(0, MAX_SHEETS)) {
      const matrix = []
      const rowLimit = Math.min(ws.rowCount || 0, MAX_ROWS_PER_SHEET)
      for (let r = 1; r <= rowLimit; r++) {
        const row = ws.getRow(r)
        const vals = []
        const colMax = Math.min(row.cellCount || ws.columnCount || 0, 200)
        for (let c = 1; c <= colMax; c++) {
          vals.push(normalizeCellValue(row.getCell(c).value))
        }
        // Trim trailing nulls
        while (vals.length > 0 && vals[vals.length - 1] === null) vals.pop()
        matrix.push(vals)
      }
      matrices.push({ sheetName: ws.name, matrix })
    }
  } else {
    // Legacy .xls via SheetJS
    const wb = XLSX.read(fs.readFileSync(filePath), { type: 'buffer', cellDates: true })
    for (const sheetName of wb.SheetNames.slice(0, MAX_SHEETS)) {
      const ws = wb.Sheets[sheetName]
      const rawMatrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true })
      const matrix = rawMatrix.slice(0, MAX_ROWS_PER_SHEET).map((row) =>
        (Array.isArray(row) ? row : []).map((cell) => normalizeCellValue(cell))
      )
      matrices.push({ sheetName, matrix })
    }
  }

  return matrices
}

function buildSheetResult(sheetName, matrix, requestedHeaderRow = null) {
  const nonEmptyRows = matrix.filter((r) => Array.isArray(r) && r.some((v) => v !== null && v !== ''))
  if (nonEmptyRows.length === 0) {
    return {
      sheetName,
      tableName: sanitizeTableName(sheetName),
      isEmpty: true,
      headerRow: 1,
      rowCount: 0,
      columnCount: 0,
      columns: [],
      rows: [],
      previewRows: []
    }
  }

  const headerIdx = detectHeaderRowIndex(matrix, requestedHeaderRow)
  const rawHeaderRow = matrix[headerIdx] || []
  const maxWidth = Math.max(
    rawHeaderRow.length,
    ...matrix.slice(headerIdx + 1, headerIdx + 30).map((r) => (Array.isArray(r) ? r.length : 0))
  )
  const paddedHeaders = []
  for (let i = 0; i < maxWidth; i++) {
    paddedHeaders.push(rawHeaderRow[i] ?? null)
  }
  const headers = makeUniqueHeaders(paddedHeaders)

  const rows = []
  for (let r = headerIdx + 1; r < matrix.length; r++) {
    const rawRow = matrix[r]
    if (!Array.isArray(rawRow) || !rawRow.some((v) => v !== null && v !== '')) continue
    const obj = {}
    headers.forEach((h, cIdx) => {
      obj[h] = rawRow[cIdx] !== undefined ? rawRow[cIdx] : null
    })
    rows.push(obj)
  }

  const columns = inferColumns(headers, rows)
  return {
    sheetName,
    tableName: sanitizeTableName(sheetName),
    isEmpty: rows.length === 0 && columns.length === 0,
    headerRow: headerIdx + 1,
    rowCount: rows.length,
    columnCount: columns.length,
    columns,
    rows,
    previewRows: rows.slice(0, 10)
  }
}

export function sanitizeTableName(name) {
  const cleaned = String(name || 'sheet')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase()
  if (!cleaned) return 'sheet_table'
  return /^\d/.test(cleaned) ? `t_${cleaned}` : cleaned
}

/**
 * Inspect an Excel workbook without importing yet (returns sheet summaries + previews).
 */
export async function inspectExcelWorkbook(file) {
  const ext = validateExcelUpload(file)
  const matrices = await readWorkbookToMatrices(file.path, ext)
  if (!matrices || matrices.length === 0) {
    throw new Error('The uploaded Excel workbook contains no worksheets.')
  }

  const sheets = matrices.map(({ sheetName, matrix }) => {
    const parsed = buildSheetResult(sheetName, matrix)
    return {
      sheetName: parsed.sheetName,
      tableName: parsed.tableName,
      isEmpty: parsed.isEmpty,
      headerRow: parsed.headerRow,
      rowCount: parsed.rowCount,
      columnCount: parsed.columnCount,
      columns: parsed.columns,
      previewRows: parsed.previewRows
    }
  })

  return {
    filename: file.originalname,
    fileSize: file.size,
    ext,
    sheetCount: sheets.length,
    sheets
  }
}

/**
 * Parse selected sheets (with optional per-sheet headerRow overrides) for full DB ingestion.
 */
export async function parseExcelSelectedSheets(file, selectedSheetNames = [], headerRowOverrides = {}) {
  const ext = validateExcelUpload(file)
  const matrices = await readWorkbookToMatrices(file.path, ext)
  const targetSet = new Set(
    (Array.isArray(selectedSheetNames) ? selectedSheetNames : []).map((s) => String(s))
  )

  const parsedSheets = []
  const usedTableNames = new Set()

  for (const { sheetName, matrix } of matrices) {
    if (targetSet.size > 0 && !targetSet.has(sheetName)) continue
    const overrideRow = headerRowOverrides?.[sheetName] || null
    const sheet = buildSheetResult(sheetName, matrix, overrideRow)
    if (sheet.isEmpty || sheet.columns.length === 0) continue

    // Ensure unique SQLite table names if two sheets normalize identically
    let tName = sheet.tableName
    let suffix = 2
    while (usedTableNames.has(tName)) {
      tName = `${sheet.tableName}_${suffix++}`
    }
    usedTableNames.add(tName)
    sheet.tableName = tName
    parsedSheets.push(sheet)
  }

  if (parsedSheets.length === 0) {
    throw new Error('None of the selected sheets contain importable columns or data.')
  }

  const relationships = discoverCrossSheetRelationships(parsedSheets)
  return { sheets: parsedSheets, relationships }
}

/**
 * Discover likely FK/common-column relationships across imported workbook sheets.
 */
export function discoverCrossSheetRelationships(sheets) {
  const rels = []
  const seen = new Set()

  for (let i = 0; i < sheets.length; i++) {
    for (let j = 0; j < sheets.length; j++) {
      if (i === j) continue
      const src = sheets[i]
      const dst = sheets[j]
      const dstPk = dst.columns.find((c) => c.pk)?.name || dst.columns[0]?.name

      for (const col of src.columns) {
        const cl = col.name.toLowerCase()
        const dstSingular = dst.tableName.replace(/s$/, '')
        const matchesPkName = dstPk && cl === dstPk.toLowerCase() && (cl.includes('id') || cl.endsWith('_key') || cl.endsWith('_code'))
        const matchesTableFk = cl === `${dst.tableName}_id` || cl === `${dstSingular}_id`

        if ((matchesPkName || matchesTableFk) && dstPk) {
          const key = `${src.tableName}.${col.name}->${dst.tableName}.${dstPk}`
          if (!seen.has(key)) {
            seen.add(key)
            rels.push({
              from_table: src.tableName,
              from_column: col.name,
              to_table: dst.tableName,
              to_column: dstPk,
              cardinality: 'many-to-one',
              confidence: matchesTableFk ? 0.92 : 0.82
            })
          }
        }
      }
    }
  }
  return rels
}
