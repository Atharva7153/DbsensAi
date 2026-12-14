import { executeReadOnlyForTarget } from './connectors/connectorRegistry.js'

function quoteIdent(name, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `\`${String(name || '').replace(/`/g, '``')}\``
  if (String(dialect).includes('BigQuery')) {
    return String(name || '').split('.').map((p) => `\`${p.replace(/`/g, '')}\``).join('.')
  }
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function sqlCastText(expr, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `CAST(${expr} AS CHAR)`
  if (String(dialect).includes('BigQuery')) return `CAST(${expr} AS STRING)`
  if (dialect === 'DuckDB SQL' || dialect === 'Snowflake SQL') return `CAST(${expr} AS VARCHAR)`
  return `CAST(${expr} AS TEXT)`
}

function sqlSubstr(expr, start1, len, dialect = 'SQLite') {
  return dialect === 'MySQL'
    ? `SUBSTRING(${expr}, ${start1}, ${len})`
    : `SUBSTR(${expr}, ${start1}, ${len})`
}

function addMonthsIso(ym, delta) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || '').trim())
  if (!m) return `Period +${delta}`
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function fitLinearOls(ys) {
  const n = ys.length
  if (n < 2) return { fitted: [...ys], predict: () => ys[n - 1] || 0 }
  let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0
  for (let i = 0; i < n; i++) {
    sumX += i
    sumY += ys[i]
    sumXX += i * i
    sumXY += i * ys[i]
  }
  const denom = n * sumXX - sumX * sumX
  const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0
  const intercept = (sumY - slope * sumX) / n
  return {
    fitted: ys.map((_, i) => slope * i + intercept),
    predict: (stepAhead) => slope * (n - 1 + stepAhead) + intercept
  }
}

function fitHoltLinear(ys, alpha = 0.5, beta = 0.25) {
  const n = ys.length
  if (n < 2) return { fitted: [...ys], predict: () => ys[n - 1] || 0 }
  let level = ys[0]
  let trend = ys[1] - ys[0]
  const fitted = [level]
  for (let i = 1; i < n; i++) {
    const prevLevel = level
    const forecastOne = level + trend
    fitted.push(forecastOne)
    level = alpha * ys[i] + (1 - alpha) * (prevLevel + trend)
    trend = beta * (level - prevLevel) + (1 - beta) * trend
  }
  return {
    fitted,
    predict: (stepAhead) => level + stepAhead * trend
  }
}

function fitMovingAvgTrend(ys, window = 3) {
  const n = ys.length
  if (n < 2) return { fitted: [...ys], predict: () => ys[n - 1] || 0 }
  const fitted = ys.map((_, i) => {
    if (i === 0) return ys[0]
    const start = Math.max(0, i - window)
    const slice = ys.slice(start, i)
    return slice.reduce((a, b) => a + b, 0) / slice.length
  })
  const recent = ys.slice(-Math.min(n, window))
  const avgLevel = recent.reduce((a, b) => a + b, 0) / recent.length
  const recentSlope = n >= 3 ? (ys[n - 1] - ys[Math.max(0, n - 3)]) / Math.min(2, n - 1) : ys[n - 1] - ys[0]
  return {
    fitted,
    predict: (stepAhead) => avgLevel + stepAhead * (recentSlope * 0.65)
  }
}

function fitSeasonalAdditive(ys, seasonLen = 12) {
  const n = ys.length
  if (n < seasonLen) return fitHoltLinear(ys)
  const trendModel = fitLinearOls(ys)
  const seasonals = new Array(seasonLen).fill(0)
  const counts = new Array(seasonLen).fill(0)
  for (let i = 0; i < n; i++) {
    const idx = i % seasonLen
    seasonals[idx] += ys[i] - trendModel.fitted[i]
    counts[idx] += 1
  }
  for (let i = 0; i < seasonLen; i++) {
    seasonals[i] = counts[i] > 0 ? seasonals[i] / counts[i] : 0
  }
  return {
    fitted: ys.map((_, i) => trendModel.fitted[i] + seasonals[i % seasonLen]),
    predict: (stepAhead) => trendModel.predict(stepAhead) + seasonals[(n - 1 + stepAhead) % seasonLen]
  }
}

function computeErrors(actual, predicted) {
  const n = Math.min(actual.length, predicted.length)
  if (n === 0) return { mae: null, rmse: null, mape: null }
  let aeSum = 0, seSum = 0, apeSum = 0, apeCnt = 0
  for (let i = 0; i < n; i++) {
    const err = actual[i] - predicted[i]
    aeSum += Math.abs(err)
    seSum += err * err
    if (Math.abs(actual[i]) > 1e-9) {
      apeSum += Math.abs(err / actual[i]) * 100
      apeCnt++
    }
  }
  return {
    mae: Number((aeSum / n).toFixed(2)),
    rmse: Number(Math.sqrt(seSum / n).toFixed(2)),
    mape: apeCnt > 0 ? Number((apeSum / apeCnt).toFixed(1)) : null
  }
}

/**
 * Run time-series forecasting with model selection (OLS Linear vs Holt Double Exponential vs Moving Avg Trend),
 * holdout backtest evaluation, and 80%/95% confidence bands.
 */
export async function computeTimeSeriesForecast({
  target,
  tableName,
  dateColumn,
  metricColumn,
  horizon = 6
}) {
  const dialect = target.dialect || 'SQLite'
  const qTbl = quoteIdent(tableName, dialect)
  const qDate = quoteIdent(dateColumn, dialect)
  const qMetric = quoteIdent(metricColumn, dialect)
  const periodExpr = sqlSubstr(sqlCastText(qDate, dialect), 1, 7, dialect)

  const rows = await executeReadOnlyForTarget(
    target,
    `SELECT ${periodExpr} AS period, ROUND(SUM(${qMetric}), 2) AS value, COUNT(*) AS records
     FROM ${qTbl}
     WHERE ${qDate} IS NOT NULL AND ${qMetric} IS NOT NULL
     GROUP BY period
     ORDER BY period ASC
     LIMIT 60`,
    [],
    60
  )

  const series = (rows || [])
    .map((r) => ({ period: String(r.period || '').trim(), value: Number(r.value) }))
    .filter((r) => r.period && Number.isFinite(r.value))

  if (series.length < 3) {
    return {
      supported: false,
      reason: `At least 3 chronological periods are required to produce a reliable forecast (found ${series.length}).`,
      tableName,
      dateColumn,
      metricColumn,
      history: series
    }
  }

  const ys = series.map((s) => s.value)
  const nonNegative = ys.every((v) => v >= 0)
  const safeHorizon = Math.max(1, Math.min(18, Number(horizon) || 6))

  const models = {
    holt_linear: { label: 'Holt Exponential Smoothing', fn: fitHoltLinear },
    linear_ols: { label: 'Linear Trend Regression', fn: fitLinearOls },
    moving_avg_trend: { label: 'Dampened Moving-Average Trend', fn: fitMovingAvgTrend },
    ...(ys.length >= 12 ? { seasonal_additive: { label: 'Seasonal Trend Decomposition', fn: fitSeasonalAdditive } } : {})
  }

  // Evaluate out-of-sample holdout backtest if n >= 5 periods
  let selectedKey = 'holt_linear'
  let backtestMetrics = null
  const modelLeaderboard = []

  if (ys.length >= 5) {
    const holdoutSize = Math.min(3, Math.max(1, Math.floor(ys.length * 0.25)))
    const trainY = ys.slice(0, ys.length - holdoutSize)
    const testY = ys.slice(ys.length - holdoutSize)

    for (const [key, def] of Object.entries(models)) {
      const m = def.fn(trainY)
      const preds = testY.map((_, idx) => m.predict(idx + 1))
      const errs = computeErrors(testY, preds)
      modelLeaderboard.push({ key, label: def.label, ...errs })
    }
    modelLeaderboard.sort((a, b) => (a.rmse ?? Infinity) - (b.rmse ?? Infinity))
    selectedKey = modelLeaderboard[0].key
    backtestMetrics = {
      available: true,
      holdoutPeriods: holdoutSize,
      mae: modelLeaderboard[0].mae,
      rmse: modelLeaderboard[0].rmse,
      mape: modelLeaderboard[0].mape
    }
  } else {
    selectedKey = 'linear_ols'
    backtestMetrics = {
      available: false,
      note: 'History < 5 periods; using in-sample Linear Trend residual fit.'
    }
  }

  const winnerModel = models[selectedKey].fn(ys)
  const inSampleErrors = computeErrors(ys, winnerModel.fitted)
  const residualSigma = Math.max(
    inSampleErrors.rmse || 0,
    (Math.max(...ys) - Math.min(...ys)) * 0.05
  )

  const timeline = series.map((pt, idx) => ({
    period: pt.period,
    actual: pt.value,
    fitted: Number(winnerModel.fitted[idx].toFixed(2)),
    forecast: null,
    lower80: null,
    upper80: null,
    lower95: null,
    upper95: null,
    isForecast: false
  }))

  const lastPeriod = series[series.length - 1].period
  const forecastPoints = []
  for (let h = 1; h <= safeHorizon; h++) {
    const rawPred = winnerModel.predict(h)
    const pred = nonNegative ? Math.max(0, rawPred) : rawPred
    const spread80 = 1.28 * residualSigma * Math.sqrt(h)
    const spread95 = 1.96 * residualSigma * Math.sqrt(h)
    const pLabel = addMonthsIso(lastPeriod, h)

    const point = {
      period: pLabel,
      actual: null,
      fitted: null,
      forecast: Number(pred.toFixed(2)),
      lower80: Number((nonNegative ? Math.max(0, pred - spread80) : pred - spread80).toFixed(2)),
      upper80: Number((pred + spread80).toFixed(2)),
      lower95: Number((nonNegative ? Math.max(0, pred - spread95) : pred - spread95).toFixed(2)),
      upper95: Number((pred + spread95).toFixed(2)),
      isForecast: true
    }
    timeline.push(point)
    forecastPoints.push(point)
  }

  const lastActual = ys[ys.length - 1]
  const nextPred = forecastPoints[0]?.forecast ?? lastActual
  const projectedTotal = Number(forecastPoints.reduce((acc, p) => acc + p.forecast, 0).toFixed(2))
  const nextDeltaPct = lastActual !== 0 ? Number((((nextPred - lastActual) / Math.abs(lastActual)) * 100).toFixed(1)) : null

  return {
    supported: true,
    tableName,
    dateColumn,
    metricColumn,
    horizon: safeHorizon,
    selectedModel: {
      key: selectedKey,
      label: models[selectedKey].label
    },
    backtest: backtestMetrics,
    inSampleFit: inSampleErrors,
    leaderboard: modelLeaderboard,
    summary: {
      historicalPeriods: series.length,
      lastActualPeriod: lastPeriod,
      lastActualValue: lastActual,
      nextPeriod: forecastPoints[0]?.period,
      nextPeriodForecast: nextPred,
      nextPeriodChangePct: nextDeltaPct,
      projectedHorizonTotal: projectedTotal
    },
    timeline
  }
}
