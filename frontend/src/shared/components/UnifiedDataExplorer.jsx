/**
 * Unified Multi-Format Data Explorer & Column Filtering Component
 * Shared cleanly across DBSense Business and DBSense AI Studio.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Search,
  Filter,
  Plus,
  Trash2,
  RotateCcw,
  Download,
  Columns,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FileSpreadsheet,
  FileJson,
  FileText,
  Table2,
  Calculator,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Loader2,
  FolderTree
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiGet, apiPost, buildApiHeaders, buildApiUrl } from '../lib/apiClient'
import { loadAnalysis, DATASETS, isCustomDatasetKey } from '../lib/analysisState'
import {
  OPERATORS_BY_TYPE,
  isNullishValue,
  detectColumnsSchema,
  applyFiltersAndSort,
  computeFilteredMetricSummary
} from '../lib/filterEngine'

const FORMAT_LABELS = {
  tabular: { label: 'Tabular Dataset', icon: FileSpreadsheet },
  structured: { label: 'Structured Tree / Records', icon: FileJson },
  text: { label: 'Text / Markdown Document', icon: FileText },
  database: { label: 'Database Table', icon: Database }
}

function TypeBadge({ type }) {
  const styles = {
    number: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    date: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    boolean: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
    categorical: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    string: 'bg-white/10 text-gray-300 border-white/15'
  }
  return (
    <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase ${styles[type] || styles.string}`}>
      {type}
    </span>
  )
}

function JsonTreeNode({ label, value, depth = 0 }) {
  const [open, setOpen] = useState(depth < 2)
  const isObj = value !== null && typeof value === 'object'

  if (!isObj) {
    return (
      <div className="flex items-start gap-2 py-0.5 text-xs font-mono" style={{ paddingLeft: depth * 14 }}>
        {label !== undefined && <span className="text-sky-400 font-semibold">{String(label)}:</span>}
        <span className={typeof value === 'number' ? 'text-amber-400' : value === null ? 'text-gray-500 italic' : 'text-emerald-400'}>
          {value === null ? 'null' : JSON.stringify(value)}
        </span>
      </div>
    )
  }

  const isArr = Array.isArray(value)
  const entries = isArr ? value.slice(0, 60).map((v, i) => [`[${i}]`, v]) : Object.entries(value).slice(0, 80)

  return (
    <div style={{ paddingLeft: depth * 14 }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 py-0.5 text-xs font-mono text-white hover:text-primary"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        {label !== undefined && <span className="text-sky-400 font-semibold">{String(label)}:</span>}
        <span className="text-gray-400">
          {isArr ? `Array(${value.length})` : `Object(${Object.keys(value).length} keys)`}
        </span>
      </button>
      {open && (
        <div className="border-l border-white/10 ml-1.5 pl-1">
          {entries.map(([k, v]) => (
            <JsonTreeNode key={k} label={k} value={v} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  )
}

function highlightDocText(text, search) {
  const q = String(search || '').trim()
  if (!q) return text
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = String(text).split(new RegExp(`(${escaped})`, 'gi'))
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="bg-amber-400/35 text-white px-0.5 rounded">
        {part}
      </mark>
    ) : (
      part
    )
  )
}

export default function UnifiedDataExplorer({
  mode = 'business', // 'business' | 'ai'
  initialSourceId = null,
  headerSlot = null,
  extraPanel = null
}) {
  const analysis = useMemo(() => loadAnalysis(), [])

  // Available datasets (server + local fallback)
  const [serverDatasets, setServerDatasets] = useState([])
  const [selectedSourceId, setSelectedSourceId] = useState(initialSourceId || '')
  const [selectedTableName, setSelectedTableName] = useState('')

  // Explorer data state
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [usingLocalMode, setUsingLocalMode] = useState(false)

  // Server result / computed local result
  const [explorerData, setExplorerData] = useState({
    emptyDatabase: false,
    sourceName: '',
    sourceType: '',
    formatCategory: 'tabular',
    rawDocument: null,
    rawStructured: null,
    tables: [],
    activeTable: '',
    totalRecords: 0,
    filteredRecords: 0,
    page: 1,
    pageSize: 25,
    totalPages: 1,
    columns: [],
    rows: [],
    metricSummary: null
  })

  // View mode: 'table' | 'tree' | 'document'
  const [viewMode, setViewMode] = useState('table')

  // Advanced Filter Builder state
  const [filters, setFilters] = useState([])
  const [logic, setLogic] = useState('AND')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [sortCol, setSortCol] = useState('')
  const [sortDir, setSortDir] = useState('asc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [hiddenCols, setHiddenCols] = useState([])
  const [showColControls, setShowColControls] = useState(false)
  const [showSchemaOverview, setShowSchemaOverview] = useState(false)

  // Filtered Data Insights selection
  const [summaryMetricCol, setSummaryMetricCol] = useState('')
  const [groupByCol, setGroupByCol] = useState('')
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    if (initialSourceId && initialSourceId !== selectedSourceId) {
      setSelectedSourceId(initialSourceId)
    }
  }, [initialSourceId])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 250)
    return () => clearTimeout(t)
  }, [search])

  // Load workspace datasets selector
  const loadDatasetsList = useCallback(async () => {
    try {
      const res = await apiGet('/api/business/explorer/datasets')
      const list = res.data?.datasets || []
      setServerDatasets(list)
      if (!selectedSourceId && list.length > 0) {
        setSelectedSourceId(list[0].sourceId)
      }
      return list
    } catch {
      setServerDatasets([])
      return []
    }
  }, [selectedSourceId])

  useEffect(() => {
    loadDatasetsList()
  }, [])

  // Resolve local fallback tables if no backend source/DB is active (e.g., AI Studio sample datasets)
  const localTables = useMemo(() => {
    const key = analysis.datasetKey || 'E-Commerce Dataset'
    const isCustom = isCustomDatasetKey(key)
    const meta = isCustom ? null : (DATASETS[key] || DATASETS['E-Commerce Dataset'])
    return analysis.tables?.length
      ? analysis.tables
      : analysis.customData?.tables?.length
      ? analysis.customData.tables
      : meta?.tables || []
  }, [analysis])

  const executeLocalExploration = useCallback(() => {
    const tbl = selectedTableName
      ? localTables.find((t) => t.name === selectedTableName) || localTables[0]
      : localTables[0]

    if (!tbl) {
      setExplorerData((prev) => ({ ...prev, emptyDatabase: true, rows: [], columns: [] }))
      setLoading(false)
      return
    }

    const rawRows = tbl.sampleRows || analysis.customData?.sampleRows || []
    const colSchemas = detectColumnsSchema(rawRows, tbl.columns || [])
    const matched = applyFiltersAndSort(rawRows, {
      filters,
      logic,
      search: debouncedSearch,
      sortCol,
      sortDir,
      columnSchemas: colSchemas
    })

    const metricCol =
      summaryMetricCol && colSchemas.some((c) => c.name === summaryMetricCol)
        ? summaryMetricCol
        : colSchemas.find((c) => c.dataType === 'number' && !c.pk)?.name || ''
    const metricSummary = metricCol ? computeFilteredMetricSummary(matched, metricCol, groupByCol) : null

    const totalPages = Math.max(1, Math.ceil(matched.length / pageSize))
    const safePage = Math.max(1, Math.min(totalPages, page))
    const pageRows = matched.slice((safePage - 1) * pageSize, safePage * pageSize)

    const fmtCat =
      analysis.customData?.formatCategory ||
      (analysis.customData?.rawDocument ? 'text' : analysis.customData?.rawStructured ? 'structured' : 'tabular')

    setUsingLocalMode(true)
    setExplorerData({
      emptyDatabase: false,
      sourceName: analysis.dataset || analysis.customData?.name || 'Local Dataset',
      sourceType: analysis.datasetKey || 'local',
      formatCategory: fmtCat,
      rawDocument: analysis.customData?.rawDocument || null,
      rawStructured: analysis.customData?.rawStructured || null,
      tables: localTables.map((t) => ({ name: t.name, records: t.records ?? (t.sampleRows || []).length })),
      activeTable: tbl.name,
      totalRecords: rawRows.length,
      filteredRecords: matched.length,
      page: safePage,
      pageSize,
      totalPages,
      columns: colSchemas,
      rows: pageRows,
      metricSummary
    })
    setLoading(false)
  }, [analysis, localTables, selectedTableName, filters, logic, debouncedSearch, sortCol, sortDir, page, pageSize, summaryMetricCol, groupByCol])

  const fetchExploration = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await apiPost(
        '/api/business/explorer/query',
        {
          sourceId: selectedSourceId || undefined,
          tableName: selectedTableName || undefined,
          dbConfig: analysis.dbConfig || analysis.customData?.dbConfig || undefined,
          filters,
          logic,
          search: debouncedSearch,
          sortCol,
          sortDir,
          page,
          pageSize,
          summaryMetricCol: summaryMetricCol || undefined,
          groupByCol: groupByCol || undefined
        },
        { timeout: 30000 }
      )
      const data = res.data
      if (data?.emptyDatabase && localTables.length > 0) {
        executeLocalExploration()
        return
      }
      setUsingLocalMode(false)
      setExplorerData({
        emptyDatabase: Boolean(data?.emptyDatabase),
        sourceName: data?.sourceName || 'Dataset',
        sourceType: data?.sourceType || 'table',
        formatCategory: data?.formatCategory || 'tabular',
        rawDocument: data?.rawDocument || null,
        rawStructured: data?.rawStructured || null,
        tables: data?.tables || [],
        activeTable: data?.activeTable || '',
        totalRecords: data?.totalRecords || 0,
        filteredRecords: data?.filteredRecords || 0,
        page: data?.page || 1,
        pageSize: data?.pageSize || pageSize,
        totalPages: data?.totalPages || 1,
        columns: data?.columns || [],
        rows: data?.rows || [],
        metricSummary: data?.metricSummary || null
      })
      setLoading(false)
    } catch (err) {
      if (localTables.length > 0) {
        executeLocalExploration()
      } else {
        setError(err.response?.data?.error || err.message || 'Unable to explore dataset.')
        setLoading(false)
      }
    }
  }, [
    selectedSourceId,
    selectedTableName,
    analysis.dbConfig,
    analysis.customData,
    filters,
    logic,
    debouncedSearch,
    sortCol,
    sortDir,
    page,
    pageSize,
    summaryMetricCol,
    groupByCol,
    localTables.length,
    executeLocalExploration
  ])

  useEffect(() => {
    fetchExploration()
  }, [fetchExploration])

  // Auto-select sensible default view when switching between text / structured / tabular datasets
  useEffect(() => {
    if (explorerData.formatCategory === 'text' && explorerData.rawDocument) {
      setViewMode('document')
    } else if (explorerData.formatCategory === 'structured' && explorerData.rawStructured && viewMode === 'document') {
      setViewMode('table')
    } else if (explorerData.formatCategory === 'tabular' || explorerData.formatCategory === 'database') {
      if (viewMode === 'document') setViewMode('table')
    }
  }, [explorerData.sourceName, explorerData.formatCategory])

  // Auto-select default metric column for Filtered Data Insights
  useEffect(() => {
    if (explorerData.columns.length > 0 && (!summaryMetricCol || !explorerData.columns.some((c) => c.name === summaryMetricCol))) {
      const preferred =
        explorerData.columns.find((c) => c.dataType === 'number' && !c.pk && /(revenue|sales|amount|profit|rating|price)/i.test(c.name)) ||
        explorerData.columns.find((c) => c.dataType === 'number' && !c.pk) ||
        explorerData.columns[0]
      if (preferred) setSummaryMetricCol(preferred.name)
    }
  }, [explorerData.columns, summaryMetricCol])

  const columns = explorerData.columns || []
  const visibleColumns = useMemo(
    () => columns.filter((c) => !hiddenCols.includes(c.name)),
    [columns, hiddenCols]
  )

  const addFilterRule = (presetCol = null) => {
    const colObj = presetCol
      ? columns.find((c) => c.name === presetCol) || columns[0]
      : columns.find((c) => !c.pk) || columns[0]
    if (!colObj) return
    const ops = OPERATORS_BY_TYPE[colObj.dataType] || OPERATORS_BY_TYPE.string
    setFilters((prev) => [
      ...prev,
      {
        id: `f_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        enabled: true,
        column: colObj.name,
        dataType: colObj.dataType,
        operator: ops[0].value,
        value: '',
        valueEnd: '',
        values: []
      }
    ])
    setPage(1)
  }

  const updateFilterRule = (id, patch) => {
    setFilters((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r
        if (patch.column && patch.column !== r.column) {
          const newCol = columns.find((c) => c.name === patch.column)
          const nextType = newCol?.dataType || 'string'
          const ops = OPERATORS_BY_TYPE[nextType] || OPERATORS_BY_TYPE.string
          return {
            ...r,
            column: patch.column,
            dataType: nextType,
            operator: ops[0].value,
            value: '',
            valueEnd: '',
            values: []
          }
        }
        return { ...r, ...patch }
      })
    )
    setPage(1)
  }

  const toggleCategoricalMultiVal = (ruleId, val) => {
    setFilters((prev) =>
      prev.map((r) => {
        if (r.id !== ruleId) return r
        const cur = Array.isArray(r.values) ? r.values : []
        const exists = cur.includes(val)
        return { ...r, values: exists ? cur.filter((v) => v !== val) : [...cur, val] }
      })
    )
    setPage(1)
  }

  const removeFilterRule = (id) => {
    setFilters((prev) => prev.filter((r) => r.id !== id))
    setPage(1)
  }

  const resetAllFilters = () => {
    setFilters([])
    setSearch('')
    setDebouncedSearch('')
    setSortCol('')
    setSortDir('asc')
    setHiddenCols([])
    setPage(1)
  }

  const handleSortHeader = (colName) => {
    if (sortCol === colName) {
      if (sortDir === 'asc') setSortDir('desc')
      else {
        setSortCol('')
        setSortDir('asc')
      }
    } else {
      setSortCol(colName)
      setSortDir('asc')
    }
    setPage(1)
  }

  const handleExport = async (fmt = 'csv') => {
    setExporting(true)
    try {
      if (usingLocalMode) {
        const tbl = localTables.find((t) => t.name === explorerData.activeTable) || localTables[0]
        const rawRows = tbl?.sampleRows || []
        const matched = applyFiltersAndSort(rawRows, { filters, logic, search: debouncedSearch, sortCol, sortDir, columnSchemas: columns })
        const visNames = visibleColumns.map((c) => c.name)
        const content =
          fmt === 'json'
            ? JSON.stringify(matched, null, 2)
            : [
                visNames.join(','),
                ...matched.map((r) => visNames.map((c) => `"${String(r?.[c] ?? '').replace(/"/g, '""')}"`).join(','))
              ].join('\r\n')
        const blob = new Blob([content], { type: fmt === 'json' ? 'application/json' : 'text/csv;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `${explorerData.activeTable || 'filtered'}.${fmt}`
        a.click()
        URL.revokeObjectURL(url)
      } else {
        const headers = buildApiHeaders()
        const resp = await fetch(buildApiUrl('/api/business/explorer/export'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            sourceId: selectedSourceId || undefined,
            tableName: explorerData.activeTable || undefined,
            dbConfig: analysis.dbConfig || undefined,
            filters,
            logic,
            search: debouncedSearch,
            sortCol,
            sortDir,
            visibleColumns: visibleColumns.map((c) => c.name),
            format: fmt
          })
        })
        if (!resp.ok) throw new Error('Export failed')
        const blob = await resp.blob()
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `${explorerData.activeTable || 'dataset'}_filtered.${fmt}`
        a.click()
        URL.revokeObjectURL(url)
      }
    } catch (err) {
      setError(err.message || 'Export failed.')
    } finally {
      setExporting(false)
    }
  }

  const fmtMeta = FORMAT_LABELS[explorerData.formatCategory] || FORMAT_LABELS.tabular
  const FormatIcon = fmtMeta.icon
  const activeFilterCount = filters.filter((f) => f.enabled !== false).length + (debouncedSearch ? 1 : 0)

  const docFilterLines = useMemo(() => {
    if (!explorerData.rawDocument?.content) return []
    const lines = explorerData.rawDocument.content.split('\n')
    const q = debouncedSearch.trim().toLowerCase()
    return lines
      .map((text, idx) => ({ num: idx + 1, text }))
      .filter((item) => !q || item.text.toLowerCase().includes(q))
  }, [explorerData.rawDocument, debouncedSearch])

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-primary">
            <FormatIcon className="w-4 h-4" />
            <span>{mode === 'ai' ? 'AI Studio • Unified Data Explorer' : 'DBSense Business • Unified Data Explorer'}</span>
          </div>
          <h1 className="text-3xl font-black text-white mt-1">
            {explorerData.sourceName || 'Unified Data Explorer'}
          </h1>
          <p className="text-xs sm:text-sm text-gray-400 mt-1">
            {fmtMeta.label} • Showing{' '}
            <strong className="text-white">{explorerData.filteredRecords.toLocaleString()}</strong> of{' '}
            <strong className="text-white">{explorerData.totalRecords.toLocaleString()}</strong> records across{' '}
            <strong className="text-white">{columns.length}</strong> columns
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {headerSlot}
          <button
            type="button"
            onClick={() => handleExport('csv')}
            disabled={exporting || explorerData.filteredRecords === 0}
            className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> Export Filtered CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            disabled={exporting || explorerData.filteredRecords === 0}
            className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
          >
            <FileJson className="w-3.5 h-3.5" /> JSON
          </button>
        </div>
      </div>

      {/* Dataset & Table Navigator + Adaptive View Switcher */}
      <div className="card p-4 border border-white/10 bg-dark-900/70 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {serverDatasets.length > 0 && (
            <div>
              <span className="text-[10px] uppercase text-gray-400 font-semibold block mb-1">Dataset / Source</span>
              <select
                value={selectedSourceId}
                onChange={(e) => {
                  setSelectedSourceId(e.target.value)
                  setSelectedTableName('')
                  setFilters([])
                  setHiddenCols([])
                  setSortCol('')
                  setPage(1)
                }}
                className="bg-dark-800 border border-white/15 rounded-lg px-3 py-1.5 text-white text-xs"
              >
                {serverDatasets.map((d) => (
                  <option key={d.sourceId} value={d.sourceId}>
                    {d.sourceName} ({String(d.sourceType || '').toUpperCase()})
                  </option>
                ))}
              </select>
            </div>
          )}

          {explorerData.tables.length > 0 && (
            <div>
              <span className="text-[10px] uppercase text-gray-400 font-semibold block mb-1">
                Table / Sheet ({explorerData.tables.length})
              </span>
              <select
                value={explorerData.activeTable}
                onChange={(e) => {
                  setSelectedTableName(e.target.value)
                  setFilters([])
                  setHiddenCols([])
                  setSortCol('')
                  setPage(1)
                }}
                className="bg-dark-800 border border-white/15 rounded-lg px-3 py-1.5 text-white text-xs"
              >
                {explorerData.tables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name} ({Number(t.records || 0).toLocaleString()} rows)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* View Mode Switcher tailored by Format */}
        <div className="flex flex-wrap items-center gap-2">
          {explorerData.rawDocument && (
            <button
              type="button"
              onClick={() => setViewMode('document')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 border ${
                viewMode === 'document'
                  ? 'bg-primary text-white border-primary'
                  : 'bg-dark-800 text-gray-300 border-white/10'
              }`}
            >
              <FileText className="w-3.5 h-3.5" /> Document View
            </button>
          )}
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 border ${
              viewMode === 'table'
                ? 'bg-primary text-white border-primary'
                : 'bg-dark-800 text-gray-300 border-white/10'
            }`}
          >
            <Table2 className="w-3.5 h-3.5" /> Data Grid
          </button>
          {(explorerData.rawStructured || explorerData.rows.length > 0) && (
            <button
              type="button"
              onClick={() => setViewMode('tree')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 border ${
                viewMode === 'tree'
                  ? 'bg-primary text-white border-primary'
                  : 'bg-dark-800 text-gray-300 border-white/10'
              }`}
            >
              <FolderTree className="w-3.5 h-3.5" /> Structured Tree
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSchemaOverview((s) => !s)}
            className="button-secondary px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
          >
            Columns &amp; Stats ({columns.length})
            {showSchemaOverview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Collapsible Dataset Column Metadata Overview */}
      {showSchemaOverview && columns.length > 0 && (
        <div className="card p-4 border border-white/10 bg-dark-900/70 space-y-2">
          <div className="text-xs font-bold text-white">Detected Column Types, Uniqueness &amp; Missing Counts</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
            {columns.map((c) => (
              <div key={c.name} className="p-2.5 rounded-lg bg-dark-800/60 border border-white/10 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white truncate">{c.name}</span>
                  <TypeBadge type={c.dataType} />
                </div>
                <div className="text-[11px] text-gray-400 flex items-center justify-between">
                  <span>Unique: {c.uniqueCount}</span>
                  <span>Missing: {c.nullCount}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-400 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Optional Slot (e.g., AI Studio Text-to-SQL panel) */}
      {extraPanel}

      {/* Empty state */}
      {!loading && explorerData.emptyDatabase ? (
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-3">
          <Database className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-lg font-bold text-white">No Dataset Loaded to Explore</h2>
          <p className="text-xs text-gray-400">
            Upload a file (CSV, TSV, Excel, JSON, JSONL, XML, TXT, Markdown, SQL, SQLite, Parquet) or connect a database first.
          </p>
        </div>
      ) : (
        <>
          {/* TEXT / MARKDOWN DOCUMENT VIEWER */}
          {viewMode === 'document' && explorerData.rawDocument && (
            <div className="space-y-4">
              <div className="card p-4 border border-white/10 bg-dark-900/70 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search document lines or highlight terms..."
                    className="w-full bg-dark-800 border border-white/15 rounded-lg pl-8 pr-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-gray-300">
                  <span>Lines: <strong>{explorerData.rawDocument.linesCount}</strong></span>
                  <span>Words: <strong>{explorerData.rawDocument.wordCount}</strong></span>
                  <span>Characters: <strong>{explorerData.rawDocument.charCount}</strong></span>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
                {explorerData.rawDocument.headings?.length > 0 && (
                  <div className="card p-4 border border-white/10 bg-dark-900/70 space-y-2 lg:col-span-1 max-h-[540px] overflow-y-auto">
                    <div className="text-xs font-bold text-white uppercase tracking-wider">Document Outline</div>
                    <div className="space-y-1.5">
                      {explorerData.rawDocument.headings.map((h, i) => (
                        <div
                          key={i}
                          className="text-xs text-gray-300 hover:text-primary cursor-default truncate"
                          style={{ paddingLeft: (h.level - 1) * 10 }}
                        >
                          • {h.text}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div
                  className={`card p-5 border border-white/10 bg-dark-900/70 max-h-[600px] overflow-y-auto ${
                    explorerData.rawDocument.headings?.length > 0 ? 'lg:col-span-3' : 'lg:col-span-4'
                  }`}
                >
                  {explorerData.rawDocument.format === 'markdown' && !debouncedSearch ? (
                    <div className="markdown-body text-sm">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{explorerData.rawDocument.content}</ReactMarkdown>
                    </div>
                  ) : (
                    <div className="space-y-1 font-mono text-xs">
                      {docFilterLines.slice(0, 600).map((ln) => (
                        <div key={ln.num} className="flex gap-3 hover:bg-white/5 px-2 py-0.5 rounded">
                          <span className="text-gray-500 select-none w-10 text-right shrink-0">{ln.num}</span>
                          <span className="text-gray-200 whitespace-pre-wrap break-words">
                            {highlightDocText(ln.text, debouncedSearch)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ADVANCED COLUMN FILTER BUILDER (shown for Tabular / Structured / Database) */}
          {viewMode !== 'document' && (
            <>
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Filter className="w-4 h-4 text-primary" />
                    <h2 className="text-sm font-bold text-white">Dynamic Column Filter Builder</h2>
                    {activeFilterCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-primary/20 text-primary border border-primary/30 text-[10px] font-bold">
                        {activeFilterCount} active
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {filters.length > 1 && (
                      <div className="inline-flex rounded-lg border border-white/15 overflow-hidden">
                        {['AND', 'OR'].map((op) => (
                          <button
                            key={op}
                            type="button"
                            onClick={() => setLogic(op)}
                            className={`px-2.5 py-1 text-[11px] font-bold ${
                              logic === op ? 'bg-primary text-white' : 'bg-dark-800 text-gray-300'
                            }`}
                          >
                            Match {op}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => addFilterRule()}
                      disabled={columns.length === 0}
                      className="button-primary px-3 py-1.5 text-xs font-bold flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Condition
                    </button>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        onClick={resetAllFilters}
                        className="px-3 py-1.5 rounded-lg bg-dark-800 hover:bg-dark-700 border border-white/10 text-xs text-gray-300 flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> Reset All
                      </button>
                    )}
                  </div>
                </div>

                {/* Search + Column Visibility Controls */}
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value)
                        setPage(1)
                      }}
                      placeholder="Quick search across all visible & hidden columns..."
                      className="w-full bg-dark-800 border border-white/15 rounded-lg pl-8 pr-3 py-2 text-white"
                    />
                  </div>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowColControls((v) => !v)}
                      className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Columns className="w-3.5 h-3.5" />
                      Columns ({visibleColumns.length}/{columns.length})
                    </button>
                    {showColControls && (
                      <div className="absolute right-0 mt-2 w-64 max-h-72 overflow-y-auto card p-3 bg-dark-900 border border-white/15 shadow-2xl z-30 space-y-1.5">
                        <div className="flex items-center justify-between pb-1.5 border-b border-white/10 text-[11px] font-bold text-white">
                          <span>Toggle Columns</span>
                          <button type="button" onClick={() => setHiddenCols([])} className="text-primary hover:underline">
                            Show All
                          </button>
                        </div>
                        {columns.map((c) => {
                          const visible = !hiddenCols.includes(c.name)
                          return (
                            <label key={c.name} className="flex items-center justify-between gap-2 text-xs text-gray-200 cursor-pointer py-0.5">
                              <span className="flex items-center gap-2 truncate">
                                <input
                                  type="checkbox"
                                  checked={visible}
                                  onChange={() =>
                                    setHiddenCols((prev) =>
                                      visible ? [...prev, c.name] : prev.filter((x) => x !== c.name)
                                    )
                                  }
                                />
                                <span className="truncate">{c.name}</span>
                              </span>
                              <TypeBadge type={c.dataType} />
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Individual Typed Filter Rules */}
                {filters.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    {filters.map((rule, idx) => {
                      const colMeta = columns.find((c) => c.name === rule.column) || columns[0]
                      const colType = colMeta?.dataType || 'string'
                      const ops = OPERATORS_BY_TYPE[colType] || OPERATORS_BY_TYPE.string
                      const needsNoValue = ['is_empty', 'is_not_empty', 'is_true', 'is_false'].includes(rule.operator)
                      const isMulti = ['in', 'not_in'].includes(rule.operator)

                      return (
                        <div
                          key={rule.id}
                          className={`p-3 rounded-xl border flex flex-col gap-2 text-xs ${
                            rule.enabled
                              ? 'bg-dark-800/60 border-white/15'
                              : 'bg-dark-800/20 border-white/5 opacity-60'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={(e) => updateFilterRule(rule.id, { enabled: e.target.checked })}
                              title="Enable / disable condition"
                            />
                            {idx > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary font-bold text-[10px]">
                                {logic}
                              </span>
                            )}

                            <select
                              value={rule.column}
                              onChange={(e) => updateFilterRule(rule.id, { column: e.target.value })}
                              className="bg-dark-900 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                            >
                              {columns.map((c) => (
                                <option key={c.name} value={c.name}>
                                  {c.name} ({c.dataType})
                                </option>
                              ))}
                            </select>

                            <select
                              value={rule.operator}
                              onChange={(e) => updateFilterRule(rule.id, { operator: e.target.value })}
                              className="bg-dark-900 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                            >
                              {ops.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>

                            {!needsNoValue && !isMulti && (
                              <>
                                <input
                                  type={colType === 'date' && rule.operator !== 'eq' ? 'date' : 'text'}
                                  list={`vals_${rule.id}`}
                                  value={rule.value}
                                  onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
                                  placeholder={
                                    colType === 'number'
                                      ? 'e.g. 7 or 100M'
                                      : colType === 'date'
                                      ? 'YYYY-MM-DD or YYYY'
                                      : 'Enter value...'
                                  }
                                  className="flex-1 min-w-[140px] bg-dark-900 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                                />
                                {colMeta?.sampleValues?.length > 0 && (
                                  <datalist id={`vals_${rule.id}`}>
                                    {colMeta.sampleValues.slice(0, 20).map((sv) => (
                                      <option key={sv} value={sv} />
                                    ))}
                                  </datalist>
                                )}

                                {rule.operator === 'between' && (
                                  <>
                                    <span className="text-gray-400 font-semibold">and</span>
                                    <input
                                      type={colType === 'date' ? 'date' : 'text'}
                                      value={rule.valueEnd}
                                      onChange={(e) => updateFilterRule(rule.id, { valueEnd: e.target.value })}
                                      placeholder={colType === 'date' ? 'YYYY-MM-DD' : 'Max value...'}
                                      className="flex-1 min-w-[120px] bg-dark-900 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                                    />
                                  </>
                                )}
                              </>
                            )}

                            <button
                              type="button"
                              onClick={() => removeFilterRule(rule.id)}
                              className="ml-auto p-1.5 text-gray-400 hover:text-red-400"
                              title="Remove filter condition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {/* Categorical Multi-Select Value Pills */}
                          {isMulti && colMeta?.sampleValues?.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pl-6">
                              {colMeta.sampleValues.slice(0, 24).map((val) => {
                                const selected = (rule.values || []).includes(val)
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => toggleCategoricalMultiVal(rule.id, val)}
                                    className={`px-2 py-0.5 rounded-full text-[11px] border transition ${
                                      selected
                                        ? 'bg-primary text-white border-primary font-bold'
                                        : 'bg-dark-900 text-gray-300 border-white/10 hover:border-white/30'
                                    }`}
                                  >
                                    {val}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* FILTERED DATA INSIGHTS (Calculated Live Over Filtered Subset) */}
              {columns.length > 0 && (
                <div className="card p-5 border border-primary/25 bg-dark-900/70 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-white flex items-center gap-2">
                        <Calculator className="w-4 h-4 text-primary" />
                        Filtered Data Insights ({explorerData.filteredRecords.toLocaleString()} matching records)
                      </h2>
                      <p className="text-xs text-gray-400 mt-0.5">
                        Select any column to compute Sum, Average, Median, Min, and Max strictly from filtered rows—or compare across categories.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <select
                        value={summaryMetricCol}
                        onChange={(e) => setSummaryMetricCol(e.target.value)}
                        className="bg-dark-800 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                      >
                        {columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            Metric: {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={groupByCol}
                        onChange={(e) => setGroupByCol(e.target.value)}
                        className="bg-dark-800 border border-white/15 rounded-lg px-2.5 py-1.5 text-white"
                      >
                        <option value="">No Group Comparison</option>
                        {columns
                          .filter((c) => c.name !== summaryMetricCol)
                          .map((c) => (
                            <option key={c.name} value={c.name}>
                              Compare by: {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>

                  {explorerData.metricSummary && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                        <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                          <div className="text-[10px] uppercase text-gray-400 font-semibold">Filtered Rows</div>
                          <div className="text-lg font-black text-white mt-0.5">
                            {explorerData.metricSummary.matchingRows.toLocaleString()}
                          </div>
                        </div>
                        {explorerData.metricSummary.numeric ? (
                          <>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Total (Sum)</div>
                              <div className="text-lg font-black text-emerald-400 mt-0.5">
                                {explorerData.metricSummary.numeric.sum.toLocaleString()}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Average</div>
                              <div className="text-lg font-black text-white mt-0.5">
                                {explorerData.metricSummary.numeric.avg.toLocaleString()}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Median</div>
                              <div className="text-lg font-black text-white mt-0.5">
                                {explorerData.metricSummary.numeric.median !== null
                                  ? explorerData.metricSummary.numeric.median.toLocaleString()
                                  : '—'}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Minimum</div>
                              <div className="text-lg font-black text-white mt-0.5">
                                {explorerData.metricSummary.numeric.min.toLocaleString()}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Maximum</div>
                              <div className="text-lg font-black text-white mt-0.5">
                                {explorerData.metricSummary.numeric.max.toLocaleString()}
                              </div>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Non-Empty</div>
                              <div className="text-lg font-black text-white mt-0.5">
                                {explorerData.metricSummary.nonNullCount.toLocaleString()}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Missing</div>
                              <div className="text-lg font-black text-amber-400 mt-0.5">
                                {explorerData.metricSummary.missingCount.toLocaleString()}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-dark-800/60 border border-white/10">
                              <div className="text-[10px] uppercase text-gray-400 font-semibold">Unique Values</div>
                              <div className="text-lg font-black text-white mt-0.5">
                                {explorerData.metricSummary.uniqueCount ?? '—'}
                              </div>
                            </div>
                          </>
                        )}
                      </div>

                      {explorerData.metricSummary.grouped?.length > 0 && (
                        <div className="overflow-x-auto pt-1">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="text-gray-400 border-b border-white/10">
                                <th className="py-1.5 pr-4">{groupByCol}</th>
                                <th className="py-1.5 pr-4">Count</th>
                                <th className="py-1.5 pr-4">Sum ({summaryMetricCol})</th>
                                <th className="py-1.5 pr-4">Average</th>
                                <th className="py-1.5 pr-4">Min / Max</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/5 font-mono text-gray-200">
                              {explorerData.metricSummary.grouped.map((g) => (
                                <tr key={g.group}>
                                  <td className="py-1.5 pr-4 font-sans font-semibold text-white">{g.group}</td>
                                  <td className="py-1.5 pr-4">{g.count}</td>
                                  <td className="py-1.5 pr-4 text-emerald-400">{g.sum?.toLocaleString()}</td>
                                  <td className="py-1.5 pr-4">{g.avg !== null ? g.avg.toLocaleString() : '—'}</td>
                                  <td className="py-1.5 pr-4">
                                    {g.min !== null ? `${g.min.toLocaleString()} / ${g.max.toLocaleString()}` : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* STRUCTURED TREE VIEW (JSON / JSONL / XML / Record Objects) */}
              {viewMode === 'tree' && (
                <div className="card p-5 border border-white/10 bg-dark-900/70 max-h-[600px] overflow-y-auto space-y-2">
                  <div className="text-xs font-bold text-white mb-2 flex items-center gap-2">
                    <FolderTree className="w-4 h-4 text-primary" />
                    Interactive Structured Inspector
                  </div>
                  <JsonTreeNode
                    label={explorerData.activeTable || 'root'}
                    value={explorerData.rawStructured && activeFilterCount === 0 ? explorerData.rawStructured : explorerData.rows}
                    depth={0}
                  />
                </div>
              )}

              {/* DATA TABLE GRID */}
              {viewMode === 'table' && (
                <div className="card border border-white/10 bg-dark-900/70 overflow-hidden">
                  <div className="overflow-x-auto">
                    {loading ? (
                      <div className="p-10 flex items-center justify-center gap-2 text-xs text-gray-400">
                        <Loader2 className="w-4 h-4 animate-spin text-primary" /> Querying records &amp; computing summaries...
                      </div>
                    ) : explorerData.rows.length === 0 ? (
                      <div className="p-10 text-center text-xs text-gray-400 space-y-2">
                        <div>No records match your active filter criteria.</div>
                        {activeFilterCount > 0 && (
                          <button type="button" onClick={resetAllFilters} className="text-primary underline font-semibold">
                            Clear active filters
                          </button>
                        )}
                      </div>
                    ) : (
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-white/10 bg-dark-800/60 text-gray-300">
                            <th className="py-2.5 px-3 text-[10px] text-gray-500 font-mono">#</th>
                            {visibleColumns.map((col) => {
                              const sorted = sortCol === col.name
                              return (
                                <th key={col.name} className="py-2.5 px-3 whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => handleSortHeader(col.name)}
                                    className="inline-flex items-center gap-1.5 font-bold text-white hover:text-primary"
                                  >
                                    <span>{col.name}</span>
                                    <TypeBadge type={col.dataType} />
                                    {sorted ? (
                                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-primary" /> : <ArrowDown className="w-3 h-3 text-primary" />
                                    ) : (
                                      <ArrowUpDown className="w-3 h-3 opacity-35" />
                                    )}
                                  </button>
                                </th>
                              )
                            })}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5 text-gray-200">
                          {explorerData.rows.map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-white/[0.03] transition-colors">
                              <td className="py-2 px-3 text-[11px] text-gray-500 font-mono">
                                {(explorerData.page - 1) * explorerData.pageSize + rIdx + 1}
                              </td>
                              {visibleColumns.map((col) => {
                                const val = row?.[col.name]
                                const missing = isNullishValue(val)
                                const neg = !missing && col.dataType === 'number' && String(val).trim().startsWith('-')
                                return (
                                  <td
                                    key={col.name}
                                    className={`py-2 px-3 max-w-[260px] truncate font-mono ${
                                      missing
                                        ? 'text-amber-400/70 italic'
                                        : neg
                                        ? 'text-rose-400'
                                        : 'text-gray-200'
                                    }`}
                                    title={missing ? 'NULL / Empty' : String(val)}
                                  >
                                    {missing ? 'NULL' : String(val)}
                                  </td>
                                )
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  {/* Pagination Footer */}
                  <div className="px-4 py-3 border-t border-white/10 bg-dark-800/40 flex flex-wrap items-center justify-between gap-3 text-xs text-gray-400">
                    <div className="flex items-center gap-2">
                      <span>Rows per page:</span>
                      <select
                        value={pageSize}
                        onChange={(e) => {
                          setPageSize(Number(e.target.value))
                          setPage(1)
                        }}
                        className="bg-dark-900 border border-white/15 rounded px-2 py-1 text-white text-xs"
                      >
                        {[10, 25, 50, 100].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-2">
                      <span>
                        Page <strong className="text-white">{explorerData.page}</strong> of{' '}
                        <strong className="text-white">{explorerData.totalPages}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        disabled={explorerData.page <= 1}
                        className="p-1.5 rounded bg-dark-900 border border-white/10 text-white disabled:opacity-30"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPage((p) => Math.min(explorerData.totalPages, p + 1))}
                        disabled={explorerData.page >= explorerData.totalPages}
                        className="p-1.5 rounded bg-dark-900 border border-white/10 text-white disabled:opacity-30"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
