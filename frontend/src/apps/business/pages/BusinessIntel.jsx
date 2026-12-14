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
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  Database,
  AlertCircle,
  Loader2,
  Sparkles,
  PlusCircle,
  PinOff,
  Bell,
  Send
} from 'lucide-react'
import { apiGet, apiPost, buildApiUrl, buildApiHeaders } from '../../../shared/lib/apiClient'
import { businessPatch } from '../utils/businessApi'
import { loadAnalysis, saveAnalysis } from '../../../shared/lib/analysisState'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import BusinessChartRenderer, { formatChartValue } from '../components/BusinessChartRenderer'
import KpiPackSelector from '../components/KpiPackSelector'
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

function computeDynamicKpisFromLoaded(analysis, activeCatalogSource) {
  const precomputed = analysis?.customData?.dynamicKpis
  if (Array.isArray(precomputed) && precomputed.length > 0) {
    return precomputed.slice(0, 4).map((item, idx) => ({
      id: item.id || `dynamic_kpi_${idx}`,
      label: item.label || item.title || `Metric ${idx + 1}`,
      value: item.value ?? item.numericValue ?? 0,
      format:
        item.format ||
        (/(revenue|sales|amount|profit|price|cost|budget)/i.test(item.label || '') ? 'currency' : 'number')
    }))
  }

  const profTables = activeCatalogSource?.profiling_summary?.tables || []
  const sampleTables = analysis?.tables || analysis?.customData?.tables || []
  const tables = profTables.length > 0 ? profTables : sampleTables
  if (!Array.isArray(tables) || tables.length === 0) return []

  const kpis = []
  let totalRecords = 0
  let bestMetric = null

  for (const tbl of tables) {
    const rows = tbl?.sampleRows || []
    totalRecords += Number(tbl?.rowCount || tbl?.records || rows.length || 0)

    if (!bestMetric && Array.isArray(tbl?.columns)) {
      for (const col of tbl.columns) {
        const colName = typeof col === 'string' ? col : col?.name
        if (!colName || /(^id$|_id$|year|zip|postal)/i.test(colName)) continue
        if (col?.stats?.avg !== undefined && col?.stats?.avg !== null) {
          bestMetric = {
            name: colName,
            avg: Number(col.stats.avg),
            sum: Number(col.stats.avg) * Math.max(1, Number(tbl.rowCount || tbl.records || 1))
          }
          break
        }
      }
    }

    if (!bestMetric && rows.length > 0) {
      const keys = Object.keys(rows[0] || {}).filter((k) => !/(^id$|_id$|year|date|time)/i.test(k))
      for (const k of keys) {
        const nums = rows
          .map((r) => Number(String(r?.[k] ?? '').replace(/[$,%\s]/g, '')))
          .filter((v) => Number.isFinite(v))
        if (nums.length >= Math.max(1, Math.floor(rows.length * 0.7))) {
          const sum = nums.reduce((acc, v) => acc + v, 0)
          bestMetric = { name: k, sum, avg: sum / nums.length }
          break
        }
      }
    }
  }

  const isCurr = (name) => /(revenue|sales|amount|profit|price|cost|budget|income)/i.test(name || '')
  if (bestMetric) {
    const fmt = isCurr(bestMetric.name) ? 'currency' : 'number'
    const labelName = bestMetric.name.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())
    kpis.push({ id: 'dyn_total_metric', label: `Total ${labelName}`, value: bestMetric.sum, format: fmt })
    kpis.push({ id: 'dyn_avg_metric', label: `Average ${labelName}`, value: bestMetric.avg, format: fmt })
  }

  kpis.push({ id: 'dyn_records', label: 'Total Records', value: totalRecords, format: 'number' })
  kpis.push({ id: 'dyn_tables', label: 'Active Data Tables', value: tables.length, format: 'number' })
  return kpis.slice(0, 4)
}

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
  const [analysis, setAnalysis] = useState(() => loadAnalysis())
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

  // AI & Manual Chart Studio state
  const [studioPrompt, setStudioPrompt] = useState('')
  const [studioTable, setStudioTable] = useState('')
  const [studioXAxis, setStudioXAxis] = useState('')
  const [studioYAxis, setStudioYAxis] = useState('')
  const [studioAgg, setStudioAgg] = useState('sum')
  const [studioChartType, setStudioChartType] = useState('bar')
  const [studioGenerating, setStudioGenerating] = useState(false)
  const [studioError, setStudioError] = useState(null)
  const [studioChart, setStudioChart] = useState(null)
  const [studioRowsCache, setStudioRowsCache] = useState({})
  const [pinBusyId, setPinBusyId] = useState(null)
  const [appliedPackResult, setAppliedPackResult] = useState(null)

  // Scheduled Briefing Digest state
  const [showBriefingPanel, setShowBriefingPanel] = useState(false)
  const [briefingConfig, setBriefingConfig] = useState({
    enabled: false,
    frequency: 'weekly',
    channel: 'email',
    destination: '',
    sendTime: '08:30',
    includeKpis: true,
    includeTrends: true
  })
  const [briefingSaving, setBriefingSaving] = useState(false)
  const [briefingPreview, setBriefingPreview] = useState(null)

  // Anomaly Alerts & Root-Cause Attribution Drawer state
  const [anomalies, setAnomalies] = useState([])
  const [rcaOpen, setRcaOpen] = useState(false)
  const [rcaLoading, setRcaLoading] = useState(false)
  const [rcaResult, setRcaResult] = useState(null)

  const loadAnomalies = useCallback(async () => {
    try {
      const res = await apiPost('/api/business/anomalies/scan', {
        sourceId: activeSourceId || undefined,
        sourceIds: selectedSourceIds,
        connectionId: activeConnectionId || analysis.dbConfig?.connectionId || undefined,
        dbConfig: analysis.dbConfig || undefined
      })
      setAnomalies(res.data?.alerts || [])
    } catch {
      setAnomalies([])
    }
  }, [activeSourceId, selectedSourceIds, activeConnectionId, analysis.dbConfig])

  const handleDismissAnomaly = async (id) => {
    setAnomalies((prev) => prev.filter((a) => a.id !== id))
    if (id) {
      businessPatch(`/api/business/anomalies/${id}`, { status: 'dismissed' }).catch(() => {})
    }
  }

  const handleExplainChange = async (metricHint = 'revenue') => {
    setRcaOpen(true)
    setRcaLoading(true)
    try {
      const res = await apiPost('/api/business/analytics/root-cause', {
        sourceId: activeSourceId || undefined,
        sourceIds: selectedSourceIds,
        connectionId: activeConnectionId || analysis.dbConfig?.connectionId || undefined,
        dbConfig: analysis.dbConfig || undefined,
        tableName: filters.tableName || dashboard?.activeTable || undefined,
        metric: /profit|margin/i.test(metricHint) ? 'profit' : /cost|expense/i.test(metricHint) ? 'expenses' : 'revenue'
      })
      setRcaResult(res.data)
    } catch (err) {
      setRcaResult({ supported: false, reason: err.response?.data?.error || err.message })
    } finally {
      setRcaLoading(false)
    }
  }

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

  useEffect(() => {
    loadAnomalies()
  }, [loadAnomalies])

  useEffect(() => {
    setAppliedPackResult(null)
  }, [activeSourceId, filters.tableName])

  useEffect(() => {
    apiGet('/api/business/briefings/config')
      .then((res) => {
        if (res.data?.config) setBriefingConfig(res.data.config)
      })
      .catch(() => {})
  }, [])

  const handleSaveBriefing = async (e) => {
    e.preventDefault()
    setBriefingSaving(true)
    try {
      const res = await apiPost('/api/business/briefings/config', briefingConfig)
      if (!res.data?.success) throw new Error(res.data?.error || 'Could not save briefing schedule')
      setBriefingConfig(res.data.config)
      setExportStatus({
        type: 'success',
        text: `Saved ${res.data.config.frequency} ${res.data.config.channel} briefing schedule.`
      })
    } catch (err) {
      setExportStatus({
        type: 'error',
        text: err.response?.data?.error || err.message || 'Failed to save schedule.'
      })
    } finally {
      setBriefingSaving(false)
    }
  }

  const handlePreviewBriefing = async () => {
    setBriefingSaving(true)
    try {
      const res = await apiPost('/api/business/briefings/preview', {})
      if (res.data?.success) {
        setBriefingPreview(res.data)
        if (res.data.config) setBriefingConfig(res.data.config)
      }
    } catch (err) {
      setExportStatus({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setBriefingSaving(false)
    }
  }

  const activeCatalogSource = useMemo(() => {
    const connected = catalogSources.filter((s) => s.connection_status === 'connected')
    return connected.find((s) => s.sourceId === activeSourceId) || connected[0] || null
  }, [catalogSources, activeSourceId])

  // Build available tables & columns for the AI & Manual Chart Studio
  const studioTablesMeta = useMemo(() => {
    const byName = new Map()
    const addTbl = (t) => {
      const name = t?.tableName || t?.name
      if (!name) return
      const existing = byName.get(name) || { name, columns: [], sampleRows: [] }
      const rawCols = Array.isArray(t.columns) ? t.columns : []
      const cols = rawCols.map((c) =>
        typeof c === 'string'
          ? { name: c, semanticType: '' }
          : { name: c.name, semanticType: c.semanticType || c.type || '' }
      )
      const rows = Array.isArray(t.sampleRows) && t.sampleRows.length > 0 ? t.sampleRows : existing.sampleRows
      byName.set(name, {
        name,
        columns: cols.length > 0 ? cols : existing.columns,
        sampleRows: rows
      })
    }

    ;(activeCatalogSource?.schema_metadata?.tables || []).forEach(addTbl)
    ;(activeCatalogSource?.profiling_summary?.tables || []).forEach(addTbl)
    ;(analysis?.tables || analysis?.customData?.tables || []).forEach(addTbl)
    ;(dashboard?.tables || []).forEach(addTbl)

    return Array.from(byName.values()).map((t) => {
      if (t.columns.length === 0 && t.sampleRows.length > 0) {
        return {
          ...t,
          columns: Object.keys(t.sampleRows[0] || {}).map((name) => ({ name, semanticType: '' }))
        }
      }
      return t
    })
  }, [activeCatalogSource, analysis, dashboard?.tables])

  useEffect(() => {
    const preferred = dashboard?.activeTable || studioTablesMeta[0]?.name || ''
    if (preferred && (!studioTable || !studioTablesMeta.some((t) => t.name === studioTable))) {
      setStudioTable(preferred)
    }
  }, [dashboard?.activeTable, studioTablesMeta, studioTable])

  const selectedStudioTableMeta = useMemo(
    () => studioTablesMeta.find((t) => t.name === studioTable) || studioTablesMeta[0] || null,
    [studioTablesMeta, studioTable]
  )

  const studioColumnOptions = useMemo(() => {
    const cols = selectedStudioTableMeta?.columns || []
    return cols.filter((c) => c?.name && !/(^id$|_id$)/i.test(c.name))
  }, [selectedStudioTableMeta])

  useEffect(() => {
    if (studioColumnOptions.length === 0) return
    const names = studioColumnOptions.map((c) => c.name)
    if (!studioXAxis || !names.includes(studioXAxis)) {
      const preferredX =
        names.find((n) => /(category|region|segment|month|date|channel|product|country|type)/i.test(n)) || names[0]
      setStudioXAxis(preferredX || '')
    }
    if (!studioYAxis || (studioYAxis !== 'count' && !names.includes(studioYAxis))) {
      const preferredY =
        names.find((n) => /(revenue|sales|amount|profit|price|cost|total|units|quantity)/i.test(n)) ||
        names.find((n) => n !== studioXAxis) ||
        'count'
      setStudioYAxis(preferredY || 'count')
    }
  }, [studioColumnOptions, studioXAxis, studioYAxis])

  const loadStudioSampleRows = useCallback(
    async (tblName) => {
      if (!tblName) return []
      if (Array.isArray(studioRowsCache[tblName]) && studioRowsCache[tblName].length > 0) {
        return studioRowsCache[tblName]
      }
      const localRows = selectedStudioTableMeta?.sampleRows || []
      const srcId = activeCatalogSource?.sourceId || activeSourceId || dashboard?.source?.sourceId
      if (localRows.length >= 25 || !srcId) {
        if (localRows.length > 0) {
          setStudioRowsCache((prev) => ({ ...prev, [tblName]: localRows }))
        }
        return localRows
      }
      try {
        const res = await apiGet(
          `/api/business/catalog/${srcId}/preview?table=${encodeURIComponent(tblName)}&limit=500`
        )
        const fetched = res.data?.rows || localRows
        setStudioRowsCache((prev) => ({ ...prev, [tblName]: fetched }))
        return fetched
      } catch {
        return localRows
      }
    },
    [studioRowsCache, selectedStudioTableMeta, activeCatalogSource, activeSourceId, dashboard?.source?.sourceId]
  )

  const handleGenerateStudioChart = async (mode = 'manual') => {
    if (studioGenerating) return
    const targetTableName = selectedStudioTableMeta?.name || dashboard?.activeTable || ''
    if (!targetTableName) {
      setStudioError('Connect a data source first to create custom visualizations.')
      return
    }
    if (mode === 'ai' && !studioPrompt.trim()) {
      setStudioError('Describe the chart you want (for example: "Monthly revenue by category").')
      return
    }

    setStudioGenerating(true)
    setStudioError(null)
    try {
      const rows = await loadStudioSampleRows(targetTableName)
      const colsPayload = (selectedStudioTableMeta?.columns || []).map((c) => c.name)
      const payload =
        mode === 'ai'
          ? {
              prompt: studioPrompt.trim(),
              data: rows,
              columns: colsPayload
            }
          : {
              xAxis: studioXAxis,
              yAxis: studioYAxis === 'count' ? '' : studioYAxis,
              aggregation: studioYAxis === 'count' ? 'count' : studioAgg,
              chartType: studioChartType,
              data: rows,
              columns: colsPayload
            }

      const res = await apiPost('/api/generate-chart', payload, { timeout: 30000 })
      const generated = res.data?.chart
      if (!generated) {
        throw new Error(res.data?.error || 'Could not generate visualization for the selected fields.')
      }

      const isCurrency = /(revenue|sales|amount|profit|price|cost|budget|income)/i.test(
        generated.yAxis || generated.title || ''
      )
      const metricLabel =
        generated.yAxis && generated.aggregation !== 'count'
          ? `${String(generated.aggregation || 'sum').toUpperCase()} of ${generated.yAxis.replace(/_/g, ' ')}`
          : 'Record Count'

      setStudioChart({
        id: generated.id || `studio_${Date.now()}`,
        title: generated.title || 'Custom Visualization',
        type: generated.type || studioChartType || 'bar',
        xKey: 'name',
        series: [{ dataKey: 'value', label: metricLabel }],
        valueFormat: isCurrency ? 'currency' : 'number',
        data: Array.isArray(generated.data) ? generated.data : [],
        xAxis: generated.xAxis || studioXAxis,
        yAxis: generated.yAxis || studioYAxis,
        aggregation: generated.aggregation || studioAgg,
        tableName: targetTableName
      })
    } catch (err) {
      setStudioError(err.response?.data?.error || err.message || 'Unable to generate chart.')
    } finally {
      setStudioGenerating(false)
    }
  }

  const pinnedCharts = useMemo(() => {
    const backendPins = Array.isArray(dashboard?.pinnedCharts) ? dashboard.pinnedCharts : []
    const localPins = Array.isArray(analysis?.pinnedCharts) ? analysis.pinnedCharts : []
    const seenTitles = new Set(backendPins.map((p) => String(p.title || '').trim().toLowerCase()))
    const extraLocal = localPins.filter(
      (lp) => lp && !seenTitles.has(String(lp.title || '').trim().toLowerCase())
    )
    return [...backendPins, ...extraLocal]
  }, [dashboard?.pinnedCharts, analysis?.pinnedCharts])

  const findExistingPinForChart = useCallback(
    (chartObj) => {
      if (!chartObj) return null
      const normTitle = String(chartObj.title || '').trim().toLowerCase()
      return pinnedCharts.find(
        (p) =>
          (chartObj.pinnedId && p.id === chartObj.pinnedId) ||
          (normTitle && String(p.title || '').trim().toLowerCase() === normTitle)
      )
    },
    [pinnedCharts]
  )

  const syncLocalAnalysisPin = useCallback((action, chartObj) => {
    try {
      const latest = loadAnalysis()
      const existing = Array.isArray(latest.pinnedCharts) ? latest.pinnedCharts : []
      const normTitle = String(chartObj?.title || '').trim().toLowerCase()
      if (action === 'remove') {
        const next = existing.filter(
          (p) => p.id !== chartObj?.id && String(p.title || '').trim().toLowerCase() !== normTitle
        )
        saveAnalysis({ ...latest, pinnedCharts: next })
      } else {
        const spec = {
          id: chartObj.id || `pin_${Date.now()}`,
          title: chartObj.title || 'Executive Chart',
          type: chartObj.type || 'bar',
          chartType: chartObj.type || 'bar',
          xKey: chartObj.xKey || 'name',
          series: chartObj.series || [{ dataKey: 'value', label: 'Value' }],
          valueFormat: chartObj.valueFormat || 'number',
          aggregation: chartObj.aggregation || 'sum',
          data: chartObj.data || [],
          isCustomPin: true,
          pinnedAt: new Date().toISOString()
        }
        const filtered = existing.filter((p) => String(p.title || '').trim().toLowerCase() !== normTitle)
        saveAnalysis({ ...latest, pinnedCharts: [spec, ...filtered].slice(0, 24) })
      }
      setAnalysis(loadAnalysis())
    } catch {}
  }, [])

  const handleTogglePinChart = async (chartObj) => {
    if (!chartObj || pinBusyId) return
    const existingPin = findExistingPinForChart(chartObj)
    const busyKey = chartObj.id || chartObj.title
    setPinBusyId(busyKey)
    try {
      if (existingPin) {
        syncLocalAnalysisPin('remove', existingPin)
        if (existingPin.isPersistedPin) {
          const headers = buildApiHeaders()
          await fetch(buildApiUrl(`/api/business/pinned-charts/${existingPin.id}`), {
            method: 'DELETE',
            headers
          }).catch(() => {})
        }
        setExportStatus({ type: 'success', text: `Unpinned "${existingPin.title}" from Dashboard.` })
      } else {
        syncLocalAnalysisPin('add', chartObj)
        await apiPost('/api/business/pinned-charts', {
          datasetKey: analysis.datasetKey || analysis.dataset || activeCatalogSource?.sourceName || 'Business Workspace',
          connectionId: activeConnectionId || dashboard?.source?.connectionId || null,
          title: chartObj.title || 'Executive Chart',
          chartType: chartObj.type || 'bar',
          xKey: chartObj.xKey || 'name',
          series: chartObj.series || [{ dataKey: 'value', label: 'Value' }],
          aggregation: chartObj.aggregation || 'sum',
          sqlQuery: null,
          filters: filters || {},
          data: chartObj.data || []
        }).catch(() => {})
        setExportStatus({ type: 'success', text: `Pinned "${chartObj.title}" to Dashboard.` })
      }
      await fetchDashboard()
    } catch (err) {
      setExportStatus({ type: 'error', text: err.response?.data?.error || err.message || 'Pin action failed.' })
    } finally {
      setPinBusyId(null)
    }
  }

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
      const targetPin = pinnedCharts.find((p) => p.id === pinId) || { id: pinId }
      syncLocalAnalysisPin('remove', targetPin)
      if (targetPin.isPersistedPin) {
        const headers = buildApiHeaders()
        const resp = await fetch(buildApiUrl(`/api/business/pinned-charts/${pinId}`), {
          method: 'DELETE',
          headers
        })
        if (!resp.ok) throw new Error('Delete failed')
      }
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
      if (studioChart) {
        const studioEntry = chartNodeRefs.current[studioChart.id]
        if (studioEntry?.element) orderedChartNodes.push(studioEntry)
      }
      for (const c of charts || []) {
        const refEntry = chartNodeRefs.current[c.id]
        if (refEntry?.element) orderedChartNodes.push(refEntry)
      }
      for (const p of dashboard?.pinnedCharts || []) {
        const refEntry = chartNodeRefs.current[p.id]
        if (refEntry?.element) orderedChartNodes.push({ ...refEntry, title: `Pinned: ${p.title}` })
      }

      const filename = await exportExecutivePdf({
        workspaceName: 'DBSense Business Intelligence',
        datasetName:
          activeCatalogSource?.sourceName || analysis.dataset || dashboard?.activeTable || 'Active Business Dataset',
        periodLabel: dashboard?.resolvedFilters?.periodLabel || 'All Available Dates',
        activeFilters: filters,
        kpis: kpis || [],
        chartNodes: orderedChartNodes,
        insights: analysis.insights || [],
        sourceLabel:
          dashboard?.source?.sourceName || dashboard?.source?.connectionName || 'Connected Business Workspace'
      })
      setExportStatus({ type: 'success', text: `Generated Executive Snapshot (PDF): ${filename}` })
      apiPost('/api/business/exports/log', { exportType: 'pdf', targetName: filename, filters }).catch(() => {})
    } catch (err) {
      setExportStatus({ type: 'error', text: err.message || 'PDF generation failed.' })
    } finally {
      setIsExportingPdf(false)
    }
  }

  const schemaMeta = dashboard?.schemaMeta || { dateColumns: [], filterDimensions: [], datasetBounds: {} }
  const dynamicKpisFallback = useMemo(
    () => computeDynamicKpisFromLoaded(analysis, activeCatalogSource),
    [analysis, activeCatalogSource]
  )
  const kpis =
    appliedPackResult?.kpis?.length > 0
      ? appliedPackResult.kpis
      : dashboard?.kpis && dashboard.kpis.length > 0
      ? dashboard.kpis
      : dynamicKpisFallback
  const charts =
    appliedPackResult?.charts?.length > 0 ? appliedPackResult.charts : dashboard?.charts || []

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header + Executive Export CTA */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
            <span className="text-primary font-bold uppercase tracking-wider">DBSense Business BI</span>
            {(dashboard?.source?.sourceName || dashboard?.source?.connectionName || activeCatalogSource?.sourceName) && (
              <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-gray-300 flex items-center gap-1">
                <Database className="w-3 h-3 text-sky-400" />
                {dashboard?.source?.sourceName || dashboard?.source?.connectionName || activeCatalogSource?.sourceName}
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
            type="button"
            onClick={() => setShowBriefingPanel((v) => !v)}
            className="button-secondary px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <Bell className={`w-3.5 h-3.5 ${briefingConfig.enabled ? 'text-emerald-400' : 'text-primary'}`} />
            Scheduled Briefing {briefingConfig.enabled ? '• Active' : ''}
          </button>
          <button
            onClick={fetchDashboard}
            disabled={loading}
            className="button-secondary px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button
            onClick={handleExportPdf}
            disabled={isExportingPdf || loading || (kpis.length === 0 && charts.length === 0 && pinnedCharts.length === 0 && !studioChart)}
            className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            {isExportingPdf ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
            {isExportingPdf ? 'Creating Snapshot...' : 'Download Executive Snapshot (PDF)'}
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

      {/* Scheduled Executive Briefing Digest Config */}
      {showBriefingPanel && (
        <form onSubmit={handleSaveBriefing} className="card p-5 border border-primary/30 bg-dark-900/75 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Bell className="w-4 h-4 text-primary" /> Scheduled Briefing Digest (Slack / Email)
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                Configure an automated daily or weekly executive KPI &amp; trend summary for Slack or Email.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={briefingConfig.enabled}
                onChange={(e) => setBriefingConfig((p) => ({ ...p, enabled: e.target.checked }))}
              />
              Enable Schedule
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Cadence</label>
              <select
                value={briefingConfig.frequency}
                onChange={(e) => setBriefingConfig((p) => ({ ...p, frequency: e.target.value }))}
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              >
                <option value="daily">Daily Digest</option>
                <option value="weekly">Weekly Digest (Monday)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Delivery Channel</label>
              <select
                value={briefingConfig.channel}
                onChange={(e) => setBriefingConfig((p) => ({ ...p, channel: e.target.value }))}
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              >
                <option value="email">Email Digest</option>
                <option value="slack">Slack Channel / Webhook</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">
                {briefingConfig.channel === 'slack' ? 'Slack Channel or Webhook' : 'Recipient Email'}
              </label>
              <input
                type="text"
                value={briefingConfig.destination}
                onChange={(e) => setBriefingConfig((p) => ({ ...p, destination: e.target.value }))}
                placeholder={briefingConfig.channel === 'slack' ? '#exec-kpis or https://hooks.slack.com/...' : 'founder@company.com'}
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Send Time (Local)</label>
              <input
                type="time"
                value={briefingConfig.sendTime}
                onChange={(e) => setBriefingConfig((p) => ({ ...p, sendTime: e.target.value }))}
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4 text-xs text-gray-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={briefingConfig.includeKpis}
                  onChange={(e) => setBriefingConfig((p) => ({ ...p, includeKpis: e.target.checked }))}
                />
                Include KPI Scorecard
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={briefingConfig.includeTrends}
                  onChange={(e) => setBriefingConfig((p) => ({ ...p, includeTrends: e.target.checked }))}
                />
                Include Market &amp; Anomaly Highlights
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePreviewBriefing}
                disabled={briefingSaving}
                className="button-secondary px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" /> Preview Digest
              </button>
              <button
                type="submit"
                disabled={briefingSaving}
                className="button-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1.5"
              >
                {briefingSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Save Schedule
              </button>
            </div>
          </div>

          {briefingPreview && (
            <div className="p-3 rounded-lg bg-dark-800/70 border border-white/10 text-xs space-y-1.5">
              <div className="text-[11px] font-semibold text-amber-400">{briefingPreview.notice}</div>
              <pre className="whitespace-pre-wrap text-gray-200 font-mono text-[11px]">{briefingPreview.digestText}</pre>
            </div>
          )}
        </form>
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

      {/* Quick-Start Industry KPI Packs */}
      {(!dashboard?.emptyDatabase || studioTablesMeta.length > 0) && (
        <KpiPackSelector
          tableName={selectedStudioTableMeta?.name || dashboard?.activeTable || ''}
          columns={selectedStudioTableMeta?.columns || []}
          sampleRows={
            studioRowsCache[selectedStudioTableMeta?.name] || selectedStudioTableMeta?.sampleRows || []
          }
          sourceId={activeCatalogSource?.sourceId || activeSourceId || dashboard?.source?.sourceId || null}
          connectionId={activeConnectionId || analysis.dbConfig?.connectionId || null}
          dbConfig={analysis.dbConfig || null}
          appliedPack={appliedPackResult}
          onApplyPack={(packRes) => {
            setAppliedPackResult(packRes)
            setExportStatus({
              type: 'success',
              text: `Applied ${packRes.pack?.name} KPI Pack (${packRes.rowCount || 0} rows analyzed)`
            })
          }}
          onClearPack={() => setAppliedPackResult(null)}
        />
      )}

      {/* Proactive Anomaly Alerts Banner */}
      {anomalies.length > 0 && (
        <div className="card p-4 border border-amber-500/30 bg-amber-500/10 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4" /> Proactive Business Anomaly Alerts ({anomalies.length})
            </span>
            <Link to="/financial-health" className="text-[11px] font-semibold text-primary hover:underline">
              Inspect Financial Health &rarr;
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {anomalies.slice(0, 4).map((a, idx) => (
              <div key={a.id || idx} className="p-2.5 rounded-lg bg-dark-950/60 border border-white/10 flex items-start justify-between gap-2 text-xs">
                <div>
                  <div className="font-bold text-white">{a.title}</div>
                  <div className="text-[11px] text-gray-300 mt-0.5">{a.description}</div>
                </div>
                {a.id && (
                  <button
                    type="button"
                    onClick={() => handleDismissAnomaly(a.id)}
                    className="text-gray-500 hover:text-white shrink-0"
                    title="Dismiss alert"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Root-Cause Attribution Drawer */}
      {rcaOpen && (
        <div className="card p-5 border border-primary/30 bg-dark-900/85 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-white">Root-Cause Attribution (Period Bridge &amp; Drivers)</h2>
              <p className="text-xs text-gray-400">
                Explaining what drove the change between recent periods across segments and price/volume.
              </p>
            </div>
            <button onClick={() => setRcaOpen(false)} className="text-gray-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          {rcaLoading ? (
            <div className="text-xs text-gray-300 flex items-center gap-2 py-4">
              <Loader2 className="w-4 h-4 animate-spin text-primary" /> Analyzing period drivers...
            </div>
          ) : !rcaResult?.supported ? (
            <p className="text-xs text-amber-400">{rcaResult?.reason || 'Root-cause comparison not available for this table.'}</p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-dark-950/60 border border-white/10 text-gray-200">
                {rcaResult.explanation}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <div className="font-bold text-red-400 mb-1.5">Top Negative Drivers</div>
                  {(rcaResult.topNegativeDrivers || []).map((d, i) => (
                    <div key={i} className="flex justify-between py-1 border-b border-white/5">
                      <span className="text-gray-300">{d.dimension}: <strong className="text-white">{d.segment}</strong></span>
                      <span className="font-mono text-red-400">{formatChartValue(d.delta, 'currency')}</span>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="font-bold text-emerald-400 mb-1.5">Top Positive Offsets</div>
                  {(rcaResult.topPositiveDrivers || []).map((d, i) => (
                    <div key={i} className="flex justify-between py-1 border-b border-white/5">
                      <span className="text-gray-300">{d.dimension}: <strong className="text-white">{d.segment}</strong></span>
                      <span className="font-mono text-emerald-400">+{formatChartValue(d.delta, 'currency')}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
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

                <button
                  type="button"
                  onClick={() => handleExplainChange(kpi.label)}
                  className="text-left text-[11px] font-semibold text-primary hover:underline pt-1"
                >
                  Explain change / root cause &rarr;
                </button>
              </div>
            ))}
          </div>
        )
      )}

      {/* AI & Manual Chart Studio */}
      {studioTablesMeta.length > 0 && (
        <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-primary" /> AI &amp; Manual Chart Studio
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                Ask for a chart in plain English or pick your table, axes, summary calculation, and chart layout.
              </p>
            </div>
          </div>

          {/* Plain-English AI Builder Row */}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleGenerateStudioChart('ai')
            }}
            className="flex flex-col sm:flex-row gap-2.5"
          >
            <input
              type="text"
              value={studioPrompt}
              onChange={(e) => setStudioPrompt(e.target.value)}
              placeholder='Ask in plain English (e.g. "Monthly revenue by category" or "Top regions by sales")'
              className="flex-1 bg-dark-800/60 border border-white/15 rounded-lg px-3.5 py-2.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:border-primary"
            />
            <button
              type="submit"
              disabled={studioGenerating || !studioPrompt.trim()}
              className="button-primary px-4 py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              {studioGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              Generate with AI
            </button>
          </form>

          {/* Manual Axis & Aggregation Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end text-xs pt-2 border-t border-white/10">
            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Table</label>
              <select
                value={studioTable}
                onChange={(e) => setStudioTable(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              >
                {studioTablesMeta.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">X-Axis (Group By)</label>
              <select
                value={studioXAxis}
                onChange={(e) => setStudioXAxis(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              >
                {studioColumnOptions.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Y-Axis (Metric)</label>
              <select
                value={studioYAxis}
                onChange={(e) => setStudioYAxis(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              >
                <option value="count">Record Count</option>
                {studioColumnOptions.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Aggregation</label>
              <select
                value={studioYAxis === 'count' ? 'count' : studioAgg}
                onChange={(e) => setStudioAgg(e.target.value)}
                disabled={studioYAxis === 'count'}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white disabled:opacity-50"
              >
                <option value="sum">SUM (Total)</option>
                <option value="avg">AVG (Average)</option>
                <option value="count">COUNT (Records)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-gray-400 mb-1">Chart Type</label>
              <select
                value={studioChartType}
                onChange={(e) => setStudioChartType(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-2.5 py-2 text-white"
              >
                <option value="bar">Bar Chart</option>
                <option value="line">Line Chart</option>
                <option value="area">Area Chart</option>
                <option value="pie">Pie Chart</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => handleGenerateStudioChart('manual')}
              disabled={studioGenerating || studioColumnOptions.length === 0}
              className="button-secondary px-3.5 py-2 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <PlusCircle className="w-3.5 h-3.5 text-primary" />
              Build Chart
            </button>
          </div>

          {studioError && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-400 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{studioError}</span>
            </div>
          )}

          {studioChart && (
            <div
              ref={registerChartRef(studioChart.id, studioChart.title)}
              className="p-4 rounded-xl bg-dark-800/40 border border-primary/25 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white">{studioChart.title}</h3>
                  <p className="text-[11px] text-gray-400">
                    Table: {studioChart.tableName} • {studioChart.data?.length || 0} groups
                  </p>
                </div>
                <div data-export-ignore="true" className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleTogglePinChart(studioChart)}
                    disabled={pinBusyId === studioChart.id}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold flex items-center gap-1 border transition-colors ${
                      findExistingPinForChart(studioChart)
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400 hover:bg-red-500/15 hover:border-red-500/40 hover:text-red-400'
                        : 'bg-primary text-white border-primary hover:bg-red-700'
                    }`}
                  >
                    {findExistingPinForChart(studioChart) ? (
                      <>
                        <PinOff className="w-3 h-3" /> Unpin
                      </>
                    ) : (
                      <>
                        <Pin className="w-3 h-3" /> Pin to Dashboard
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportPng(studioChart.id, studioChart.title)}
                    className="px-2 py-1 rounded bg-white/5 hover:bg-white/15 border border-white/10 text-[11px] text-gray-300 flex items-center gap-1"
                  >
                    <ImageIcon className="w-3 h-3" /> PNG
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportCsv(studioChart)}
                    className="px-2 py-1 rounded bg-white/5 hover:bg-white/15 border border-white/10 text-[11px] text-gray-300 flex items-center gap-1"
                  >
                    <FileSpreadsheet className="w-3 h-3" /> CSV
                  </button>
                </div>
              </div>
              <BusinessChartRenderer chart={studioChart} height={270} />
            </div>
          )}
        </div>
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
                      {dashboard?.resolvedFilters?.periodLabel || 'Filtered Live View'} • {chart.data?.length || 0} groups
                    </p>
                  </div>

                  {/* Pin / Unpin & Per-Chart Export Menu (excluded from PNG screenshot via data-export-ignore) */}
                  <div data-export-ignore="true" className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleTogglePinChart(chart)}
                      disabled={pinBusyId === chart.id}
                      title={findExistingPinForChart(chart) ? 'Unpin from Dashboard' : 'Pin to Dashboard'}
                      className={`px-2 py-1 rounded border text-[11px] font-semibold flex items-center gap-1 transition-colors ${
                        findExistingPinForChart(chart)
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400 hover:bg-red-500/15 hover:border-red-500/40 hover:text-red-400'
                          : 'bg-white/5 hover:bg-primary/20 border-white/10 text-gray-300 hover:text-primary'
                      }`}
                    >
                      {findExistingPinForChart(chart) ? (
                        <>
                          <PinOff className="w-3 h-3" /> Unpin
                        </>
                      ) : (
                        <>
                          <Pin className="w-3 h-3" /> Pin
                        </>
                      )}
                    </button>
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
              <Pin className="w-4 h-4 text-primary" /> Pinned Executive Visualizations ({pinnedCharts.length})
            </h2>
            <p className="text-xs text-gray-400">
              Charts pinned from the Studio or AI Data Assistant persist across refreshes and sessions.
            </p>
          </div>
          <Link to="/rag-knowledge" className="button-secondary px-3 py-1.5 text-xs font-semibold">
            + Ask AI Assistant &amp; Pin
          </Link>
        </div>

        {pinnedCharts.length === 0 ? (
          <div className="card p-6 border border-dashed border-white/15 bg-dark-900/50 text-center text-xs text-gray-400">
            No pinned charts yet. Create one in the Chart Studio above or ask a question in{' '}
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
                      title="Refresh chart data"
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
                      title="Unpin chart"
                      className="px-1.5 py-1 rounded bg-white/5 hover:bg-red-500/20 text-[10px] font-semibold text-gray-400 hover:text-red-400 flex items-center gap-0.5"
                    >
                      <PinOff className="w-3 h-3" /> Unpin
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
