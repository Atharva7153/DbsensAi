import React, { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  TrendingUp,
  BarChart3,
  Sliders,
  Users,
  Database,
  RefreshCw,
  AlertTriangle,
  Activity,
  Award
} from 'lucide-react'
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  BarChart,
  Bar,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  ZAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Cell
} from 'recharts'
import { apiPost } from '../../../shared/lib/apiClient'
import { useBusinessFilters } from '../context/BusinessFilterContext'

const CLUSTER_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ec4899', '#0ea5e9', '#8b5cf6', '#ef4444', '#14b8a6']

const SUB_TABS = [
  { id: 'forecast', label: 'Predictive Forecasting', icon: TrendingUp },
  { id: 'eda', label: 'Statistical EDA & Correlations', icon: BarChart3 },
  { id: 'drivers', label: 'Target Driver Analysis', icon: Sliders },
  { id: 'cluster', label: 'K-Means Segmentation', icon: Users }
]

function formatNum(val, decimals = 2) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—'
  return Number(val).toLocaleString('en-US', { maximumFractionDigits: decimals })
}

function getCorrelationColor(val) {
  if (val === null || val === undefined) return 'bg-dark-800/40 text-gray-400'
  const abs = Math.abs(val)
  if (val > 0) {
    if (abs >= 0.75) return 'bg-emerald-500/35 text-emerald-300 font-bold'
    if (abs >= 0.4) return 'bg-emerald-500/20 text-emerald-400'
    return 'bg-emerald-500/10 text-gray-300'
  }
  if (val < 0) {
    if (abs >= 0.75) return 'bg-rose-500/35 text-rose-300 font-bold'
    if (abs >= 0.4) return 'bg-rose-500/20 text-rose-400'
    return 'bg-rose-500/10 text-gray-300'
  }
  return 'bg-dark-800/40 text-gray-400'
}

export default function BusinessAnalytics() {
  const { activeSourceId, catalogSources, refreshCatalog } = useBusinessFilters()
  const [activeTab, setActiveTab] = useState('forecast')

  const connectedSources = useMemo(
    () => catalogSources.filter((s) => s.connection_status === 'connected'),
    [catalogSources]
  )
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const activeSource = useMemo(
    () => connectedSources.find((s) => s.sourceId === (selectedSourceId || activeSourceId)) || connectedSources[0] || null,
    [connectedSources, selectedSourceId, activeSourceId]
  )

  const tablesList = useMemo(() => {
    const prof = activeSource?.profiling_summary?.tables || []
    if (prof.length > 0) return prof.map((t) => t.tableName)
    const meta = activeSource?.schema_metadata?.tables || []
    return meta.map((t) => t.name)
  }, [activeSource])

  const [tableName, setTableName] = useState('')

  // Forecast state
  const [dateColumn, setDateColumn] = useState('')
  const [metricColumn, setMetricColumn] = useState('')
  const [horizon, setHorizon] = useState(6)
  const [forecastData, setForecastData] = useState(null)
  const [forecastLoading, setForecastLoading] = useState(false)
  const [forecastError, setForecastError] = useState(null)

  // EDA & Correlation state
  const [edaData, setEdaData] = useState(null)
  const [edaLoading, setEdaLoading] = useState(false)
  const [edaError, setEdaError] = useState(null)
  const [corrMethod, setCorrMethod] = useState('pearson')

  // Drivers state
  const [targetColumn, setTargetColumn] = useState('')
  const [driversData, setDriversData] = useState(null)
  const [driversLoading, setDriversLoading] = useState(false)
  const [driversError, setDriversError] = useState(null)

  // Clustering state
  const [selectedFeatures, setSelectedFeatures] = useState([])
  const [clusterK, setClusterK] = useState(3)
  const [clusterData, setClusterData] = useState(null)
  const [clusterLoading, setClusterLoading] = useState(false)
  const [clusterError, setClusterError] = useState(null)

  useEffect(() => {
    refreshCatalog()
  }, [refreshCatalog])

  useEffect(() => {
    if (activeSource && !selectedSourceId) {
      setSelectedSourceId(activeSource.sourceId)
    }
  }, [activeSource, selectedSourceId])

  useEffect(() => {
    if (tablesList.length > 0 && (!tableName || !tablesList.includes(tableName))) {
      const preferred =
        tablesList.find((t) => /order|sale|revenue|fact|transaction/i.test(t)) || tablesList[0]
      setTableName(preferred)
    }
  }, [tablesList, tableName])

  const loadForecast = async (opts = {}) => {
    if (!activeSource) return
    setForecastLoading(true)
    setForecastError(null)
    try {
      const res = await apiPost('/api/business/analytics/forecast', {
        sourceId: activeSource.sourceId,
        tableName: opts.tableName ?? tableName,
        dateColumn: opts.dateColumn ?? (dateColumn || undefined),
        metricColumn: opts.metricColumn ?? (metricColumn || undefined),
        horizon: opts.horizon ?? horizon
      })
      if (res.data?.error) {
        setForecastError(res.data.error)
      } else {
        setForecastData(res.data)
        if (res.data.dateColumn) setDateColumn(res.data.dateColumn)
        if (res.data.metricColumn) setMetricColumn(res.data.metricColumn)
        if (res.data.activeTable && !tableName) setTableName(res.data.activeTable)
      }
    } catch (err) {
      setForecastError(err.response?.data?.error || err.message || 'Forecast failed')
    } finally {
      setForecastLoading(false)
    }
  }

  const loadEda = async (tblOverride) => {
    if (!activeSource) return
    setEdaLoading(true)
    setEdaError(null)
    try {
      const res = await apiPost('/api/business/analytics/eda', {
        sourceId: activeSource.sourceId,
        tableName: tblOverride ?? tableName
      })
      if (res.data?.error) {
        setEdaError(res.data.error)
      } else {
        setEdaData(res.data)
        const numCols = res.data?.profile?.numericColumns || []
        if (numCols.length >= 2 && selectedFeatures.length === 0) {
          setSelectedFeatures(numCols.slice(0, 3))
        }
        if (!targetColumn && (numCols[0] || res.data?.profile?.columns?.[0]?.name)) {
          setTargetColumn(numCols[0] || res.data.profile.columns[0].name)
        }
      }
    } catch (err) {
      setEdaError(err.response?.data?.error || err.message || 'Statistical EDA failed')
    } finally {
      setEdaLoading(false)
    }
  }

  const loadDrivers = async (tgtOverride) => {
    if (!activeSource) return
    setDriversLoading(true)
    setDriversError(null)
    try {
      const res = await apiPost('/api/business/analytics/drivers', {
        sourceId: activeSource.sourceId,
        tableName,
        targetColumn: tgtOverride ?? (targetColumn || undefined)
      })
      if (res.data?.error) {
        setDriversError(res.data.error)
      } else {
        setDriversData(res.data)
        if (res.data.targetColumn) setTargetColumn(res.data.targetColumn)
      }
    } catch (err) {
      setDriversError(err.response?.data?.error || err.message || 'Driver analysis failed')
    } finally {
      setDriversLoading(false)
    }
  }

  const runClustering = async () => {
    if (!activeSource) return
    setClusterLoading(true)
    setClusterError(null)
    try {
      const res = await apiPost('/api/business/analytics/cluster', {
        sourceId: activeSource.sourceId,
        tableName,
        features: selectedFeatures.length >= 2 ? selectedFeatures : undefined,
        k: clusterK
      })
      if (res.data?.error) {
        setClusterError(res.data.error)
      } else {
        setClusterData(res.data)
      }
    } catch (err) {
      setClusterError(err.response?.data?.error || err.message || 'Clustering failed')
    } finally {
      setClusterLoading(false)
    }
  }

  // Trigger active tab computation when source or table changes
  useEffect(() => {
    if (!activeSource || !tableName) return
    if (activeTab === 'forecast') loadForecast({ tableName, dateColumn: '', metricColumn: '' })
    else if (activeTab === 'eda') loadEda(tableName)
    else if (activeTab === 'drivers') loadDrivers()
    else if (activeTab === 'cluster') {
      if (!edaData || edaData.activeTable !== tableName) loadEda(tableName)
    }
  }, [activeSource?.sourceId, tableName, activeTab])

  if (!activeSource) {
    return (
      <div className="p-6 lg:p-8 max-w-6xl mx-auto">
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-4">
          <Database className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-xl font-bold text-white">No Registered Dataset in Active Source Registry</h2>
          <p className="text-sm text-gray-400">
            Upload files or connect a database/warehouse on the Main Page first to run Forecasting, Statistical EDA, and Segmentation.
          </p>
          <Link to="/" className="button-primary inline-flex px-5 py-2.5 text-xs font-bold">
            Return to Main Page (Data Management)
          </Link>
        </div>
      </div>
    )
  }

  const edaProfile = edaData?.profile
  const corrMatrix = edaProfile?.correlations?.[corrMethod] || []
  const corrCols = edaProfile?.correlations?.columns || []
  const allColumns = edaProfile?.columns || activeSource?.profiling_summary?.tables?.find((t) => t.tableName === tableName)?.columns || []
  const numericColumns = edaProfile?.numericColumns || allColumns.filter((c) => c.semanticType === 'numeric').map((c) => c.name)

  const toggleFeature = (feat) => {
    setSelectedFeatures((prev) =>
      prev.includes(feat) ? prev.filter((f) => f !== feat) : [...prev, feat].slice(0, 6)
    )
  }

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            Unified Statistical &amp; Predictive Engine
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Data Analytics &amp; Forecasting</h1>
          <p className="text-sm text-gray-400 mt-1">
            Source-agnostic SQL push-down forecasting, Pearson/Spearman correlations, target drivers, and K-Means clustering across Excel, CSV, SQL, DuckDB, Snowflake &amp; BigQuery.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {connectedSources.length > 1 && (
            <select
              value={activeSource.sourceId}
              onChange={(e) => {
                setSelectedSourceId(e.target.value)
                setTableName('')
              }}
              className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
              aria-label="Select Source"
            >
              {connectedSources.map((s) => (
                <option key={s.sourceId} value={s.sourceId}>
                  {s.sourceName} ({s.sourceType})
                </option>
              ))}
            </select>
          )}
          <select
            value={tableName}
            onChange={(e) => setTableName(e.target.value)}
            className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
            aria-label="Select Table"
          >
            {tablesList.map((tbl) => (
              <option key={tbl} value={tbl}>
                Table: {tbl}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
        {SUB_TABS.map((tab) => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-all ${
                active
                  ? 'bg-primary text-white shadow-sm'
                  : 'bg-dark-800/60 text-gray-300 hover:bg-dark-800 border border-white/10'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* TAB 1: PREDICTIVE FORECASTING */}
      {activeTab === 'forecast' && (
        <div className="space-y-6">
          <div className="card p-5 border border-white/10 bg-dark-900/70 flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-[11px] font-semibold uppercase text-gray-400 mb-1">Date Column</label>
              <select
                value={dateColumn}
                onChange={(e) => setDateColumn(e.target.value)}
                className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
              >
                {(forecastData?.availableDateColumns || []).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-gray-400 mb-1">Target Metric</label>
              <select
                value={metricColumn}
                onChange={(e) => setMetricColumn(e.target.value)}
                className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
              >
                {(forecastData?.availableMetricColumns || []).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-gray-400 mb-1">Forecast Horizon</label>
              <select
                value={horizon}
                onChange={(e) => setHorizon(Number(e.target.value))}
                className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value={3}>3 Months</option>
                <option value={6}>6 Months</option>
                <option value={12}>12 Months</option>
              </select>
            </div>
            <button
              onClick={() => loadForecast()}
              disabled={forecastLoading}
              className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-2"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${forecastLoading ? 'animate-spin' : ''}`} />
              {forecastLoading ? 'Forecasting...' : 'Run Backtest & Forecast'}
            </button>
          </div>

          {forecastError && (
            <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {forecastError}
            </div>
          )}

          {forecastData && !forecastData.supported && (
            <div className="card p-6 border border-amber-500/30 bg-dark-900/70 text-xs text-amber-400 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {forecastData.message || 'Not enough monthly time-series observations to fit a statistical forecast.'}
            </div>
          )}

          {forecastData?.supported && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="card p-4 border border-primary/30 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">Best Backtest Model</div>
                  <div className="text-lg font-black text-white mt-1 flex items-center gap-1.5">
                    <Award className="w-4 h-4 text-primary" />
                    {forecastData.selectedModel?.label}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-1">
                    {forecastData.summary?.historicalPeriods} historical periods{forecastData.dialect ? ` (${forecastData.dialect})` : ''}
                  </div>
                </div>
                <div className="card p-4 border border-white/10 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">Latest Actual ({metricColumn})</div>
                  <div className="text-2xl font-black text-white mt-1">
                    {formatNum(forecastData.summary?.lastActualValue)}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-1">
                    Last Period: {forecastData.summary?.lastActualPeriod || '—'}
                  </div>
                </div>
                <div className="card p-4 border border-white/10 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">Next Period Projected</div>
                  <div className="text-2xl font-black text-emerald-400 mt-1">
                    {formatNum(forecastData.summary?.nextPeriodForecast)}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-1">
                    Projected Change:{' '}
                    <span className={Number(forecastData.summary?.nextPeriodChangePct) >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {forecastData.summary?.nextPeriodChangePct !== null && forecastData.summary?.nextPeriodChangePct !== undefined
                        ? `${forecastData.summary.nextPeriodChangePct > 0 ? '+' : ''}${forecastData.summary.nextPeriodChangePct}%`
                        : '—'}
                    </span>
                  </div>
                </div>
                <div className="card p-4 border border-white/10 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">
                    {forecastData.backtest?.available ? 'Holdout Accuracy (RMSE / MAPE)' : 'In-Sample Fit (RMSE)'}
                  </div>
                  <div className="text-2xl font-black text-white mt-1">
                    {formatNum(forecastData.backtest?.rmse ?? forecastData.inSampleFit?.rmse)}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-1">
                    MAE: {formatNum(forecastData.backtest?.mae ?? forecastData.inSampleFit?.mae)} • MAPE:{' '}
                    {forecastData.backtest?.mape ?? forecastData.inSampleFit?.mape ?? '—'}%
                  </div>
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-white">
                    Actual vs Fitted &amp; {horizon}-Month Statistical Forecast ({metricColumn} by {dateColumn})
                  </h2>
                  <span className="text-[11px] text-gray-400">Shaded/dashed lines indicate 95% confidence bounds</span>
                </div>
                <div className="h-80 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={forecastData.timeline} margin={{ top: 10, right: 20, bottom: 10, left: 10 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                      <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} tickFormatter={(v) => formatNum(v, 0)} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', borderRadius: 8, fontSize: 12 }}
                        formatter={(value, name) => [formatNum(value), name]}
                      />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line type="monotone" dataKey="actual" name="Actual" stroke="#10b981" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} />
                      <Line type="monotone" dataKey="fitted" name="Model Fit" stroke="#60a5fa" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
                      <Line type="monotone" dataKey="forecast" name="Forecast" stroke="#f59e0b" strokeWidth={2.5} dot={{ r: 4 }} connectNulls />
                      <Line type="monotone" dataKey="upper95" name="95% CI Upper" stroke="#fbbf24" strokeWidth={1} strokeDasharray="2 3" dot={false} />
                      <Line type="monotone" dataKey="lower95" name="95% CI Lower" stroke="#fbbf24" strokeWidth={1} strokeDasharray="2 3" dot={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {Array.isArray(forecastData.leaderboard) && forecastData.leaderboard.length > 0 && (
                <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                  <h3 className="text-sm font-bold text-white">Model Comparison Leaderboard (Holdout Backtest)</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="text-gray-400 border-b border-white/10">
                          <th className="py-2 pr-4">Model</th>
                          <th className="py-2 pr-4">MAE</th>
                          <th className="py-2 pr-4">RMSE</th>
                          <th className="py-2 pr-4">MAPE %</th>
                          <th className="py-2 pr-4">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono text-gray-200">
                        {forecastData.leaderboard.map((m) => (
                          <tr key={m.key}>
                            <td className="py-2 pr-4 font-sans font-semibold text-white">{m.label}</td>
                            <td className="py-2 pr-4">{formatNum(m.mae)}</td>
                            <td className="py-2 pr-4">{formatNum(m.rmse)}</td>
                            <td className="py-2 pr-4">{m.mape !== null ? `${m.mape}%` : '—'}</td>
                            <td className="py-2 pr-4 font-sans">
                              {m.key === forecastData.selectedModel?.key ? (
                                <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px] font-bold uppercase">
                                  Selected
                                </span>
                              ) : (
                                <span className="text-gray-400 text-[11px]">Evaluated</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: STATISTICAL EDA & CORRELATIONS */}
      {activeTab === 'eda' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="text-xs text-gray-400">
              {edaProfile
                ? `Sampled ${edaProfile.sampledRows.toLocaleString()} rows • ${edaProfile.columns.length} columns • ${edaProfile.duplicateCount} duplicates detected`
                : 'Computing deep statistical profile...'}
            </div>
            <button
              onClick={() => loadEda(tableName)}
              disabled={edaLoading}
              className="button-secondary px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${edaLoading ? 'animate-spin' : ''}`} />
              {edaLoading ? 'Profiling...' : 'Recompute Statistics'}
            </button>
          </div>

          {edaError && (
            <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 text-xs">{edaError}</div>
          )}

          {edaProfile && (
            <>
              {/* Summary Quantiles & Moments */}
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-primary" /> Deep Column Statistics (Quantiles, Skewness, Kurtosis &amp; Outliers)
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="text-gray-400 border-b border-white/10">
                        <th className="py-2 pr-3">Column</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Null %</th>
                        <th className="py-2 pr-3">Distinct</th>
                        <th className="py-2 pr-3">Mean / Mode</th>
                        <th className="py-2 pr-3">Std</th>
                        <th className="py-2 pr-3">Min → Median → Max</th>
                        <th className="py-2 pr-3">Skew / Kurt</th>
                        <th className="py-2 pr-3">IQR Outliers</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 font-mono text-gray-200">
                      {edaProfile.columns.map((c) => (
                        <tr key={c.name}>
                          <td className="py-2 pr-3 font-sans font-bold text-white">{c.name}</td>
                          <td className="py-2 pr-3 text-sky-400">{c.semanticType}</td>
                          <td className="py-2 pr-3">{c.missingPct}%</td>
                          <td className="py-2 pr-3">{c.distinctCount}</td>
                          <td className="py-2 pr-3">
                            {c.stats ? formatNum(c.stats.mean) : c.topValues?.[0]?.value ?? '—'}
                          </td>
                          <td className="py-2 pr-3">{c.stats ? formatNum(c.stats.std) : '—'}</td>
                          <td className="py-2 pr-3">
                            {c.stats
                              ? `${formatNum(c.stats.min)} → ${formatNum(c.stats.median)} → ${formatNum(c.stats.max)}`
                              : '—'}
                          </td>
                          <td className="py-2 pr-3">
                            {c.stats ? `${c.stats.skewness} / ${c.stats.kurtosis}` : '—'}
                          </td>
                          <td className="py-2 pr-3">
                            {c.stats ? (
                              <span className={c.stats.iqrOutliersCount > 0 ? 'text-amber-400 font-bold' : 'text-emerald-400'}>
                                {c.stats.iqrOutliersCount}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Correlation Matrix */}
              {corrCols.length >= 2 && (
                <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-sm font-bold text-white">Correlation Matrix ({corrMethod === 'pearson' ? 'Pearson r' : 'Spearman ρ'})</h2>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setCorrMethod('pearson')}
                        className={`px-3 py-1 rounded text-xs font-bold ${corrMethod === 'pearson' ? 'bg-primary text-white' : 'bg-dark-800 text-gray-300'}`}
                      >
                        Pearson
                      </button>
                      <button
                        onClick={() => setCorrMethod('spearman')}
                        className={`px-3 py-1 rounded text-xs font-bold ${corrMethod === 'spearman' ? 'bg-primary text-white' : 'bg-dark-800 text-gray-300'}`}
                      >
                        Spearman
                      </button>
                    </div>
                  </div>

                  {edaProfile.correlations?.multicollinearityAlerts?.length > 0 && (
                    <div className="p-3 rounded-lg bg-amber-500/15 border border-amber-500/30 text-xs text-amber-300 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        High Multicollinearity Detected:{' '}
                        {edaProfile.correlations.multicollinearityAlerts
                          .map((a) => `${a.colA || a.featureA} ↔ ${a.colB || a.featureB} (r=${a.pearson})`)
                          .join(', ')}
                      </span>
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full text-center text-xs border-collapse font-mono">
                      <thead>
                        <tr className="border-b border-white/10 text-gray-400">
                          <th className="py-2 pr-3 text-left font-sans">Feature</th>
                          {corrCols.map((c) => (
                            <th key={c} className="py-2 px-2">{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {corrCols.map((rowFeat) => (
                          <tr key={rowFeat} className="border-b border-white/5">
                            <td className="py-2 pr-3 text-left font-sans font-bold text-white">{rowFeat}</td>
                            {corrCols.map((col) => {
                              const val = rowFeat === col ? 1 : corrMatrix?.[rowFeat]?.[col]
                              return (
                                <td key={col} className={`py-2 px-2 rounded-sm ${getCorrelationColor(val)}`}>
                                  {val !== null && val !== undefined ? Number(val).toFixed(2) : '—'}
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {edaProfile.correlations?.topPairs?.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
                      {edaProfile.correlations.topPairs.slice(0, 6).map((p, idx) => (
                        <div key={idx} className="p-3 rounded-lg bg-dark-800/60 border border-white/10 text-xs flex items-center justify-between">
                          <span className="font-semibold text-white">{p.colA || p.featureA} ↔ {p.colB || p.featureB}</span>
                          <span className="font-mono text-primary font-bold">r={p.pearson} | ρ={p.spearman}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 3: TARGET DRIVER ANALYSIS */}
      {activeTab === 'drivers' && (
        <div className="space-y-6">
          <div className="card p-5 border border-white/10 bg-dark-900/70 flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-[11px] font-semibold uppercase text-gray-400 mb-1">Target Column</label>
              <select
                value={targetColumn}
                onChange={(e) => setTargetColumn(e.target.value)}
                className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
              >
                {allColumns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name} ({c.semanticType})
                  </option>
                ))}
              </select>
            </div>
            <button
              onClick={() => loadDrivers(targetColumn)}
              disabled={driversLoading}
              className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-2"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${driversLoading ? 'animate-spin' : ''}`} />
              {driversLoading ? 'Analyzing Drivers...' : 'Analyze Univariate & Drivers'}
            </button>
          </div>

          {driversError && (
            <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 text-xs">{driversError}</div>
          )}

          {driversData && (
            <>
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">
                  {driversData.univariate?.title || `Univariate Distribution: ${driversData.targetColumn}`}
                </h2>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={driversData.univariate?.data || []}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                      <XAxis dataKey={driversData.univariate?.xKey || 'bin'} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <Tooltip contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', fontSize: 12 }} />
                      <Bar dataKey="count" name="Rows" fill="#6366f1" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {(driversData.bivariate || []).map((drv) => (
                  <div key={drv.feature} className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                    <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                      {drv.title || `${drv.feature} → ${driversData.targetColumn}`}
                    </h3>
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        {drv.kind === 'scatter' ? (
                          <ScatterChart>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                            <XAxis type="number" dataKey="x" name={drv.feature} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                            <YAxis type="number" dataKey="y" name={driversData.targetColumn} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                            <Tooltip cursor={{ strokeDasharray: '3 3' }} contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', fontSize: 12 }} />
                            <Scatter data={drv.points || []} fill="#10b981" />
                          </ScatterChart>
                        ) : (
                          <BarChart data={drv.data || []}>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                            <XAxis dataKey={drv.xKey || 'group'} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                            <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} />
                            <Tooltip contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', fontSize: 12 }} />
                            <Bar dataKey={drv.yKey || 'avg_target'} name={`Avg ${driversData.targetColumn}`} fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        )}
                      </ResponsiveContainer>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: K-MEANS SEGMENTATION */}
      {activeTab === 'cluster' && (
        <div className="space-y-6">
          <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-bold text-white">Select Numeric Features (2 to 6)</div>
                <div className="flex flex-wrap gap-2 mt-2">
                  {numericColumns.map((col) => {
                    const active = selectedFeatures.includes(col)
                    return (
                      <button
                        key={col}
                        type="button"
                        onClick={() => toggleFeature(col)}
                        className={`px-3 py-1 rounded-full text-xs font-semibold border transition ${
                          active
                            ? 'bg-primary text-white border-primary'
                            : 'bg-dark-800 text-gray-300 border-white/10 hover:bg-dark-700'
                        }`}
                      >
                        {col}
                      </button>
                    )
                  })}
                  {numericColumns.length < 2 && (
                    <span className="text-xs text-gray-400">Need at least 2 numeric columns in {tableName}.</span>
                  )}
                </div>
              </div>
              <div className="flex items-end gap-3">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-gray-400 mb-1">Clusters (K)</label>
                  <select
                    value={clusterK}
                    onChange={(e) => setClusterK(Number(e.target.value))}
                    className="bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    {[2, 3, 4, 5, 6, 7, 8].map((val) => (
                      <option key={val} value={val}>K = {val}</option>
                    ))}
                  </select>
                </div>
                <button
                  onClick={runClustering}
                  disabled={clusterLoading || numericColumns.length < 2}
                  className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-2"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${clusterLoading ? 'animate-spin' : ''}`} />
                  {clusterLoading ? 'Clustering...' : 'Run K-Means Segmentation'}
                </button>
              </div>
            </div>
          </div>

          {clusterError && (
            <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 text-xs">{clusterError}</div>
          )}

          {clusterData && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="card p-4 border border-primary/30 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">Silhouette Quality Score</div>
                  <div className="text-2xl font-black text-white mt-1">{clusterData.silhouetteScore}</div>
                  <div className="text-[11px] text-gray-400 mt-1">Z-score standardized Euclidean K-Means</div>
                </div>
                <div className="card p-4 border border-white/10 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">Segmented Observations</div>
                  <div className="text-2xl font-black text-white mt-1">{clusterData.totalPoints}</div>
                  <div className="text-[11px] text-gray-400 mt-1">Across {clusterData.k} segments</div>
                </div>
                <div className="card p-4 border border-white/10 bg-dark-900/70">
                  <div className="text-[11px] uppercase text-gray-400 font-semibold">Axes Visualized</div>
                  <div className="text-sm font-bold text-white mt-2">
                    {clusterData.xAxis} vs {clusterData.yAxis}
                  </div>
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">2D Segment Scatter Visualization</h2>
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                      <XAxis type="number" dataKey="x" name={clusterData.xAxis} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis type="number" dataKey="y" name={clusterData.yAxis} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <ZAxis range={[45, 45]} />
                      <Tooltip cursor={{ strokeDasharray: '3 3' }} contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', fontSize: 12 }} />
                      <Scatter data={clusterData.points || []} name="Segments">
                        {(clusterData.points || []).map((pt, idx) => (
                          <Cell key={idx} fill={CLUSTER_COLORS[pt.cluster % CLUSTER_COLORS.length]} />
                        ))}
                      </Scatter>
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {(clusterData.profiles || []).map((prof) => (
                  <div key={prof.clusterId} className="card p-4 border border-white/10 bg-dark-900/70 space-y-2">
                    <div className="flex items-center justify-between">
                      <span
                        className="px-2.5 py-0.5 rounded-full text-xs font-bold text-white"
                        style={{ backgroundColor: CLUSTER_COLORS[prof.clusterId % CLUSTER_COLORS.length] }}
                      >
                        {prof.name}
                      </span>
                      <span className="text-xs font-mono text-gray-300">
                        {prof.size} rows ({prof.pct}%)
                      </span>
                    </div>
                    <div className="space-y-1 pt-1">
                      {Object.entries(prof.featureMeans || {}).map(([feat, val]) => (
                        <div key={feat} className="flex items-center justify-between text-xs border-b border-white/5 py-1">
                          <span className="text-gray-400">{feat}</span>
                          <span className="font-mono text-white font-semibold">{formatNum(val)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
