import Papa from 'papaparse'
import path from 'path'

export function sanitizeTableIdent(name, fallback = 'dataset') {
  const s = String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase()
  if (!s) return fallback
  return /^\d/.test(s) ? `t_${s}` : s
}

export function makeUniqueColumnNames(rawCols = []) {
  const seen = new Map()
  return rawCols.map((c, idx) => {
    const base = String(c ?? '').replace(/"/g, '').trim() || `column_${idx + 1}`
    const k = base.toLowerCase()
    const count = seen.get(k) || 0
    seen.set(k, count + 1)
    return count === 0 ? base : `${base}_${count + 1}`
  })
}

export function inferColumnSchemasFromRows(colNames = [], rows = []) {
  const sample = rows.slice(0, 100)
  return colNames.map((name, idx) => {
    const vals = sample
      .map((r) => r?.[name])
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')

    let inferred = 'TEXT'
    if (vals.length > 0) {
      const allBool = vals.every((v) => typeof v === 'boolean' || /^(true|false)$/i.test(String(v).trim()))
      const allInt = vals.every((v) => /^-?\d+$/.test(String(v).trim()))
      const allNum = vals.every((v) => typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v).trim()))
      const allDate = vals.every(
        (v) =>
          /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim()) ||
          /^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(String(v).trim())
      )
      if (allBool) inferred = 'BOOLEAN'
      else if (allInt) inferred = 'INTEGER'
      else if (allNum) inferred = 'REAL'
      else if (allDate) inferred = 'DATE'
    }
    const pk = idx === 0 && /(^id$|_id$)/i.test(name) && (inferred === 'INTEGER' || inferred === 'TEXT')
    return { name, type: inferred, pk, fk: idx > 0 && /(^id$|_id$)/i.test(name), nullable: true }
  })
}

function normalizeRowsObjects(rawRows = [], colNames = [], rawCols = []) {
  return rawRows.slice(0, 60000).map((r) => {
    const obj = {}
    rawCols.forEach((rc, i) => {
      const val = r?.[rc]
      if (val === undefined) obj[colNames[i]] = null
      else if (typeof val === 'object' && val !== null) obj[colNames[i]] = JSON.stringify(val)
      else obj[colNames[i]] = val
    })
    return obj
  })
}

/** Parse CSV or TSV using PapaParse. */
export function parseDelimitedText(text, filename, delimiter = undefined) {
  const ext = path.extname(filename || '').toLowerCase()
  const chosenDelimiter = delimiter || (ext === '.tsv' ? '\t' : undefined)
  const parsed = Papa.parse(text, {
    header: true,
    delimiter: chosenDelimiter,
    skipEmptyLines: true,
    dynamicTyping: true
  })
  const rows = parsed.data || []
  if (rows.length === 0) {
    throw new Error(`${ext === '.tsv' ? 'TSV' : 'CSV'} file contains no data rows.`)
  }
  const rawCols = parsed.meta?.fields?.length ? parsed.meta.fields : Object.keys(rows[0] || {})
  const colNames = makeUniqueColumnNames(rawCols)
  const normRows = normalizeRowsObjects(rows, colNames, rawCols)
  const tableName = sanitizeTableIdent(path.basename(filename, path.extname(filename)), 'table_data')

  return {
    formatCategory: 'tabular',
    sourceFormat: ext === '.tsv' ? 'tsv' : 'csv',
    tables: [
      {
        tableName,
        columns: inferColumnSchemasFromRows(colNames, normRows),
        rows: normRows
      }
    ]
  }
}

/** Parse JSON or JSONL/NDJSON into structured preview + normalized tables. */
export function parseJsonOrJsonlText(text, filename) {
  const ext = path.extname(filename || '').toLowerCase()
  const isJsonl = ext === '.jsonl' || ext === '.ndjson'
  const baseTable = sanitizeTableIdent(path.basename(filename, ext), 'json_records')

  let rawParsed = null
  const tables = []

  if (isJsonl) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length === 0) throw new Error('JSONL file contains no lines.')

    const items = []
    for (let i = 0; i < lines.length && items.length < 60000; i++) {
      try {
        const obj = JSON.parse(lines[i])
        items.push(typeof obj === 'object' && obj !== null && !Array.isArray(obj) ? obj : { line: i + 1, value: obj })
      } catch (err) {
        throw new Error(`Invalid JSON on line ${i + 1}: ${err.message}`)
      }
    }
    rawParsed = items.slice(0, 300)
    const rawCols = Array.from(new Set(items.slice(0, 100).flatMap((r) => Object.keys(r || {}))))
    const colNames = makeUniqueColumnNames(rawCols)
    const normRows = normalizeRowsObjects(items, colNames, rawCols)
    tables.push({ tableName: baseTable, columns: inferColumnSchemasFromRows(colNames, normRows), rows: normRows })
  } else {
    rawParsed = JSON.parse(text)
    if (Array.isArray(rawParsed)) {
      if (rawParsed.length === 0) throw new Error('JSON array is empty.')
      const objects = rawParsed.map((item, i) =>
        typeof item === 'object' && item !== null && !Array.isArray(item) ? item : { index: i + 1, value: item }
      )
      const rawCols = Array.from(new Set(objects.slice(0, 100).flatMap((r) => Object.keys(r || {}))))
      const colNames = makeUniqueColumnNames(rawCols)
      const normRows = normalizeRowsObjects(objects, colNames, rawCols)
      tables.push({ tableName: baseTable, columns: inferColumnSchemasFromRows(colNames, normRows), rows: normRows })
    } else if (rawParsed && typeof rawParsed === 'object') {
      for (const [k, val] of Object.entries(rawParsed)) {
        if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'object') {
          const tName = sanitizeTableIdent(k, 'json_table')
          const rawCols = Array.from(new Set(val.slice(0, 100).flatMap((r) => Object.keys(r || {}))))
          const colNames = makeUniqueColumnNames(rawCols)
          const normRows = normalizeRowsObjects(val, colNames, rawCols)
          tables.push({ tableName: tName, columns: inferColumnSchemasFromRows(colNames, normRows), rows: normRows })
        }
      }
      if (tables.length === 0) {
        const rawCols = Object.keys(rawParsed)
        const colNames = makeUniqueColumnNames(rawCols)
        const normRows = normalizeRowsObjects([rawParsed], colNames, rawCols)
        tables.push({ tableName: baseTable, columns: inferColumnSchemasFromRows(colNames, normRows), rows: normRows })
      }
    } else {
      throw new Error('JSON file must contain an array or object.')
    }
  }

  return {
    formatCategory: 'structured',
    sourceFormat: isJsonl ? 'jsonl' : 'json',
    rawStructured: Array.isArray(rawParsed) ? rawParsed.slice(0, 250) : rawParsed,
    tables
  }
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function parseXmlNodeTree(xmlText) {
  const cleaned = String(xmlText || '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()

  const stack = [{ tag: '__root__', children: [], attrs: {}, text: '' }]
  const tokenRe = /<(\/?)([a-zA-Z0-9_:-]+)([^>]*?)(\/?)>/g
  let lastIdx = 0
  let match

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const between = cleaned.slice(lastIdx, match.index).trim()
    if (between && stack.length > 0) {
      stack[stack.length - 1].text += (stack[stack.length - 1].text ? ' ' : '') + decodeXmlEntities(between)
    }
    lastIdx = tokenRe.lastIndex

    const isClose = match[1] === '/'
    const tagName = match[2]
    const attrStr = match[3] || ''
    const isSelfClose = match[4] === '/'

    if (!isClose) {
      const attrs = {}
      const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*["']([^"']*)["']/g
      let am
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[`@${am[1]}`] = decodeXmlEntities(am[2])
      }
      const node = { tag: tagName, attrs, children: [], text: '' }
      stack[stack.length - 1].children.push(node)
      if (!isSelfClose) stack.push(node)
    } else {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === tagName) {
          stack.length = i
          break
        }
      }
    }
  }

  return stack[0].children[0] || null
}

function xmlNodeToJs(node) {
  if (!node) return null
  if (node.children.length === 0 && Object.keys(node.attrs).length === 0) {
    const t = node.text.trim()
    if (t !== '' && /^-?\d+(\.\d+)?$/.test(t)) return Number(t)
    if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true'
    return t
  }
  const obj = { ...node.attrs }
  if (node.text.trim()) obj['#text'] = node.text.trim()
  for (const ch of node.children) {
    const val = xmlNodeToJs(ch)
    if (obj[ch.tag] !== undefined) {
      if (!Array.isArray(obj[ch.tag])) obj[ch.tag] = [obj[ch.tag]]
      obj[ch.tag].push(val)
    } else {
      obj[ch.tag] = val
    }
  }
  return obj
}

function extractXmlRecordArrays(jsTree, fallbackName) {
  const tables = []
  if (!jsTree || typeof jsTree !== 'object') return tables

  const visit = (node, nameHint) => {
    if (Array.isArray(node) && node.length > 0 && typeof node[0] === 'object') {
      const flatRows = node.map((item) => {
        const flat = {}
        for (const [k, v] of Object.entries(item || {})) {
          flat[k] = typeof v === 'object' && v !== null ? JSON.stringify(v) : v
        }
        return flat
      })
      const rawCols = Array.from(new Set(flatRows.slice(0, 100).flatMap((r) => Object.keys(r))))
      const colNames = makeUniqueColumnNames(rawCols)
      const normRows = normalizeRowsObjects(flatRows, colNames, rawCols)
      tables.push({
        tableName: sanitizeTableIdent(nameHint, fallbackName),
        columns: inferColumnSchemasFromRows(colNames, normRows),
        rows: normRows
      })
      return
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (Array.isArray(v) || (v && typeof v === 'object')) {
          visit(v, k)
        }
      }
    }
  }

  visit(jsTree, fallbackName)

  if (tables.length === 0) {
    const flat = {}
    for (const [k, v] of Object.entries(jsTree)) {
      flat[k] = typeof v === 'object' && v !== null ? JSON.stringify(v) : v
    }
    const rawCols = Object.keys(flat)
    if (rawCols.length > 0) {
      const colNames = makeUniqueColumnNames(rawCols)
      const normRows = normalizeRowsObjects([flat], colNames, rawCols)
      tables.push({ tableName: fallbackName, columns: inferColumnSchemasFromRows(colNames, normRows), rows: normRows })
    }
  }
  return tables
}

/** Parse XML text into a structured JSON tree + tabular records. */
export function parseXmlText(text, filename) {
  const root = parseXmlNodeTree(text)
  if (!root) {
    throw new Error('Could not parse XML structure. Ensure valid XML tags are present.')
  }
  const jsObj = { [root.tag]: xmlNodeToJs(root) }
  const baseTable = sanitizeTableIdent(path.basename(filename, '.xml'), 'xml_records')
  const tables = extractXmlRecordArrays(jsObj, baseTable)

  if (tables.length === 0) {
    tables.push({
      tableName: baseTable,
      columns: [{ name: 'xml_node', type: 'TEXT' }, { name: 'content', type: 'TEXT' }],
      rows: [{ xml_node: root.tag, content: JSON.stringify(jsObj).slice(0, 5000) }]
    })
  }

  return {
    formatCategory: 'structured',
    sourceFormat: 'xml',
    rawStructured: jsObj,
    tables
  }
}

/** Parse plain text (.txt) or Markdown (.md/.markdown) files with headings & line records. */
export function parseTextOrMarkdownContent(text, filename) {
  const ext = path.extname(filename || '').toLowerCase()
  const isMd = ext === '.md' || ext === '.markdown'
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const words = String(text || '').trim().split(/\s+/).filter(Boolean)

  const headings = []
  let activeHeading = 'Document Body'
  const lineRows = []

  lines.slice(0, 10000).forEach((line, idx) => {
    const trimmed = line.trim()
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (hMatch) {
      activeHeading = hMatch[2].trim()
      headings.push({ level: hMatch[1].length, text: activeHeading, lineNumber: idx + 1 })
    }
    if (trimmed.length > 0) {
      lineRows.push({
        line_number: idx + 1,
        section: activeHeading,
        content: line,
        word_count: trimmed.split(/\s+/).filter(Boolean).length
      })
    }
  })

  if (lineRows.length === 0) {
    lineRows.push({ line_number: 1, section: 'Empty', content: '', word_count: 0 })
  }

  const baseTable = sanitizeTableIdent(path.basename(filename, ext), 'document_lines')
  return {
    formatCategory: 'text',
    sourceFormat: isMd ? 'markdown' : 'txt',
    rawDocument: {
      format: isMd ? 'markdown' : 'txt',
      filename,
      content: String(text || '').slice(0, 400000),
      linesCount: lines.length,
      nonEmptyLines: lineRows.length,
      wordCount: words.length,
      charCount: String(text || '').length,
      headings: headings.slice(0, 100)
    },
    tables: [
      {
        tableName: baseTable,
        columns: [
          { name: 'line_number', type: 'INTEGER', pk: true },
          { name: 'section', type: 'TEXT' },
          { name: 'content', type: 'TEXT' },
          { name: 'word_count', type: 'INTEGER' }
        ],
        rows: lineRows
      }
    ]
  }
}
