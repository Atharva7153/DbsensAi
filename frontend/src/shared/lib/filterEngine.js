/**
 * Shared Column Type Detection, Dynamic AND/OR Filtering & Filtered Metric Aggregation Engine
 * Used cleanly across both DBSense Business and DBSense AI Data Explorer.
 */

export const OPERATORS_BY_TYPE = {
  string: [
    { value: 'contains', label: 'Contains' },
    { value: 'not_contains', label: 'Does not contain' },
    { value: 'eq', label: 'Equals' },
    { value: 'neq', label: 'Does not equal' },
    { value: 'starts_with', label: 'Starts with' },
    { value: 'ends_with', label: 'Ends with' },
    { value: 'is_empty', label: 'Is empty' },
    { value: 'is_not_empty', label: 'Is not empty' }
  ],
  number: [
    { value: 'gt', label: 'Greater than (>)' },
    { value: 'gte', label: 'Greater than or equal (>=)' },
    { value: 'lt', label: 'Less than (<)' },
    { value: 'lte', label: 'Less than or equal (<=)' },
    { value: 'eq', label: 'Equals (=)' },
    { value: 'neq', label: 'Does not equal (!=)' },
    { value: 'between', label: 'Between' },
    { value: 'is_empty', label: 'Is empty' },
    { value: 'is_not_empty', label: 'Is not empty' }
  ],
  date: [
    { value: 'after', label: 'After' },
    { value: 'before', label: 'Before' },
    { value: 'between', label: 'Between dates' },
    { value: 'eq', label: 'Specific date' },
    { value: 'is_empty', label: 'Is empty' },
    { value: 'is_not_empty', label: 'Is not empty' }
  ],
  boolean: [
    { value: 'is_true', label: 'Is True' },
    { value: 'is_false', label: 'Is False' },
    { value: 'is_empty', label: 'Is empty' },
    { value: 'is_not_empty', label: 'Is not empty' }
  ],
  categorical: [
    { value: 'in', label: 'Is any of (multi-select)' },
    { value: 'not_in', label: 'Is none of' },
    { value: 'eq', label: 'Equals' },
    { value: 'contains', label: 'Contains' },
    { value: 'is_empty', label: 'Is empty' },
    { value: 'is_not_empty', label: 'Is not empty' }
  ]
}

export function isNullishValue(val) {
  if (val === null || val === undefined) return true
  const s = String(val).trim()
  return s === '' || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'n/a'
}

/**
 * Parse clean numeric amounts including "$100M", "$1,250.50", "12.5K", "2B".
 */
export function parseFlexibleNumber(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null
  if (typeof val === 'number') return Number.isFinite(val) ? val : null

  const str = String(val).trim()
  if (!str) return null
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    const n = Number(str)
    return Number.isFinite(n) ? n : null
  }

  const cleaned = str.replace(/[$€£¥₹,\s%]/g, '')
  const match = /^(-?\d+(?:\.\d+)?)(k|m|mn|million|b|bn|billion)?$/i.exec(cleaned)
  if (!match) return null

  let num = Number(match[1])
  if (!Number.isFinite(num)) return null
  const suffix = (match[2] || '').toLowerCase()
  if (suffix === 'k') num *= 1e3
  else if (suffix === 'm' || suffix === 'mn' || suffix === 'million') num *= 1e6
  else if (suffix === 'b' || suffix === 'bn' || suffix === 'billion') num *= 1e9
  return num
}

export function parseFlexibleDateMs(val) {
  if (isNullishValue(val)) return null
  const s = String(val).trim()
  if (/^\d{4}$/.test(s)) return Date.UTC(Number(s), 0, 1)
  if (/^\d{4}-\d{2}$/.test(s)) {
    const [y, m] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, 1)
  }
  const ms = Date.parse(s)
  return Number.isNaN(ms) ? null : ms
}

export function detectColumnsSchema(rows = [], declaredColumns = []) {
  const declaredMap = new Map()
  for (const dc of declaredColumns) {
    const name = typeof dc === 'string' ? dc : dc?.name
    if (name) declaredMap.set(name, dc)
  }

  const colNames =
    declaredColumns.length > 0
      ? declaredColumns.map((c) => (typeof c === 'string' ? c : c.name)).filter(Boolean)
      : Object.keys(rows[0] || {})

  return colNames.map((name) => {
    const decl = declaredMap.get(name)
    const declType = String(typeof decl === 'object' ? decl?.type || decl?.semanticType || '' : '').toUpperCase()

    const vals = rows.slice(0, 250).map((r) => r?.[name])
    const nonNull = vals.filter((v) => !isNullishValue(v))
    const uniqueVals = Array.from(new Set(nonNull.map((v) => String(v).trim())))

    let dataType = 'string'
    if (nonNull.length > 0) {
      const boolHits = nonNull.filter(
        (v) => typeof v === 'boolean' || /^(true|false|yes|no)$/i.test(String(v).trim())
      ).length
      const numHits = nonNull.filter((v) => parseFlexibleNumber(v) !== null).length
      const dateHits = nonNull.filter((v) => {
        const sv = String(v).trim()
        return (
          /^\d{4}-\d{2}(-\d{2})?/.test(sv) ||
          /^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(sv) ||
          (/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d/i.test(sv)) ||
          (/(^date$|_date$|_at$|_time$|timestamp)/i.test(name) && !/^-?\d+(\.\d+)?$/.test(sv) && parseFlexibleDateMs(sv) !== null)
        )
      }).length

      if (boolHits / nonNull.length >= 0.85 || declType.includes('BOOL')) {
        dataType = 'boolean'
      } else if (
        dateHits / nonNull.length >= 0.7 ||
        (declType.includes('DATE') || declType.includes('TIME'))
      ) {
        dataType = 'date'
      } else if (
        numHits / nonNull.length >= 0.8 ||
        declType.includes('INT') ||
        declType.includes('DEC') ||
        declType.includes('NUM') ||
        declType.includes('FLOAT') ||
        declType.includes('REAL')
      ) {
        dataType = 'number'
      } else if (uniqueVals.length >= 1 && uniqueVals.length <= 35 && nonNull.length >= 3) {
        dataType = 'categorical'
      } else {
        dataType = 'string'
      }
    } else if (declType.includes('INT') || declType.includes('NUM') || declType.includes('FLOAT') || declType.includes('DEC')) {
      dataType = 'number'
    } else if (declType.includes('DATE') || declType.includes('TIME')) {
      dataType = 'date'
    } else if (declType.includes('BOOL')) {
      dataType = 'boolean'
    }

    const totalMissing = rows.filter((r) => isNullishValue(r?.[name])).length
    const allDistinct = Array.from(
      new Set(rows.slice(0, 600).map((r) => r?.[name]).filter((v) => !isNullishValue(v)).map((v) => String(v).trim()))
    ).slice(0, 60)

    return {
      name,
      dataType,
      rawType: typeof decl === 'object' ? decl?.type || '' : '',
      pk: typeof decl === 'object' ? Boolean(decl?.pk) : false,
      fk: typeof decl === 'object' ? Boolean(decl?.fk) : false,
      nullCount: totalMissing,
      uniqueCount: allDistinct.length,
      sampleValues: allDistinct
    }
  })
}

export function evaluateSingleRule(row, rule, colTypeMap) {
  if (!rule || rule.enabled === false || !rule.column) return true
  const raw = row?.[rule.column]
  const op = rule.operator || 'contains'
  const colType = rule.dataType || colTypeMap.get(rule.column) || 'string'
  const empty = isNullishValue(raw)

  if (op === 'is_empty') return empty
  if (op === 'is_not_empty') return !empty
  if (empty) return false

  if (op === 'is_true') return typeof raw === 'boolean' ? raw === true : /^(true|1|yes)$/i.test(String(raw).trim())
  if (op === 'is_false') return typeof raw === 'boolean' ? raw === false : /^(false|0|no)$/i.test(String(raw).trim())

  if (colType === 'number') {
    const numVal = parseFlexibleNumber(raw)
    const targetNum = parseFlexibleNumber(rule.value)
    if (numVal === null || targetNum === null) return false
    if (op === 'eq') return numVal === targetNum
    if (op === 'neq') return numVal !== targetNum
    if (op === 'gt') return numVal > targetNum
    if (op === 'gte') return numVal >= targetNum
    if (op === 'lt') return numVal < targetNum
    if (op === 'lte') return numVal <= targetNum
    if (op === 'between') {
      const endNum = parseFlexibleNumber(rule.valueEnd)
      if (endNum === null) return numVal >= targetNum
      const lo = Math.min(targetNum, endNum)
      const hi = Math.max(targetNum, endNum)
      return numVal >= lo && numVal <= hi
    }
  }

  if (colType === 'date') {
    const rowMs = parseFlexibleDateMs(raw)
    const startMs = parseFlexibleDateMs(rule.value)
    if (rowMs === null || startMs === null) return false
    if (op === 'eq') return String(raw).slice(0, 10) === String(rule.value).slice(0, 10)
    if (op === 'before' || op === 'lt') return rowMs < startMs
    if (op === 'lte') return rowMs <= startMs
    if (op === 'after' || op === 'gt') return rowMs > startMs
    if (op === 'gte') return rowMs >= startMs
    if (op === 'between') {
      const endMs = parseFlexibleDateMs(rule.valueEnd)
      if (endMs === null) return rowMs >= startMs
      return rowMs >= Math.min(startMs, endMs) && rowMs <= Math.max(startMs, endMs)
    }
  }

  const strVal = String(raw).trim()
  const strLow = strVal.toLowerCase()

  if (op === 'in' || op === 'not_in') {
    const list = Array.isArray(rule.values)
      ? rule.values.map((v) => String(v).trim().toLowerCase())
      : String(rule.value || '')
          .split(',')
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean)
    if (list.length === 0) return true
    const hit = list.includes(strLow)
    return op === 'in' ? hit : !hit
  }

  const needle = String(rule.value ?? '').trim().toLowerCase()
  if (op === 'eq') return strLow === needle
  if (op === 'neq') return strLow !== needle
  if (op === 'contains') return strLow.includes(needle)
  if (op === 'not_contains') return !strLow.includes(needle)
  if (op === 'starts_with') return strLow.startsWith(needle)
  if (op === 'ends_with') return strLow.endsWith(needle)
  return true
}

export function applyFiltersAndSort(rows = [], { filters = [], logic = 'AND', search = '', sortCol = '', sortDir = 'asc', columnSchemas = [] } = {}) {
  const colTypeMap = new Map(columnSchemas.map((c) => [c.name, c.dataType]))
  const activeRules = (filters || []).filter((r) => r && r.enabled !== false && r.column)

  let filtered = rows
  if (activeRules.length > 0) {
    filtered = rows.filter((row) => {
      if (logic === 'OR') {
        return activeRules.some((r) => evaluateSingleRule(row, r, colTypeMap))
      }
      return activeRules.every((r) => evaluateSingleRule(row, r, colTypeMap))
    })
  }

  if (search && String(search).trim()) {
    const term = String(search).trim().toLowerCase()
    filtered = filtered.filter((row) =>
      row && Object.values(row).some((v) => !isNullishValue(v) && String(v).toLowerCase().includes(term))
    )
  }

  if (sortCol) {
    const cType = colTypeMap.get(sortCol) || 'string'
    const dir = sortDir === 'desc' ? -1 : 1
    filtered = [...filtered].sort((a, b) => {
      const va = a?.[sortCol]
      const vb = b?.[sortCol]
      if (isNullishValue(va) && isNullishValue(vb)) return 0
      if (isNullishValue(va)) return 1
      if (isNullishValue(vb)) return -1
      if (cType === 'number') {
        const na = parseFlexibleNumber(va)
        const nb = parseFlexibleNumber(vb)
        if (na !== null && nb !== null) return (na - nb) * dir
      }
      if (cType === 'date') {
        const da = parseFlexibleDateMs(va)
        const db = parseFlexibleDateMs(vb)
        if (da !== null && db !== null) return (da - db) * dir
      }
      return String(va).localeCompare(String(vb)) * dir
    })
  }

  return filtered
}

export function computeFilteredMetricSummary(rows = [], metricCol, groupByCol = '') {
  if (!metricCol || rows.length === 0) return null
  const nums = []
  let missingCount = 0
  const distinct = new Set()

  for (const r of rows) {
    const raw = r?.[metricCol]
    if (isNullishValue(raw)) {
      missingCount++
      continue
    }
    distinct.add(String(raw).trim())
    const n = parseFlexibleNumber(raw)
    if (n !== null) nums.push(n)
  }

  let numericSummary = null
  if (nums.length > 0) {
    const sorted = [...nums].sort((a, b) => a - b)
    const sum = sorted.reduce((acc, v) => acc + v, 0)
    const mid = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
    numericSummary = {
      count: sorted.length,
      sum: Number(sum.toFixed(2)),
      avg: Number((sum / sorted.length).toFixed(2)),
      median: Number(median.toFixed(2)),
      min: Number(sorted[0].toFixed(2)),
      max: Number(sorted[sorted.length - 1].toFixed(2))
    }
  }

  let grouped = []
  if (groupByCol && groupByCol !== metricCol) {
    const grp = new Map()
    for (const r of rows) {
      const gKey = isNullishValue(r?.[groupByCol]) ? 'Missing' : String(r?.[groupByCol]).trim()
      const entry = grp.get(gKey) || { group: gKey, count: 0, sum: 0, numericCount: 0, min: Infinity, max: -Infinity }
      entry.count++
      const n = parseFlexibleNumber(r?.[metricCol])
      if (n !== null) {
        entry.sum += n
        entry.numericCount++
        if (n < entry.min) entry.min = n
        if (n > entry.max) entry.max = n
      }
      grp.set(gKey, entry)
    }
    grouped = Array.from(grp.values())
      .map((g) => ({
        group: g.group,
        count: g.count,
        sum: Number(g.sum.toFixed(2)),
        avg: g.numericCount > 0 ? Number((g.sum / g.numericCount).toFixed(2)) : null,
        min: Number.isFinite(g.min) ? Number(g.min.toFixed(2)) : null,
        max: Number.isFinite(g.max) ? Number(g.max.toFixed(2)) : null
      }))
      .sort((a, b) => (b.sum ?? b.count) - (a.sum ?? a.count))
      .slice(0, 20)
  }

  return {
    column: metricCol,
    matchingRows: rows.length,
    nonNullCount: rows.length - missingCount,
    missingCount,
    uniqueCount: distinct.size,
    numeric: numericSummary,
    grouped
  }
}
