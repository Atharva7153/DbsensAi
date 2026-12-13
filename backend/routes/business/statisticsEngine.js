import { executeReadOnlyForTarget } from './connectors/connectorRegistry.js'

function quoteIdent(name, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `\`${String(name || '').replace(/`/g, '``')}\``
  if (String(dialect).includes('BigQuery')) {
    return String(name || '').split('.').map((p) => `\`${p.replace(/`/g, '')}\``).join('.')
  }
  return `"${String(name || '').replace(/"/g, '""')}"`
}

export function extractNumericValue(val) {
  if (val === null || val === undefined || val === '') return null
  if (typeof val === 'number') return Number.isFinite(val) ? val : null
  if (typeof val === 'boolean') return null

  const str = String(val).trim()
  if (!str) return null
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    const n = Number(str)
    return Number.isFinite(n) ? n : null
  }

  // Parse dirty currency / shorthand suffix numbers (e.g. "$1,250.50", "12.5K", "1.4M", "2Cr")
  const cleaned = str.replace(/[$€£¥₹,\s%]/g, '')
  const match = /^(-?\d+(?:\.\d+)?)(k|m|mn|b|bn|l|cr|crore)?$/i.exec(cleaned)
  if (!match) return null

  let num = Number(match[1])
  if (!Number.isFinite(num)) return null
  const suffix = (match[2] || '').toLowerCase()
  if (suffix === 'k') num *= 1e3
  else if (suffix === 'm' || suffix === 'mn') num *= 1e6
  else if (suffix === 'b' || suffix === 'bn') num *= 1e9
  else if (suffix === 'l') num *= 1e5
  else if (suffix === 'cr' || suffix === 'crore') num *= 1e7
  return num
}

function quantile(sorted, q) {
  if (sorted.length === 0) return null
  const pos = (sorted.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base])
  }
  return sorted[base]
}

function computeNumericArrayStats(values) {
  const n = values.length
  if (n === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  const mean = sum / n
  const min = sorted[0]
  const max = sorted[n - 1]
  const q25 = quantile(sorted, 0.25)
  const median = quantile(sorted, 0.5)
  const q75 = quantile(sorted, 0.75)
  const iqr = q75 - q25

  let variance = 0
  let m3 = 0
  let m4 = 0
  let zeros = 0
  let negatives = 0

  for (const v of sorted) {
    if (v === 0) zeros++
    if (v < 0) negatives++
    const d = v - mean
    variance += d * d
    m3 += d * d * d
    m4 += d * d * d * d
  }

  const sampleStd = n > 1 ? Math.sqrt(variance / (n - 1)) : 0
  const popStd = Math.sqrt(variance / n)
  const skewness = popStd > 0 && n > 2 ? (m3 / n) / (popStd ** 3) : 0
  const kurtosis = popStd > 0 && n > 3 ? (m4 / n) / (popStd ** 4) - 3 : 0

  const lowFence = q25 - 1.5 * iqr
  const highFence = q75 + 1.5 * iqr
  const iqrOutliers = iqr > 0 ? sorted.filter((v) => v < lowFence || v > highFence).length : 0

  return {
    count: n,
    mean: Number(mean.toFixed(3)),
    std: Number(sampleStd.toFixed(3)),
    min: Number(min.toFixed(3)),
    q25: Number(q25.toFixed(3)),
    median: Number(median.toFixed(3)),
    q75: Number(q75.toFixed(3)),
    iqr: Number(iqr.toFixed(3)),
    max: Number(max.toFixed(3)),
    skewness: Number(skewness.toFixed(3)),
    kurtosis: Number(kurtosis.toFixed(3)),
    zerosCount: zeros,
    negativesCount: negatives,
    iqrOutliersCount: iqrOutliers,
    lowFence,
    highFence
  }
}

function pearsonCorrelation(xs, ys) {
  const n = xs.length
  if (n < 3) return null
  let sumX = 0, sumY = 0
  for (let i = 0; i < n; i++) {
    sumX += xs[i]
    sumY += ys[i]
  }
  const mx = sumX / n
  const my = sumY / n
  let num = 0, denX = 0, denY = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx
    const dy = ys[i] - my
    num += dx * dy
    denX += dx * dx
    denY += dy * dy
  }
  const denom = Math.sqrt(denX * denY)
  if (denom === 0) return null
  return Number((num / denom).toFixed(3))
}

function rankArray(arr) {
  const indexed = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)
  const ranks = new Array(arr.length)
  let i = 0
  while (i < indexed.length) {
    let j = i
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++
    const avgRank = (i + j) / 2 + 1
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avgRank
    i = j + 1
  }
  return ranks
}

function spearmanCorrelation(xs, ys) {
  if (xs.length < 3) return null
  return pearsonCorrelation(rankArray(xs), rankArray(ys))
}

function corrStrengthLabel(absR) {
  if (absR >= 0.8) return 'Very Strong'
  if (absR >= 0.6) return 'Strong'
  if (absR >= 0.4) return 'Moderate'
  return 'Weak'
}

/**
 * Compute deep 7-point quantitative EDA, correlations, and WHAT-&-WHERE diagnostics
 * over ANY registered source table via read-only SQL execution.
 */
export async function computeDeepTableProfile({ target, tableName, sampleLimit = 4000 }) {
  const dialect = target.dialect || 'SQLite'
  const qTbl = quoteIdent(tableName, dialect)
  const safeLimit = Math.max(50, Math.min(5000, Number(sampleLimit) || 4000))

  const rows = await executeReadOnlyForTarget(target, `SELECT * FROM ${qTbl} LIMIT ${safeLimit}`, [], safeLimit)
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      tableName,
      sampledRows: 0,
      columns: [],
      numericColumns: [],
      categoricalColumns: [],
      correlations: { columns: [], pearson: {}, spearman: {}, topPairs: [], multicollinearityAlerts: [] },
      pkCandidates: [],
      duplicateCount: 0,
      duplicateSamples: [],
      cellDiagnostics: [],
      preview: { head: [], tail: [] }
    }
  }

  const colNames = Object.keys(rows[0] || {})
  const totalSampled = rows.length
  const pkColGuess = colNames.find((c) => /^id$|_id$/i.test(c)) || colNames[0]

  const numericColumns = []
  const categoricalColumns = []
  const columns = []
  const pkCandidates = []
  const parsedNumericSeries = {} // col -> array (index aligned with rows, null where missing)
  const cellDiagnostics = []

  for (const col of colNames.slice(0, 30)) {
    const rawVals = rows.map((r) => r?.[col])
    const nonNull = rawVals.filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    const missingCount = totalSampled - nonNull.length
    const distinctCount = new Set(nonNull.map((v) => String(v))).size

    if (missingCount === 0 && distinctCount === totalSampled) {
      pkCandidates.push(col)
    }

    const numericPairs = nonNull.map((v) => ({ raw: v, num: extractNumericValue(v) }))
    const validNums = numericPairs.filter((p) => p.num !== null).map((p) => p.num)
    const isNumeric = nonNull.length > 0 && validNums.length / nonNull.length >= 0.8
    const isDate =
      !isNumeric &&
      nonNull.length > 0 &&
      nonNull.slice(0, 20).filter((v) => /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim())).length >=
        Math.ceil(Math.min(nonNull.length, 20) * 0.7)

    const isDirtyNumeric = isNumeric && nonNull.some((v) => typeof v === 'string' && /[$€£¥₹,kmbKMB%]/.test(v))

    let stats = null
    let topValues = []

    if (isNumeric) {
      const aligned = rawVals.map((v) => extractNumericValue(v))
      parsedNumericSeries[col] = aligned
      stats = computeNumericArrayStats(validNums)
      const isIdCol = /(^id$|_id$|^zip|^postal|^year$)/i.test(col) && distinctCount / Math.max(1, nonNull.length) >= 0.85
      if (!isIdCol && stats && stats.std > 0) {
        numericColumns.push(col)
      }

      // Collect cell-level diagnostics (negative financial values + 1.5x IQR outliers)
      const isCurrencyCol = /(revenue|sales|amount|price|cost|profit|spend|budget|income)/i.test(col)
      for (let i = 0; i < rows.length && cellDiagnostics.length < 45; i++) {
        const numVal = aligned[i]
        if (numVal === null) continue
        if (isCurrencyCol && numVal < 0) {
          cellDiagnostics.push({
            rowIndex: i + 1,
            recordKey: rows[i]?.[pkColGuess] ?? i + 1,
            tableName,
            column: col,
            badValue: rawVals[i],
            issueType: 'Negative Financial Value',
            severity: 'high',
            detail: `Expected non-negative ${col}, found ${numVal}.`,
            rowContext: rows[i]
          })
        } else if (stats && stats.iqr > 0 && (numVal < stats.lowFence || numVal > stats.highFence)) {
          cellDiagnostics.push({
            rowIndex: i + 1,
            recordKey: rows[i]?.[pkColGuess] ?? i + 1,
            tableName,
            column: col,
            badValue: rawVals[i],
            issueType: 'Statistical Outlier (1.5x IQR)',
            severity: 'warning',
            detail: `Value ${numVal} falls outside [${stats.lowFence.toFixed(1)} .. ${stats.highFence.toFixed(1)}].`,
            rowContext: rows[i]
          })
        }
      }
    } else if (!isDate) {
      categoricalColumns.push(col)
      const freqMap = new Map()
      for (const v of nonNull) {
        const s = String(v)
        freqMap.set(s, (freqMap.get(s) || 0) + 1)
      }
      topValues = Array.from(freqMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([value, count]) => ({
          value,
          count,
          pct: Number(((count / Math.max(1, nonNull.length)) * 100).toFixed(1))
        }))
    }

    // Collect missing cell diagnostics
    if (missingCount > 0) {
      for (let i = 0; i < rows.length && cellDiagnostics.length < 45; i++) {
        if (rawVals[i] === null || rawVals[i] === undefined || String(rawVals[i]).trim() === '') {
          cellDiagnostics.push({
            rowIndex: i + 1,
            recordKey: rows[i]?.[pkColGuess] ?? i + 1,
            tableName,
            column: col,
            badValue: 'NULL / Empty',
            issueType: 'Missing Value',
            severity: missingCount / totalSampled > 0.2 ? 'high' : 'warning',
            detail: `Missing cell in column '${col}'.`,
            rowContext: rows[i]
          })
          break // 1 representative example per column if many nulls, keeping diagnostics diverse across columns
        }
      }
    }

    columns.push({
      name: col,
      semanticType: isNumeric
        ? /(^id$|_id$)/i.test(col)
          ? 'Identifier (Numeric)'
          : isDirtyNumeric
          ? 'Numeric (Formatted Text)'
          : 'Numeric Continuous'
        : isDate
        ? 'Date / Time'
        : distinctCount <= 25
        ? 'Categorical'
        : 'Text / Identifier',
      count: nonNull.length,
      missingCount,
      missingPct: Number(((missingCount / totalSampled) * 100).toFixed(2)),
      distinctCount,
      uniquePct: Number(((distinctCount / Math.max(1, nonNull.length)) * 100).toFixed(1)),
      stats,
      topValues
    })
  }

  // Exact duplicate rows on sample
  const seenRows = new Set()
  const duplicateSamples = []
  let duplicateCount = 0
  for (const r of rows) {
    const sig = JSON.stringify(r)
    if (seenRows.has(sig)) {
      duplicateCount++
      if (duplicateSamples.length < 10) duplicateSamples.push(r)
    } else {
      seenRows.add(sig)
    }
  }

  // Pearson & Spearman Correlations (top 12 numeric columns)
  const corrCols = numericColumns.slice(0, 12)
  const pearson = {}
  const spearman = {}
  const topPairs = []
  const multicollinearityAlerts = []

  for (const c1 of corrCols) {
    pearson[c1] = {}
    spearman[c1] = {}
  }

  for (let i = 0; i < corrCols.length; i++) {
    const c1 = corrCols[i]
    pearson[c1][c1] = 1
    spearman[c1][c1] = 1
    for (let j = i + 1; j < corrCols.length; j++) {
      const c2 = corrCols[j]
      const xs = []
      const ys = []
      const s1 = parsedNumericSeries[c1]
      const s2 = parsedNumericSeries[c2]
      for (let k = 0; k < rows.length; k++) {
        if (s1[k] !== null && s2[k] !== null) {
          xs.push(s1[k])
          ys.push(s2[k])
        }
      }
      const pR = pearsonCorrelation(xs, ys)
      const sR = spearmanCorrelation(xs, ys)
      pearson[c1][c2] = pR
      pearson[c2][c1] = pR
      spearman[c1][c2] = sR
      spearman[c2][c1] = sR

      if (pR !== null) {
        const absR = Math.abs(pR)
        topPairs.push({
          colA: c1,
          colB: c2,
          pearson: pR,
          spearman: sR,
          absPearson: absR,
          strength: corrStrengthLabel(absR),
          direction: pR >= 0 ? 'Positive' : 'Negative'
        })
        if (absR >= 0.85) {
          multicollinearityAlerts.push({
            colA: c1,
            colB: c2,
            pearson: pR,
            message: `High collinearity between '${c1}' and '${c2}' (r = ${pR}).`
          })
        }
      }
    }
  }

  topPairs.sort((a, b) => b.absPearson - a.absPearson)

  return {
    tableName,
    sampledRows: totalSampled,
    columns,
    numericColumns,
    categoricalColumns,
    correlations: {
      columns: corrCols,
      pearson,
      spearman,
      topPairs: topPairs.slice(0, 15),
      multicollinearityAlerts
    },
    pkCandidates,
    duplicateCount,
    duplicateSamples,
    cellDiagnostics: cellDiagnostics.slice(0, 40),
    preview: {
      head: rows.slice(0, 10),
      tail: rows.slice(-10)
    }
  }
}

/**
 * Compute univariate target distribution & bivariate feature-vs-target charts.
 */
export async function computeUnivariateAndBivariate({ target, tableName, targetColumn, featureColumns = [] }) {
  const dialect = target.dialect || 'SQLite'
  const qTbl = quoteIdent(tableName, dialect)
  const rows = await executeReadOnlyForTarget(target, `SELECT * FROM ${qTbl} LIMIT 2500`, [], 2500)
  if (!rows || rows.length === 0) {
    return { univariate: null, bivariate: [] }
  }

  const colNames = Object.keys(rows[0] || {})
  const chosenTarget = colNames.includes(targetColumn) ? targetColumn : colNames[colNames.length - 1]

  const targetNums = rows.map((r) => extractNumericValue(r?.[chosenTarget])).filter((v) => v !== null)
  const targetIsNum = targetNums.length / Math.max(1, rows.length) >= 0.8

  // 1. Univariate chart
  let univariate = null
  if (targetIsNum && targetNums.length > 0) {
    const min = Math.min(...targetNums)
    const max = Math.max(...targetNums)
    const bins = 10
    const step = max > min ? (max - min) / bins : 1
    const counts = Array.from({ length: bins }, (_, idx) => {
      const start = min + idx * step
      const end = idx === bins - 1 ? max : min + (idx + 1) * step
      return {
        bin: `${start.toFixed(0)}–${end.toFixed(0)}`,
        count: 0
      }
    })
    for (const v of targetNums) {
      const idx = step > 0 ? Math.min(bins - 1, Math.floor((v - min) / step)) : 0
      counts[idx].count++
    }
    univariate = { type: 'bar', title: `Distribution of ${chosenTarget}`, xKey: 'bin', data: counts }
  } else {
    const map = new Map()
    for (const r of rows) {
      const k = String(r?.[chosenTarget] ?? 'NULL')
      map.set(k, (map.get(k) || 0) + 1)
    }
    const data = Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([category, count]) => ({ category, count }))
    univariate = { type: 'bar', title: `Frequency of ${chosenTarget}`, xKey: 'category', data }
  }

  // 2. Bivariate driver charts
  const features = (Array.isArray(featureColumns) && featureColumns.length > 0
    ? featureColumns
    : colNames.filter((c) => c !== chosenTarget)
  ).slice(0, 6)

  const bivariate = []
  for (const feat of features) {
    if (!colNames.includes(feat) || feat === chosenTarget) continue
    const featNums = rows.map((r) => extractNumericValue(r?.[feat])).filter((v) => v !== null)
    const featIsNum = featNums.length / Math.max(1, rows.length) >= 0.8

    if (targetIsNum && featIsNum) {
      const pairs = []
      const xs = []
      const ys = []
      for (const r of rows) {
        const x = extractNumericValue(r?.[feat])
        const y = extractNumericValue(r?.[chosenTarget])
        if (x !== null && y !== null) {
          xs.push(x)
          ys.push(y)
          if (pairs.length < 220) pairs.push({ x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) })
        }
      }
      const rVal = pearsonCorrelation(xs, ys)
      bivariate.push({
        kind: 'scatter',
        feature: feat,
        target: chosenTarget,
        correlation: rVal,
        title: `${chosenTarget} vs ${feat}${rVal !== null ? ` (r = ${rVal})` : ''}`,
        points: pairs
      })
    } else if (targetIsNum) {
      const grp = new Map()
      for (const r of rows) {
        const g = String(r?.[feat] ?? 'NULL')
        const y = extractNumericValue(r?.[chosenTarget])
        if (y === null) continue
        const cur = grp.get(g) || { sum: 0, count: 0 }
        cur.sum += y
        cur.count += 1
        grp.set(g, cur)
      }
      const data = Array.from(grp.entries())
        .map(([group, st]) => ({
          group,
          avg_target: Number((st.sum / st.count).toFixed(2)),
          count: st.count
        }))
        .sort((a, b) => b.avg_target - a.avg_target)
        .slice(0, 12)
      bivariate.push({
        kind: 'bar',
        feature: feat,
        target: chosenTarget,
        title: `Average ${chosenTarget} by ${feat}`,
        xKey: 'group',
        yKey: 'avg_target',
        data
      })
    }
  }

  return { targetColumn: chosenTarget, targetIsNumeric: targetIsNum, univariate, bivariate }
}

/**
 * Pure-JS standardized K-Means customer/segment clustering over source records.
 */
export async function runCustomerOrSegmentClustering({ target, tableName, features = [], k = 3, maxRows = 2000 }) {
  const dialect = target.dialect || 'SQLite'
  const qTbl = quoteIdent(tableName, dialect)
  const safeLimit = Math.max(20, Math.min(3000, Number(maxRows) || 2000))
  const rows = await executeReadOnlyForTarget(target, `SELECT * FROM ${qTbl} LIMIT ${safeLimit}`, [], safeLimit)

  if (!rows || rows.length < 4) {
    throw new Error('At least 4 rows are required for clustering.')
  }

  const colNames = Object.keys(rows[0] || {})
  const chosenFeatures = (Array.isArray(features) && features.length >= 2
    ? features.filter((f) => colNames.includes(f))
    : colNames.filter((c) => {
        if (/^id$|_id$/i.test(c)) return false
        const vals = rows.slice(0, 40).map((r) => extractNumericValue(r?.[c])).filter((v) => v !== null)
        return vals.length >= 20
      })
  ).slice(0, 6)

  if (chosenFeatures.length < 2) {
    throw new Error('Select at least 2 numeric features to compute K-Means segmentation.')
  }

  const cleanVectors = []
  const keptRows = []
  for (const r of rows) {
    const vec = chosenFeatures.map((f) => extractNumericValue(r?.[f]))
    if (vec.every((v) => v !== null)) {
      cleanVectors.push(vec)
      keptRows.push(r)
    }
  }

  const numClusters = Math.max(2, Math.min(8, Number(k) || 3, cleanVectors.length - 1))
  if (cleanVectors.length < numClusters + 1) {
    throw new Error('Insufficient valid numeric rows for the requested cluster count.')
  }

  // Standardize features (z-score)
  const dims = chosenFeatures.length
  const means = new Array(dims).fill(0)
  const stds = new Array(dims).fill(0)

  for (const vec of cleanVectors) {
    for (let d = 0; d < dims; d++) means[d] += vec[d]
  }
  for (let d = 0; d < dims; d++) means[d] /= cleanVectors.length

  for (const vec of cleanVectors) {
    for (let d = 0; d < dims; d++) stds[d] += (vec[d] - means[d]) ** 2
  }
  for (let d = 0; d < dims; d++) {
    stds[d] = Math.sqrt(stds[d] / cleanVectors.length) || 1
  }

  const zVectors = cleanVectors.map((vec) => vec.map((v, d) => (v - means[d]) / stds[d]))

  // Deterministic evenly-spaced initial centroids
  const centroids = []
  for (let c = 0; c < numClusters; c++) {
    const idx = Math.floor((c * zVectors.length) / numClusters)
    centroids.push([...zVectors[idx]])
  }

  const sqDist = (a, b) => {
    let s = 0
    for (let d = 0; d < a.length; d++) s += (a[d] - b[d]) ** 2
    return s
  }

  const assignments = new Array(zVectors.length).fill(0)
  for (let iter = 0; iter < 25; iter++) {
    let changed = false
    for (let i = 0; i < zVectors.length; i++) {
      let bestC = 0
      let bestD = Infinity
      for (let c = 0; c < numClusters; c++) {
        const dist = sqDist(zVectors[i], centroids[c])
        if (dist < bestD) {
          bestD = dist
          bestC = c
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC
        changed = true
      }
    }

    const sums = Array.from({ length: numClusters }, () => new Array(dims).fill(0))
    const counts = new Array(numClusters).fill(0)
    for (let i = 0; i < zVectors.length; i++) {
      const c = assignments[i]
      counts[c]++
      for (let d = 0; d < dims; d++) sums[c][d] += zVectors[i][d]
    }
    for (let c = 0; c < numClusters; c++) {
      if (counts[c] > 0) {
        for (let d = 0; d < dims; d++) centroids[c][d] = sums[c][d] / counts[c]
      }
    }
    if (!changed) break
  }

  // Build cluster profiles in original scale
  const profiles = []
  const labelRank = []
  for (let c = 0; c < numClusters; c++) {
    const memberIndices = assignments.map((a, i) => (a === c ? i : -1)).filter((i) => i >= 0)
    const featureMeans = {}
    let totalZScore = 0
    for (let d = 0; d < dims; d++) {
      const avg = memberIndices.length > 0
        ? memberIndices.reduce((acc, idx) => acc + cleanVectors[idx][d], 0) / memberIndices.length
        : 0
      featureMeans[chosenFeatures[d]] = Number(avg.toFixed(2))
      totalZScore += centroids[c][d]
    }
    labelRank.push({ c, totalZScore })
    profiles.push({
      clusterId: c,
      size: memberIndices.length,
      pct: Number(((memberIndices.length / cleanVectors.length) * 100).toFixed(1)),
      featureMeans
    })
  }

  // Assign deterministic segment labels ranked by composite centroid magnitude
  labelRank.sort((a, b) => b.totalZScore - a.totalZScore)
  const tierNames = ['High-Value / Core Leaders', 'Mid-Tier / Growth Segment', 'Emerging / Niche Segment', 'Low-Volume / Long-Tail']
  labelRank.forEach((lr, rankIdx) => {
    const prof = profiles.find((p) => p.clusterId === lr.c)
    if (prof) {
      prof.name = tierNames[rankIdx] || `Segment ${rankIdx + 1}`
    }
  })

  // Approximate silhouette score on up to 250 sampled points
  const silSample = Math.min(250, zVectors.length)
  let silSum = 0
  let silCount = 0
  for (let i = 0; i < silSample; i++) {
    const myC = assignments[i]
    let aSum = 0, aCnt = 0
    const bSums = new Map(), bCnts = new Map()
    for (let j = 0; j < silSample; j++) {
      if (i === j) continue
      const dist = Math.sqrt(sqDist(zVectors[i], zVectors[j]))
      const oC = assignments[j]
      if (oC === myC) {
        aSum += dist
        aCnt++
      } else {
        bSums.set(oC, (bSums.get(oC) || 0) + dist)
        bCnts.set(oC, (bCnts.get(oC) || 0) + 1)
      }
    }
    const a = aCnt > 0 ? aSum / aCnt : 0
    let b = Infinity
    for (const [oC, s] of bSums.entries()) {
      const avgD = s / (bCnts.get(oC) || 1)
      if (avgD < b) b = avgD
    }
    if (Number.isFinite(b) && Math.max(a, b) > 0) {
      silSum += (b - a) / Math.max(a, b)
      silCount++
    }
  }
  const silhouetteScore = silCount > 0 ? Number((silSum / silCount).toFixed(3)) : 0

  // 2D scatter coordinates using first 2 chosen standardized dimensions
  const xFeat = chosenFeatures[0]
  const yFeat = chosenFeatures[1]
  const points = cleanVectors.slice(0, 350).map((vec, idx) => ({
    x: Number(vec[0].toFixed(2)),
    y: Number(vec[1].toFixed(2)),
    cluster: assignments[idx],
    segmentName: profiles.find((p) => p.clusterId === assignments[idx])?.name || `Cluster ${assignments[idx]}`
  }))

  return {
    tableName,
    totalPoints: cleanVectors.length,
    k: numClusters,
    features: chosenFeatures,
    xAxis: xFeat,
    yAxis: yFeat,
    silhouetteScore,
    profiles: profiles.sort((a, b) => b.size - a.size),
    points
  }
}
