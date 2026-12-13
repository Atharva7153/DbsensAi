import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  TrendingUp,
  TrendingDown,
  Minus,
  Filter,
  RotateCcw,
  Download,
  FileText,
  Image as ImageIcon,
  FileSpreadsheet,
  RefreshCw,
  Calendar,
  Pin,
  Pencil,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  Database,
  AlertCircle,
  Loader2
} from 'lucide-react'
import { apiGet, apiPost, buildApiUrl, buildApiHeaders } from '../../../shared/lib/apiClient'
import { loadAnalysis } from '../../../shared/lib/analysisState'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import BusinessChartRenderer, { formatChartValue } from '../components/BusinessChartRenderer'
import { exportChartToCsv, exportChartToPng, exportExecutivePdf } from '../utils/exportUtils'

const DATE_PRESETS = [
  { value: 'all', label: 'All Dates' },
  { value: 'today', label: 'Today' },
  { value: 'last_7_days', label: 'Last 7 Days' },
  { value: 'last_30_days', label: 'Last 30 Days' },
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: 'this_quarter', label: 'This Quarter' },
  { value: 'this_year', label: 'This Year' },
  { value: 'latest_month', label: 'Latest Month in Data' },
  { value: 'custom', label: 'Custom Range' }
]

const COMPARISON_MODES = [
  { value: 'auto', label: 'Auto (MoM / YoY)' },
  { value: 'mom', label: 'Month-over-Month (MoM)' },
  { value: 'yoy', label: 'Year-over-Year (YoY)' },
  { value: 'preceding', label: 'Preceding Period' }
]

function ComparisonBadge({ cmp }) {
  if (!cmp) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-gray-500">
        <Minus className="w-3 h-3" /> No comparison data available
      </span>
    )
  }

  const toneClass =
    cmp.direction === 'up'
      ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
      : cmp.direction === 'down'
      ? 'bg-red-500/15 text-red-500 border-red-500/30'
      : 'bg-white/5 text-gray-400 border-white/10'

  const Icon = cmp.direction === 'up' ? TrendingUp : cmp.direction === 'down' ? TrendingDown : Minus

  return (
    <div className="space-y-1">
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${toneClass}`}>
        <Icon className="w-3 h-3" />
        {cmp.label}
      </span>
      {cmp.previousValue !== null && cmp.previousValue !== undefined && (
        <div className="text-[10px] text-gray-400">
          Prev: {Number(cmp.previousValue).toLocaleString('en-US', { maximumFractionDigits: 2 })}
          {cmp.absoluteChange !== null && (
            <span className="ml-1.5">
              ({cmp.absoluteChange >= 0 ? '+' : ''}
              {Number(cmp.absoluteChange).toLocaleString('en-US', { maximumFractionDigits: 2 })})
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export default function BusinessIntel() {
  const analysis = useMemo(() => loadAnalysis(), [])
  const {
    filters,
    activeConnectionId,
    activeSourceId,
    selectedSourceIds,
    setSingleActiveSource,
    catalogSources,
    updateFilters,
    toggleDimensionValue,
    setDimensionValues,
    resetFilters,
    hasActiveFilters
  } = useBusinessFilters()

  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Pinned chart editing state
  const [editingPinId, setEditingPinId] = useState(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [refreshingPinId, setRefreshingPinId] = useState(null)

  // Export state
  const [exportStatus, setExportStatus] = useState(null) // { type: 'success' | 'error', text }
  const [isExportingPdf, setIsExportingPdf] = useState(false)
  const [exportingChartId, setExportingChartId] = useState(null)
  const chartNodeRefs = useRef({}) // { [chartId]: { element, title } }

  const registerChartRef = useCallback((id, title) => (el) => {
    if (el) {
      chartNodeRefs.current[id] = { element: el, title }
    } else {
      delete chartNodeRefs.current[id]
    }
  }, [])

  const fetchDashboard = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const resp = await apiPost(
        '/api/business/dashboard/query',
        {
          tableName: filters.tableName || undefined,
          sourceId: activeSourceId || undefined,
          sourceIds: selectedSourceIds,
          connectionId: activeConnectionId || analysis.dbConfig?.connectionId || undefined,
          dbConfig: analysis.dbConfig || undefined,
          filters: {
            dateColumn: filters.dateColumn || undefined,
            preset: filters.preset || 'all',
            startDate: filters.startDate || undefined,
            endDate: filters.endDate || undefined,
            comparisonMode: filters.comparisonMode || 'auto',
            dimensions: filters.dimensions || {}
          }
        },
        { timeout: 45000 }
      )
      setDashboard(resp.data)
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to query dashboard data.')
    } finally {
      setLoading(false)
    }
  }, [filters, activeSourceId, selectedSourceIds, activeConnectionId, analysis.dbConfig])

  useEffect(() => {
    fetchDashboard()
  }, [fetchDashboard])

  // ─── Pinned Charts Actions ────────────────────────────────────────────────

  const handleRenamePin = async (pinId) => {
    if (!editingTitle.trim()) return
    try {
      const headers = buildApiHeaders()
      const resp = await fetch(buildApiUrl(`/api/business/pinned-charts/${pinId}`), {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ title: editingTitle.trim() })
      })
      if (!resp.ok) throw new Error('Rename failed')
      setEditingPinId(null)
      await fetchDashboard()
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message })
    }
  }

  const handleRefreshPin = async (pinId) => {
    setRefreshingPinId(pinId)
    try {
      await apiPost(`/api/business/pinned-charts/${pinId}/refresh`, {
        connectionId: activeConnectionId || undefined
      })
      await fetchDashboard()
    } catch (err) {
      setExportStatus({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setRefreshingPinId(null)
    }
  }

  const handleDeletePin = async (pinId) => {
    try {
      const headers = buildApiHeaders()
      const resp = await fetch(buildApiUrl(`/api/business/pinned-charts/${pinId}`), {
        method: 'DELETE',
        headers
      })
      if (!resp.ok) throw new Error('Delete failed')
      await fetchDashboard()
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message })
    }
  }

  const handleMovePin = async (index, direction) => {
    const pinned = dashboard?.pinnedCharts || []
    const targetIdx = index + direction
    if (targetIdx < 0 || targetIdx >= pinned.length) return
    const nextOrder = pinned.map((p) => p.id)
    const tmp = nextOrder[index]
    nextOrder[index] = nextOrder[targetIdx]
    nextOrder[targetIdx] = tmp

    try {
      await apiPost('/api/business/pinned-charts/reorder', { orderedIds: nextOrder })
      await fetchDashboard()
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message })
    }
  }

  // ─── Export Handlers ──────────────────────────────────────────────────────

  const handleExportCsv = async (chart) => {
    try {
      const filename = exportChartToCsv({
        title: chart.title,
        data: chart.data,
        xKey: chart.xKey,
        series: chart.series
      })
      setExportStatus({ type: 'success', text: `Exported ${filename}` })
      apiPost('/api/business/exports/log', { exportType: 'csv', targetName: filename, filters }).catch(() => {})
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message })
    }
  }

  const handleExportPng = async (chartId, title) => {
    if (exportingChartId) return
    setExportingChartId(chartId)
    try {
      const entry = chartNodeRefs.current[chartId]
      const filename = await exportChartToPng({ element: entry?.element, title })
      setExportStatus({ type: 'success', text: `Downloaded chart image ${filename}` })
      apiPost('/api/business/exports/log', { exportType: 'png', targetName: filename, filters }).catch(() => {})
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message })
    } finally {
      setExportingChartId(null)
    }
  }

  const handleExportPdf = async () => {
    if (isExportingPdf) return
    setIsExportingPdf(true)
    setExportStatus(null)
    try {
      const orderedChartNodes = []
      for (const c of dashboard?.charts || []) {
        const refEntry = chartNodeRefs.current[c.id]
        if (refEntry?.element) orderedChartNodes.push(refEntry)
      }
      for (const p of dashboard?.pinnedCharts || []) {
        const refEntry = chartNodeRefs.current[p.id]
        if (refEntry?.element) orderedChartNodes.push({ ...refEntry, title: `Pinned: ${p.title}` })
      }

      const filename = await exportExecutivePdf({
        workspaceName: 'DBSense Business Intelligence',
        datasetName: analysis.dataset || dashboard?.activeTable || 'Active Business Dataset',
        periodLabel: dashboard?.resolvedFilters?.periodLabel || 'All Available Dates',
        activeFilters: filters,
        kpis: dashboard?.kpis || [],
        chartNodes: orderedChartNodes,
        insights: analysis.insights || [],
        sourceLabel: dashboard?.source?.connectionName || dashboard?.source?.dialect || 'Workspace SQLite'
      })
      setExportStatus({ type: 'success', text: `Generated Executive PDF Report: ${filename}` })
      apiPost('/api/business/exports/log', { exportType: 'pdf', targetName: filename, filters }).catch(() => {})
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message || 'PDF generation failed.' })
    } finally {
      setIsExportingPdf(false)
    }
  }

  const schemaMeta = dashboard?.schemaMeta || { dateColumns: [], filterDimensions: [], datasetBounds: {} }
  const kpis = dashboard?.kpis || []
  const charts = dashboard?.charts || []
  const pinnedCharts = dashboard?.pinnedCharts || []

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header + Executive Export CTA */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
            <span className="text-primary font-bold uppercase tracking-wider">DBSense Business BI</span>
            {dashboard?.source?.dialect && (
              <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-gray-300 flex items-center gap-1">
                <Database className="w-3 h-3 text-sky-400" />
                {dashboard.source.sourceName || dashboard.source.connectionName || dashboard.source.dialect}
              </span>
            )}
            {catalogSources.filter((s) => s.connection_status === 'connected').length > 1 && (
              <select
                value={activeSourceId || ''}
                onChange={(e) => setSingleActiveSource(e.target.value)}
                className="bg-dark-900 border border-white/15 rounded px-2 py-0.5 text-xs text-white"
              >
                {catalogSources
                  .filter((s) => s.connection_status === 'connected')
                  .map((s) => (
                    <option key={s.sourceId} value={s.sourceId}>
                      Source: {s.sourceName} ({s.sourceType})
                    </option>
                  ))}
              </select>
            )}
            {dashboard?.lastRefreshedAt && (
              <span>• Last refreshed {new Date(dashboard.lastRefreshedAt).toLocaleTimeString()}</span>
            )}
          </div>
          <h1 className="text-3xl font-black text-white mt-1">Executive Business Intelligence</h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={fetchDashboard}
            disabled={loading}
            className="button-secondary px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button
            onClick={handleExportPdf}
            disabled={isExportingPdf || loading || (kpis.length === 0 && charts.length === 0 && pinnedCharts.length === 0)}
            className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            {isExportingPdf ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
            {isExportingPdf ? 'Building PDF...' : 'Download Executive Report (PDF)'}
          </button>
        </div>
      </div>

      {exportStatus && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs ${
            exportStatus.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-300'
          }`}
        >
          <span>{exportStatus.text}</span>
          <button onClick={() => setExportStatus(null)} className="opacity-70 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-sm">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Global Cross-Filter Bar */}
      {!dashboard?.emptyDatabase && (
        <div className="card p-4 border border-white/10 bg-dark-900/70 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wider">
              <Filter className="w-4 h-4 text-primary" /> Global Dashboard Filters
              {schemaMeta.datasetBounds?.minDate && (
                <span className="font-normal normal-case text-gray-400 ml-2">
                  (Data spans {schemaMeta.datasetBounds.minDate} to {schemaMeta.datasetBounds.maxDate})
                </span>
              )}
            </div>
            <button
              onClick={resetFilters}
              disabled={!hasActiveFilters}
              className="text-xs px-3 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10 flex items-center gap-1.5 disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset Filters
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            {/* Table selector */}
            {dashboard?.tables?.length > 1 && (
              <div>
                <label className="block text-[11px] text-gray-400 mb-1">Active Table</label>
                <select
                  value={filters.tableName || dashboard.activeTable || ''}
                  onChange={(e) => updateFilters({ tableName: e.target.value, dateColumn: null, dimensions: {} })}
                  className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
                >
                  {dashboard.tables.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name} ({t.records} rows)
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Date Column selector when date columns exist */}
            {schemaMeta.dateColumns?.length > 0 && (
              <div>
                <label className="block text-[11px] text-gray-400 mb-1 flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> Date Field
                </label>
                <select
                  value={filters.dateColumn || schemaMeta.selectedDateColumn || ''}
                  onChange={(e) => updateFilters({ dateColumn: e.target.value })}
                  className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
                >
                  {schemaMeta.dateColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Date Range Preset when a date column exists */}
            {schemaMeta.dateColumns?.length > 0 && (
              <div>
                <label className="block text-[11px] text-gray-400 mb-1">Reporting Period</label>
                <select
                  value={filters.preset || 'all'}
                  onChange={(e) => updateFilters({ preset: e.target.value })}
                  className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
                >
                  {DATE_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Comparison Mode */}
            {schemaMeta.dateColumns?.length > 0 && (
              <div>
                <label className="block text-[11px] text-gray-400 mb-1">Period Comparison</label>
                <select
                  value={filters.comparisonMode || 'auto'}
                  onChange={(e) => updateFilters({ comparisonMode: e.target.value })}
                  className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
                >
                  {COMPARISON_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Custom Date Range Pickers */}
          {schemaMeta.dateColumns?.length > 0 && filters.preset === 'custom' && (
            <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
              <div>
                <label className="text-[11px] text-gray-400 mr-2">Start Date:</label>
                <input
                  type="date"
                  value={filters.startDate || ''}
                  onChange={(e) => updateFilters({ startDate: e.target.value })}
                  className="bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="text-[11px] text-gray-400 mr-2">End Date:</label>
                <input
                  type="date"
                  value={filters.endDate || ''}
                  onChange={(e) => updateFilters({ endDate: e.target.value })}
                  className="bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                />
              </div>
            </div>
          )}

          {/* Dynamically Discovered Categorical Multi-Select Filters */}
          {schemaMeta.filterDimensions?.length > 0 && (
            <div className="pt-2 border-t border-white/10 space-y-2.5">
              {schemaMeta.filterDimensions.map((dim) => {
                const selected = filters.dimensions?.[dim.column] || []
                return (
                  <div key={dim.column} className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-[11px] font-semibold text-gray-400 mr-1.5 min-w-[90px]">
                      {dim.label}:
                    </span>
                    <button
                      onClick={() => setDimensionValues(dim.column, [])}
                      className={`px-2.5 py-1 rounded-full border transition-all text-[11px] ${
                        selected.length === 0
                          ? 'bg-primary/20 border-primary/50 text-white font-semibold'
                          : 'bg-dark-800/40 border-white/10 text-gray-400 hover:text-white'
                      }`}
                    >
                      All
                    </button>
                    {dim.values.slice(0, 14).map((val) => {
                      const active = selected.includes(val)
                      return (
                        <button
                          key={val}
                          onClick={() => toggleDimensionValue(dim.column, val)}
                          className={`px-2.5 py-1 rounded-full border transition-all text-[11px] ${
                            active
                              ? 'bg-primary text-white border-primary font-semibold'
                              : 'bg-dark-800/40 border-white/10 text-gray-300 hover:border-white/30'
                          }`}
                        >
                          {val}
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Empty DB State */}
      {!loading && dashboard?.emptyDatabase && (
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-4">
          <Database className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-xl font-bold text-white">No Business Dataset Active in Workspace</h2>
          <p className="text-sm text-gray-400 max-w-lg mx-auto">
            Upload Excel, CSV, JSON, SQL, SQLite, or Parquet files, or connect PostgreSQL, MySQL, Snowflake, BigQuery, or DuckDB from the Main Page to power BI charts and KPIs.
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <Link to="/" className="button-primary px-5 py-2.5 text-sm font-bold">
              Go to Main Page (Data Sources)
            </Link>
          </div>
        </div>
      )}

      {/* KPI Cards Grid with MoM / YoY Badges */}
      {loading && kpis.length === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="card p-5 h-36 animate-pulse bg-dark-900/70 border border-white/10" />
          ))}
        </div>
      ) : (
        kpis.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {kpis.map((kpi) => (
              <div key={kpi.id} className="card p-5 border border-white/10 bg-dark-900/70 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-gray-400">{kpi.label}</div>
                  <div className="text-2xl lg:text-3xl font-black text-white mt-1.5">
                    {formatChartValue(kpi.value, kpi.format)}
                  </div>
                </div>

                {kpi.primaryComparison ? (
                  <ComparisonBadge cmp={kpi.primaryComparison} />
                ) : (
                  <div className="space-y-1.5">
                    {kpi.momComparison && <ComparisonBadge cmp={kpi.momComparison} />}
                    {kpi.yoyComparison && <ComparisonBadge cmp={kpi.yoyComparison} />}
                    {!kpi.momComparison && !kpi.yoyComparison && (
                      <span className="text-[11px] text-gray-500">No date comparison available</span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      )}

      {/* Filtered BI Charts Grid */}
      {charts.length > 0 && (
        <div className="space-y-4">
          <h2 className="text-lg font-bold text-white">Interactive Cross-Filtered Analytics</h2>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {charts.map((chart) => (
              <div
                key={chart.id}
                ref={registerChartRef(chart.id, chart.title)}
                className="card p-5 border border-white/10 bg-dark-900/70 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-white">{chart.title}</h3>
                    <p className="text-[11px] text-gray-400">
                      {dashboard?.resolvedFilters?.periodLabel || 'Filtered Database View'} • {chart.data?.length || 0} groups
                    </p>
                  </div>

                  {/* Per-Chart Export Menu (excluded from PNG screenshot via data-export-ignore) */}
                  <div data-export-ignore="true" className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleExportPng(chart.id, chart.title)}
                      disabled={exportingChartId === chart.id || !chart.data?.length}
                      title="Download PNG"
                      className="px-2 py-1 rounded bg-white/5 hover:bg-white/15 border border-white/10 text-[11px] text-gray-300 flex items-center gap-1 disabled:opacity-40"
                    >
                      <ImageIcon className="w-3 h-3" /> PNG
                    </button>
                    <button
                      onClick={() => handleExportCsv(chart)}
                      disabled={!chart.data?.length}
                      title="Download CSV"
                      className="px-2 py-1 rounded bg-white/5 hover:bg-white/15 border border-white/10 text-[11px] text-gray-300 flex items-center gap-1 disabled:opacity-40"
                    >
                      <FileSpreadsheet className="w-3 h-3" /> CSV
                    </button>
                  </div>
                </div>

                <BusinessChartRenderer chart={chart} height={270} loading={loading} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pinned Copilot Visualizations Section */}
      <div className="space-y-4 pt-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Pin className="w-4 h-4 text-primary" /> Pinned Copilot Visualizations ({pinnedCharts.length})
            </h2>
            <p className="text-xs text-gray-400">
              Charts pinned from AI Data Assistant persist across refreshes and sessions.
            </p>
          </div>
          <Link to="/rag-knowledge" className="button-secondary px-3 py-1.5 text-xs font-semibold">
            + Ask Copilot &amp; Pin
          </Link>
        </div>

        {pinnedCharts.length === 0 ? (
          <div className="card p-6 border border-dashed border-white/15 bg-dark-900/50 text-center text-xs text-gray-400">
            No pinned charts yet. Ask a visual question in{' '}
            <Link to="/rag-knowledge" className="text-primary underline">
              AI Data Assistant
            </Link>{' '}
            and click <strong>Pin to Dashboard</strong>.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {pinnedCharts.map((pin, idx) => (
              <div
                key={pin.id}
                ref={registerChartRef(pin.id, pin.title)}
                className="card p-5 border border-primary/25 bg-dark-900/70 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    {editingPinId === pin.id ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          className="bg-dark-800/80 border border-primary/50 rounded px-2 py-1 text-xs text-white w-full"
                        />
                        <button onClick={() => handleRenamePin(pin.id)} className="p-1 text-emerald-400 hover:bg-white/10 rounded">
                          <Check className="w-4 h-4" />
                        </button>
                        <button onClick={() => setEditingPinId(null)} className="p-1 text-gray-400 hover:bg-white/10 rounded">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <h3 className="text-sm font-bold text-white truncate">{pin.title}</h3>
                        <p className="text-[11px] text-gray-400">
                          Pinned {pin.chartType} chart
                          {pin.filtersApplied ? ' • Global filters applied' : ''}
                        </p>
                      </>
                    )}
                  </div>

                  {/* Management & Export Controls */}
                  <div data-export-ignore="true" className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => handleMovePin(idx, -1)}
                      disabled={idx === 0}
                      title="Move earlier"
                      className="p-1 rounded bg-white/5 hover:bg-white/15 text-gray-300 disabled:opacity-30"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleMovePin(idx, 1)}
                      disabled={idx === pinnedCharts.length - 1}
                      title="Move later"
                      className="p-1 rounded bg-white/5 hover:bg-white/15 text-gray-300 disabled:opacity-30"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleRefreshPin(pin.id)}
                      disabled={refreshingPinId === pin.id}
                      title="Refresh chart from database"
                      className="p-1 rounded bg-white/5 hover:bg-white/15 text-gray-300"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingPinId === pin.id ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      onClick={() => {
                        setEditingPinId(pin.id)
                        setEditingTitle(pin.title)
                      }}
                      title="Rename chart"
                      className="p-1 rounded bg-white/5 hover:bg-white/15 text-gray-300"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleExportPng(pin.id, pin.title)}
                      title="Download PNG"
                      className="px-1.5 py-1 rounded bg-white/5 hover:bg-white/15 text-[10px] text-gray-300"
                    >
                      PNG
                    </button>
                    <button
                      onClick={() => handleExportCsv(pin)}
                      title="Download CSV"
                      className="px-1.5 py-1 rounded bg-white/5 hover:bg-white/15 text-[10px] text-gray-300"
                    >
                      CSV
                    </button>
                    <button
                      onClick={() => handleDeletePin(pin.id)}
                      title="Remove pinned chart"
                      className="p-1 rounded bg-white/5 hover:bg-red-500/20 text-gray-400 hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <BusinessChartRenderer chart={pin} height={260} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
