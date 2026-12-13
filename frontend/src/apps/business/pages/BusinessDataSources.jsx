import React, { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  FileSpreadsheet,
  Snowflake,
  Database,
  HardDrive,
  UploadCloud,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
  RefreshCw,
  ArrowRight,
  ShieldCheck,
  Table as TableIcon,
  GitBranch,
  FileJson,
  BarChart2,
  Eye,
  AlertTriangle
} from 'lucide-react'
import { apiGet, apiPost, buildApiUrl, buildApiHeaders } from '../../../shared/lib/apiClient'
import { createAnalysisForDataset, completeAnalysis, saveAnalysis, clearAnalysis } from '../../../shared/lib/analysisState'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import ExcelWorkbookImporter from '../components/ExcelWorkbookImporter'

const CATEGORY_TABS = [
  { id: 'files', label: '1. Upload Files', icon: UploadCloud },
  { id: 'database', label: '2. Connect Database', icon: Database },
  { id: 'warehouse', label: '3. Connect Cloud Warehouse', icon: Snowflake },
  { id: 'analytical', label: '4. Connect Analytical Engine', icon: HardDrive }
]

const FILE_FORMAT_SUBTABS = [
  { id: 'excel', label: 'Excel (.xlsx / .xls)' },
  { id: 'csv', label: 'CSV (.csv)' },
  { id: 'tsv', label: 'TSV (.tsv)' },
  { id: 'json', label: 'JSON (.json)' },
  { id: 'jsonl', label: 'JSONL (.jsonl)' },
  { id: 'xml', label: 'XML (.xml)' },
  { id: 'text', label: 'Text / Markdown (.txt / .md)' },
  { id: 'sql', label: 'SQL Dump (.sql)' },
  { id: 'sqlite', label: 'SQLite (.db / .sqlite)' },
  { id: 'parquet', label: 'Parquet (.parquet)' }
]

export default function BusinessDataSources({ embedded = false }) {
  const navigate = useNavigate()
  const {
    setActiveConnectionId,
    selectedSourceIds,
    toggleSelectedSource,
    setSingleActiveSource,
    catalogSources,
    refreshCatalog,
    sourceCompatibility
  } = useBusinessFilters()

  const [categoryTab, setCategoryTab] = useState('files')
  const [fileSubTab, setFileSubTab] = useState('excel')
  const [warehouseSubTab, setWarehouseSubTab] = useState('snowflake')
  const [workbooks, setWorkbooks] = useState([])
  const [statusBanner, setStatusBanner] = useState(null)

  // File ingestion states (CSV, JSON, SQL, SQLite, Parquet)
  const [fileIngesting, setFileIngesting] = useState(false)
  const [replaceExistingOnFile, setReplaceExistingOnFile] = useState(true)

  // Relational DB form (PostgreSQL / MySQL / External SQLite)
  const [dbForm, setDbForm] = useState({
    name: 'Production Analytics DB',
    sourceType: 'postgresql',
    host: 'localhost',
    port: '5432',
    dbName: 'analytics',
    username: '',
    password: '',
    filename: ''
  })

  // Snowflake form
  const [sfForm, setSfForm] = useState({
    name: 'Snowflake Production',
    account: '',
    username: '',
    password: '',
    warehouse: '',
    database: '',
    schema: 'PUBLIC',
    role: ''
  })

  // BigQuery form
  const [bqForm, setBqForm] = useState({
    name: 'BigQuery Analytics',
    projectId: '',
    datasetId: '',
    location: 'US',
    serviceAccountJson: ''
  })

  // DuckDB form
  const [duckForm, setDuckForm] = useState({
    name: 'DuckDB Analytical Source',
    filePath: ''
  })
  const [duckUploading, setDuckUploading] = useState(false)

  // Loading states
  const [testingSource, setTestingSource] = useState(false)
  const [connectingSource, setConnectingSource] = useState(false)
  const [busySourceId, setBusySourceId] = useState(null)

  // Detail inspector drawer (Profiling / Quality / Preview / Tables)
  const [inspectedSource, setInspectedSource] = useState(null)
  const [previewTableData, setPreviewTableData] = useState(null) // { table, rows }

  const refreshAll = useCallback(async () => {
    await refreshCatalog()
    try {
      const wbRes = await apiGet('/api/business/excel/workbooks')
      setWorkbooks(wbRes.data?.workbooks || [])
    } catch {}
  }, [refreshCatalog])

  useEffect(() => {
    refreshAll()
  }, [refreshAll])

  const commitAnalysisStateFromSource = (source, customDetails) => {
    clearAnalysis()
    const draft = createAnalysisForDataset('Custom Upload', {
      ...(customDetails || {}),
      name: source.sourceName,
      dbConfig: {
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        connectionId: source.connectionId || null
      }
    })
    const completed = completeAnalysis(draft)
    saveAnalysis(completed)
    setActiveConnectionId(source.connectionId || null)
    setSingleActiveSource(source.sourceId)
  }

  // ─── General File Upload (CSV, JSON, SQL, SQLite, Parquet) ───────────────

  const handleGeneralFileUpload = async (file) => {
    if (!file) return
    setFileIngesting(true)
    setStatusBanner(null)

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('replaceExisting', String(replaceExistingOnFile))

      const headers = buildApiHeaders()
      delete headers['Content-Type']

      const resp = await fetch(buildApiUrl(`/api/business/ingest/${fileSubTab}`), {
        method: 'POST',
        headers,
        body: formData
      })
      const data = await resp.json()
      if (!resp.ok || !data.success) {
        throw new Error(data.error || `Failed to ingest ${fileSubTab.toUpperCase()} file.`)
      }

      commitAnalysisStateFromSource(data.source, data.customDetails)
      await refreshAll()

      setStatusBanner({
        type: 'success',
        text: `Ingested "${data.source.sourceName}" (${data.source.available_tables?.length || 0} table(s), Quality Score: ${data.source.quality_report?.overallScore ?? '—'}%). Unified schema, profiling, and BI analytics are ready!`
      })
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.message })
    } finally {
      setFileIngesting(false)
    }
  }

  // ─── Database / Warehouse / DuckDB Test & Connect ─────────────────────────

  const getActiveConnectorPayload = () => {
    if (categoryTab === 'database') {
      const { name, sourceType, ...config } = dbForm
      return { name, sourceType, config }
    }
    if (categoryTab === 'warehouse') {
      if (warehouseSubTab === 'snowflake') {
        const { name, ...config } = sfForm
        return { name, sourceType: 'snowflake', config }
      }
      const { name, ...config } = bqForm
      return { name, sourceType: 'bigquery', config }
    }
    if (categoryTab === 'analytical') {
      const { name, ...config } = duckForm
      return { name, sourceType: 'duckdb', config }
    }
    return null
  }

  const handleTestConnection = async () => {
    const payload = getActiveConnectorPayload()
    if (!payload) return
    setTestingSource(true)
    setStatusBanner(null)
    try {
      const resp = await apiPost('/api/business/sources/test', payload, { timeout: 30000 })
      if (!resp.data?.success) throw new Error(resp.data?.error || 'Connection test failed.')
      setStatusBanner({ type: 'success', text: resp.data.message || 'Connection test succeeded.' })
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setTestingSource(false)
    }
  }

  const handleConnectAndAnalyze = async () => {
    const payload = getActiveConnectorPayload()
    if (!payload) return
    setConnectingSource(true)
    setStatusBanner(null)
    try {
      const resp = await apiPost('/api/business/sources/connect', payload, { timeout: 60000 })
      const data = resp.data
      if (!data?.success) throw new Error(data?.error || 'Failed to connect source.')

      commitAnalysisStateFromSource(data.source, data.customDetails)
      await refreshAll()

      setStatusBanner({
        type: 'success',
        text: `Connected & profiled "${data.source.sourceName}" (${data.source.available_tables?.length || 0} table(s), Quality Score: ${data.source.quality_report?.overallScore ?? '—'}%). Ready in BI Dashboard, Copilot & Trend Intelligence!`
      })
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setConnectingSource(false)
    }
  }

  const handleDuckDbFileUpload = async (file) => {
    if (!file) return
    setDuckUploading(true)
    setStatusBanner(null)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const headers = buildApiHeaders()
      delete headers['Content-Type']

      const resp = await fetch(buildApiUrl('/api/business/duckdb/upload'), {
        method: 'POST',
        headers,
        body: formData
      })
      const data = await resp.json()
      if (!resp.ok || !data.success) throw new Error(data.error || 'Upload failed.')

      setDuckForm((prev) => ({
        ...prev,
        name: prev.name === 'DuckDB Analytical Source' ? file.name : prev.name,
        filePath: data.filePath
      }))
      setStatusBanner({ type: 'success', text: `Staged "${file.name}" for DuckDB. Click "Connect, Profile & Activate".` })
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.message })
    } finally {
      setDuckUploading(false)
    }
  }

  const handleBigQueryJsonUpload = async (file) => {
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      setBqForm((prev) => ({
        ...prev,
        projectId: prev.projectId || parsed.project_id || '',
        serviceAccountJson: text
      }))
      setStatusBanner({
        type: 'success',
        text: `Loaded service-account credentials for GCP project '${parsed.project_id || 'Unknown'}'. Encrypted server-side only.`
      })
    } catch {
      setStatusBanner({ type: 'error', text: 'Invalid JSON service-account key file.' })
    }
  }

  // ─── Catalog Actions ──────────────────────────────────────────────────────

  const handleReAnalyzeSource = async (sourceId) => {
    setBusySourceId(sourceId)
    setStatusBanner(null)
    try {
      const resp = await apiPost(`/api/business/catalog/${sourceId}/analyze`, {}, { timeout: 60000 })
      if (resp.data?.source) {
        commitAnalysisStateFromSource(resp.data.source, resp.data.customDetails)
        if (inspectedSource?.sourceId === sourceId) setInspectedSource(resp.data.source)
      }
      await refreshAll()
      setStatusBanner({ type: 'success', text: 'Re-analyzed schema, data profiling, quality score & RAG index cleanly.' })
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setBusySourceId(null)
    }
  }

  const handlePreviewTable = async (sourceId, tableName) => {
    setBusySourceId(sourceId)
    try {
      const resp = await apiGet(`/api/business/catalog/${sourceId}/preview?table=${encodeURIComponent(tableName)}&limit=25`)
      setPreviewTableData({ table: resp.data?.table || tableName, rows: resp.data?.rows || [] })
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setBusySourceId(null)
    }
  }

  const handleDeleteCatalogSource = async (sourceId) => {
    setBusySourceId(sourceId)
    try {
      const headers = buildApiHeaders()
      const resp = await fetch(buildApiUrl(`/api/business/catalog/${sourceId}`), {
        method: 'DELETE',
        headers
      })
      if (!resp.ok) throw new Error('Failed to disconnect source.')
      if (inspectedSource?.sourceId === sourceId) {
        setInspectedSource(null)
        setPreviewTableData(null)
      }
      await refreshAll()
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.message })
    } finally {
      setBusySourceId(null)
    }
  }

  return (
    <div className={embedded ? 'space-y-6' : 'p-6 lg:p-8 max-w-7xl mx-auto space-y-6'}>
      {/* Header (shown only when standalone) */}
      {!embedded && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-primary">
              Unified Business Data Hub
            </span>
            <h1 className="text-3xl font-black text-white mt-1">Connect &amp; Manage Business Data</h1>
            <p className="text-sm text-gray-400 mt-1">
              Ingest files, relational databases, cloud warehouses, or analytical engines into one shared Business Analysis Engine.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => navigate('/insights')}
              className="button-secondary px-3.5 py-2 text-xs font-semibold"
            >
              Trend Intelligence
            </button>
            <button
              onClick={() => navigate('/business-intel')}
              className="button-primary px-4 py-2 text-xs font-bold"
            >
              Open BI Dashboard <ArrowRight className="w-4 h-4 ml-1.5" />
            </button>
          </div>
        </div>
      )}

      {statusBanner && (
        <div
          className={`flex items-start gap-3 p-4 rounded-xl border text-sm ${
            statusBanner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
              : 'bg-red-500/10 border-red-500/30 text-red-500'
          }`}
        >
          {statusBanner.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          )}
          <span className="flex-1">{statusBanner.text}</span>
        </div>
      )}

      {/* 4 Organized Category Tabs */}
      <div className="flex flex-wrap gap-2">
        {CATEGORY_TABS.map((tab) => {
          const Icon = tab.icon
          const active = categoryTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => {
                setCategoryTab(tab.id)
                setStatusBanner(null)
              }}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold border transition-all ${
                active
                  ? 'bg-primary text-white border-primary shadow-lg shadow-red-900/20'
                  : 'bg-dark-900 text-gray-300 border-white/10 hover:border-white/25'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* CATEGORY 1: UPLOAD FILES */}
      {categoryTab === 'files' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {FILE_FORMAT_SUBTABS.map((sub) => (
              <button
                key={sub.id}
                onClick={() => {
                  setFileSubTab(sub.id)
                  setStatusBanner(null)
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                  fileSubTab === sub.id
                    ? 'bg-primary/20 border-primary text-white'
                    : 'bg-dark-900/70 border-white/10 text-gray-400 hover:text-white'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {fileSubTab === 'excel' ? (
            <ExcelWorkbookImporter
              onStatusChange={setStatusBanner}
              onImportSuccess={async ({ data }) => {
                if (data?.source) {
                  commitAnalysisStateFromSource(data.source, data.customDetails)
                }
                await refreshAll()
              }}
            />
          ) : (
            <div className="card p-6 border border-white/10 bg-dark-900/70 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <FileJson className="w-5 h-5 text-primary" />
                    Upload {FILE_FORMAT_SUBTABS.find((f) => f.id === fileSubTab)?.label}
                  </h2>
                  <p className="text-xs text-gray-400 mt-1">
                    {fileSubTab === 'parquet'
                      ? 'Validated via DuckDB PAR1 reader and registered directly into the Common Analysis Engine.'
                      : 'Ingested into your isolated workspace engine, profiled automatically, and indexed for Copilot & BI.'}
                  </p>
                </div>

                <label className="button-primary cursor-pointer px-4 py-2.5 text-sm font-semibold inline-flex items-center gap-2">
                  {fileIngesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
                  {fileIngesting ? 'Ingesting & Analyzing...' : `Select .${fileSubTab} File`}
                  <input
                    type="file"
                    accept={
                      fileSubTab === 'sqlite'
                        ? '.db,.sqlite,.sqlite3'
                        : fileSubTab === 'jsonl'
                        ? '.jsonl,.ndjson'
                        : fileSubTab === 'text'
                        ? '.txt,.md,.markdown'
                        : `.${fileSubTab}`
                    }
                    className="hidden"
                    disabled={fileIngesting}
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ''
                      handleGeneralFileUpload(f)
                    }}
                  />
                </label>
              </div>

              {fileSubTab !== 'parquet' && fileSubTab !== 'sqlite' && (
                <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={replaceExistingOnFile}
                    onChange={(e) => setReplaceExistingOnFile(e.target.checked)}
                    className="accent-primary"
                  />
                  Replace previous workspace SQLite tables on import (uncheck to keep multi-table workspace combined)
                </label>
              )}
            </div>
          )}

          {fileSubTab === 'excel' && workbooks.length > 0 && (
            <div className="card p-5 border border-white/10 bg-dark-900/70">
              <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-primary" /> Recent Imported Workbooks
              </h3>
              <div className="space-y-2">
                {workbooks.slice(0, 4).map((wb) => (
                  <div key={wb.id} className="flex flex-wrap items-center justify-between gap-2 text-xs p-3 rounded-lg bg-dark-800/50 border border-white/10">
                    <div>
                      <span className="font-semibold text-white">{wb.filename}</span>
                      <span className="text-gray-400 ml-2">
                        ({wb.sheetCount} sheets: {wb.sheets?.map((s) => `${s.tableName} [${s.rowCount}]`).join(', ')})
                      </span>
                    </div>
                    <span className="text-gray-500">{new Date(wb.createdAt).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* CATEGORY 2: CONNECT DATABASE (PostgreSQL, MySQL, External SQLite) */}
      {categoryTab === 'database' && (
        <div className="card p-6 border border-white/10 bg-dark-900/70 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <Database className="w-5 h-5 text-primary" /> Relational Database Connection
              </h2>
              <p className="text-xs text-gray-400 mt-1">
                PostgreSQL, MySQL, or server SQLite via read-only SELECT enforcement and AES-256-GCM encrypted credentials.
              </p>
            </div>
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Connection Name</label>
              <input value={dbForm.name} onChange={(e) => setDbForm({ ...dbForm, name: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Database Engine</label>
              <select
                value={dbForm.sourceType}
                onChange={(e) =>
                  setDbForm({
                    ...dbForm,
                    sourceType: e.target.value,
                    port: e.target.value === 'mysql' ? '3306' : e.target.value === 'postgresql' ? '5432' : ''
                  })
                }
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                <option value="postgresql">PostgreSQL</option>
                <option value="mysql">MySQL</option>
                <option value="external_sqlite">SQLite (File Path)</option>
              </select>
            </div>

            {dbForm.sourceType === 'external_sqlite' ? (
              <div>
                <label className="block text-xs text-gray-400 mb-1">SQLite File Path *</label>
                <input
                  placeholder="C:\data\business.db"
                  value={dbForm.filename}
                  onChange={(e) => setDbForm({ ...dbForm, filename: e.target.value })}
                  className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white font-mono text-xs"
                />
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Host *</label>
                  <input value={dbForm.host} onChange={(e) => setDbForm({ ...dbForm, host: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Port</label>
                  <input value={dbForm.port} onChange={(e) => setDbForm({ ...dbForm, port: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Database Name *</label>
                  <input value={dbForm.dbName} onChange={(e) => setDbForm({ ...dbForm, dbName: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Username *</label>
                  <input value={dbForm.username} onChange={(e) => setDbForm({ ...dbForm, username: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Password</label>
                  <input type="password" value={dbForm.password} onChange={(e) => setDbForm({ ...dbForm, password: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
              </>
            )}
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button onClick={handleTestConnection} disabled={testingSource || connectingSource} className="button-secondary px-4 py-2 text-xs font-semibold">
              {testingSource ? 'Testing...' : 'Test Connection'}
            </button>
            <button onClick={handleConnectAndAnalyze} disabled={testingSource || connectingSource} className="button-primary px-5 py-2 text-xs font-bold">
              {connectingSource ? 'Connecting, Profiling & Indexing...' : 'Connect, Profile & Activate'}
            </button>
          </div>
        </div>
      )}

      {/* CATEGORY 3: CONNECT CLOUD WAREHOUSE (Snowflake & BigQuery) */}
      {categoryTab === 'warehouse' && (
        <div className="space-y-4">
          <div className="flex gap-2">
            <button
              onClick={() => setWarehouseSubTab('snowflake')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border ${
                warehouseSubTab === 'snowflake' ? 'bg-primary/20 border-primary text-white' : 'bg-dark-900 border-white/10 text-gray-400'
              }`}
            >
              Snowflake
            </button>
            <button
              onClick={() => setWarehouseSubTab('bigquery')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border ${
                warehouseSubTab === 'bigquery' ? 'bg-primary/20 border-primary text-white' : 'bg-dark-900 border-white/10 text-gray-400'
              }`}
            >
              Google BigQuery
            </button>
          </div>

          {warehouseSubTab === 'snowflake' ? (
            <div className="card p-6 border border-white/10 bg-dark-900/70 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <Snowflake className="w-5 h-5 text-sky-400" /> Snowflake Cloud Data Warehouse
                  </h2>
                  <p className="text-xs text-gray-400 mt-1">
                    Push-down schema, profiling &amp; read-only BI queries with 30s timeout and encrypted credentials.
                  </p>
                </div>
                <ShieldCheck className="w-5 h-5 text-emerald-500" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Connection Name</label>
                  <input value={sfForm.name} onChange={(e) => setSfForm({ ...sfForm, name: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Account Identifier *</label>
                  <input placeholder="xy12345.us-east-1" value={sfForm.account} onChange={(e) => setSfForm({ ...sfForm, account: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Username *</label>
                  <input value={sfForm.username} onChange={(e) => setSfForm({ ...sfForm, username: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Password *</label>
                  <input type="password" value={sfForm.password} onChange={(e) => setSfForm({ ...sfForm, password: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Warehouse</label>
                  <input placeholder="COMPUTE_WH" value={sfForm.warehouse} onChange={(e) => setSfForm({ ...sfForm, warehouse: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Database</label>
                  <input placeholder="ANALYTICS_DB" value={sfForm.database} onChange={(e) => setSfForm({ ...sfForm, database: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Schema</label>
                  <input value={sfForm.schema} onChange={(e) => setSfForm({ ...sfForm, schema: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Role (optional)</label>
                  <input placeholder="ANALYST_ROLE" value={sfForm.role} onChange={(e) => setSfForm({ ...sfForm, role: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button onClick={handleTestConnection} disabled={testingSource || connectingSource} className="button-secondary px-4 py-2 text-xs font-semibold">
                  {testingSource ? 'Testing...' : 'Test Connection'}
                </button>
                <button onClick={handleConnectAndAnalyze} disabled={testingSource || connectingSource} className="button-primary px-5 py-2 text-xs font-bold">
                  {connectingSource ? 'Connecting & Profiling...' : 'Connect, Profile & Activate'}
                </button>
              </div>
            </div>
          ) : (
            <div className="card p-6 border border-white/10 bg-dark-900/70 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <Database className="w-5 h-5 text-blue-400" /> Google BigQuery Connector
                  </h2>
                  <p className="text-xs text-gray-400 mt-1">
                    Standard SQL with 100 MB per-query cost safeguard (`maximumBytesBilled`) and encrypted service-account storage.
                  </p>
                </div>
                <ShieldCheck className="w-5 h-5 text-emerald-500" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Connection Name</label>
                  <input value={bqForm.name} onChange={(e) => setBqForm({ ...bqForm, name: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">GCP Project ID *</label>
                  <input placeholder="my-gcp-analytics-project" value={bqForm.projectId} onChange={(e) => setBqForm({ ...bqForm, projectId: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Dataset ID (optional)</label>
                  <input placeholder="retail_mart" value={bqForm.datasetId} onChange={(e) => setBqForm({ ...bqForm, datasetId: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1">Location</label>
                  <input placeholder="US" value={bqForm.location} onChange={(e) => setBqForm({ ...bqForm, location: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-400">Service Account JSON Key (encrypted on backend, never exposed in browser storage)</label>
                  <label className="text-xs text-primary hover:underline cursor-pointer font-semibold">
                    Load .json Key File
                    <input type="file" accept=".json" className="hidden" onChange={(e) => handleBigQueryJsonUpload(e.target.files?.[0])} />
                  </label>
                </div>
                <textarea
                  rows={4}
                  placeholder='{"type":"service_account","project_id":"...","private_key":"...","client_email":"..."}'
                  value={bqForm.serviceAccountJson}
                  onChange={(e) => setBqForm({ ...bqForm, serviceAccountJson: e.target.value })}
                  className="w-full bg-dark-800/60 border border-white/15 rounded-lg p-3 text-xs font-mono text-gray-200"
                />
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button onClick={handleTestConnection} disabled={testingSource || connectingSource} className="button-secondary px-4 py-2 text-xs font-semibold">
                  {testingSource ? 'Testing...' : 'Test BigQuery Connection'}
                </button>
                <button onClick={handleConnectAndAnalyze} disabled={testingSource || connectingSource} className="button-primary px-5 py-2 text-xs font-bold">
                  {connectingSource ? 'Connecting & Profiling...' : 'Connect, Profile & Activate'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* CATEGORY 4: CONNECT ANALYTICAL ENGINE (DuckDB) */}
      {categoryTab === 'analytical' && (
        <div className="card p-6 border border-white/10 bg-dark-900/70 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-amber-500" /> DuckDB Local Analytical Engine
              </h2>
              <p className="text-xs text-gray-400 mt-1">
                Vectorized zero-copy querying over `.duckdb`/`.ddb` databases and large `.parquet` or `.csv` files without loading tables into memory.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Source Name</label>
              <input value={duckForm.name} onChange={(e) => setDuckForm({ ...duckForm, name: e.target.value })} className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white" />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Server File Path or Upload (.duckdb / .parquet / .csv)</label>
              <div className="flex gap-2">
                <input
                  placeholder="C:\data\warehouse.duckdb or sales.parquet"
                  value={duckForm.filePath}
                  onChange={(e) => setDuckForm({ ...duckForm, filePath: e.target.value })}
                  className="flex-1 bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white font-mono text-xs"
                />
                <label className="button-secondary px-3 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap">
                  {duckUploading ? 'Uploading...' : 'Upload File'}
                  <input
                    type="file"
                    accept=".duckdb,.ddb,.parquet,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ''
                      handleDuckDbFileUpload(f)
                    }}
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button onClick={handleTestConnection} disabled={testingSource || connectingSource} className="button-secondary px-4 py-2 text-xs font-semibold">
              {testingSource ? 'Testing...' : 'Test DuckDB Source'}
            </button>
            <button onClick={handleConnectAndAnalyze} disabled={testingSource || connectingSource} className="button-primary px-5 py-2 text-xs font-bold">
              {connectingSource ? 'Connecting & Profiling...' : 'Connect, Profile & Activate'}
            </button>
          </div>
        </div>
      )}

      {/* CENTRAL SOURCE & ANALYSIS MANAGEMENT OVERVIEW */}
      <div className="card p-6 border border-white/10 bg-dark-900/70 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <BarChart2 className="w-5 h-5 text-primary" /> Central Data-Source &amp; Analysis Catalog ({catalogSources.length})
            </h2>
            <p className="text-xs text-gray-400">
              Every file, database, warehouse, and DuckDB source feeds the unified Schema, Profiling, Quality, Copilot &amp; BI engine.
            </p>
          </div>
          <button onClick={refreshAll} className="text-xs text-gray-400 hover:text-white flex items-center gap-1">
            <RefreshCw className="w-3.5 h-3.5" /> Refresh Catalog
          </button>
        </div>

        {selectedSourceIds.length > 1 && !sourceCompatibility.compatible && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-500 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{sourceCompatibility.warning}</span>
          </div>
        )}

        {catalogSources.length === 0 ? (
          <p className="text-xs text-gray-500 py-4 text-center">
            No unified sources registered in this workspace yet. Upload a file or connect a database/warehouse above.
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {catalogSources.map((src) => {
              const isSelected = selectedSourceIds.includes(src.sourceId)
              const isSuperseded = src.connection_status === 'superseded'
              const qualityScore = src.quality_report?.overallScore
              const totalRows = src.profiling_summary?.totalRows ?? 0
              const totalCols = src.profiling_summary?.totalColumns ?? 0

              return (
                <div
                  key={src.sourceId}
                  className={`p-4 rounded-xl border space-y-3 transition-all ${
                    isSelected
                      ? 'bg-primary/10 border-primary/40'
                      : isSuperseded
                      ? 'bg-dark-800/30 border-white/5 opacity-60'
                      : 'bg-dark-800/50 border-white/10'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-2 cursor-pointer font-bold text-sm text-white">
                          <input
                            type="checkbox"
                            disabled={isSuperseded}
                            checked={isSelected}
                            onChange={() => toggleSelectedSource(src.sourceId)}
                            className="accent-primary"
                          />
                          {src.sourceName}
                        </label>
                        <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-white/10 text-gray-300 font-semibold">
                          {src.sourceType}
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded font-bold uppercase ${
                            src.analysisStatus === 'completed'
                              ? 'bg-emerald-500/20 text-emerald-500'
                              : src.analysisStatus === 'error'
                              ? 'bg-red-500/20 text-red-500'
                              : 'bg-amber-500/20 text-amber-500'
                          }`}
                        >
                          {src.analysisStatus}
                        </span>
                        {isSuperseded && (
                          <span className="text-[10px] px-2 py-0.5 rounded bg-gray-500/20 text-gray-400 uppercase">
                            Replaced
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-gray-400">
                        {src.available_tables?.length || 0} table(s) • {totalRows.toLocaleString()} rows • {totalCols} cols •{' '}
                        {src.relationships?.length || 0} relationship(s)
                        {qualityScore !== undefined && (
                          <span className="ml-2 font-bold text-emerald-500">Quality: {qualityScore}%</span>
                        )}
                      </div>
                      {src.last_synced_at && (
                        <div className="text-[10px] text-gray-500">
                          Synced: {new Date(src.last_synced_at).toLocaleString()}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!isSuperseded && (
                        <>
                          <button
                            onClick={() => {
                              setInspectedSource(inspectedSource?.sourceId === src.sourceId ? null : src)
                              setPreviewTableData(null)
                            }}
                            title="Inspect schema, profiling & quality"
                            className="px-2.5 py-1 rounded bg-dark-900 border border-white/15 text-xs text-gray-300 hover:text-white flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" /> Inspect
                          </button>
                          <button
                            onClick={() => handleReAnalyzeSource(src.sourceId)}
                            disabled={busySourceId === src.sourceId}
                            title="Refresh metadata & re-analyze"
                            className="p-1.5 rounded bg-dark-900 border border-white/15 text-gray-300 hover:text-white"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${busySourceId === src.sourceId ? 'animate-spin' : ''}`} />
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => handleDeleteCatalogSource(src.sourceId)}
                        disabled={busySourceId === src.sourceId}
                        title="Disconnect & remove source"
                        className="p-1.5 rounded text-gray-400 hover:text-red-500 hover:bg-red-500/10"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Source Profile / Quality / Preview Drawer */}
        {inspectedSource && (
          <div className="mt-4 p-5 rounded-xl border border-primary/30 bg-dark-950/40 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Schema, Profiling &amp; Quality Report: {inspectedSource.sourceName}
                </h3>
                {inspectedSource.quality_report?.formula && (
                  <p className="text-[11px] text-gray-400">
                    Quality Formula: {inspectedSource.quality_report.formula}
                  </p>
                )}
              </div>
              {inspectedSource.quality_report?.breakdown && (
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-dark-900 border border-white/10 text-gray-300">
                    Completeness: {inspectedSource.quality_report.breakdown.completeness}%
                  </span>
                  <span className="px-2 py-0.5 rounded bg-dark-900 border border-white/10 text-gray-300">
                    Uniqueness: {inspectedSource.quality_report.breakdown.uniqueness}%
                  </span>
                  <span className="px-2 py-0.5 rounded bg-dark-900 border border-white/10 text-gray-300">
                    Consistency: {inspectedSource.quality_report.breakdown.consistency}%
                  </span>
                  <span className="px-2 py-0.5 rounded bg-dark-900 border border-white/10 text-gray-300">
                    Validity: {inspectedSource.quality_report.breakdown.validity}%
                  </span>
                </div>
              )}
            </div>

            {/* Profiled Tables */}
            <div className="space-y-3">
              {(inspectedSource.profiling_summary?.tables || []).map((tbl) => (
                <div key={tbl.tableName} className="p-3.5 rounded-lg border border-white/10 bg-dark-900/60 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-white flex items-center gap-2">
                      <TableIcon className="w-3.5 h-3.5 text-primary" />
                      {tbl.tableName}
                      <span className="font-normal text-gray-400">
                        ({tbl.rowCount.toLocaleString()} rows • {tbl.columnCount} cols • {tbl.duplicateCount || 0} dup keys)
                      </span>
                    </div>
                    <button
                      onClick={() => handlePreviewTable(inspectedSource.sourceId, tbl.tableName)}
                      className="text-[11px] px-2.5 py-1 rounded bg-primary/15 border border-primary/30 text-primary hover:bg-primary hover:text-white font-semibold"
                    >
                      Preview Rows
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead>
                        <tr className="text-gray-400 border-b border-white/10">
                          <th className="py-1.5 pr-3">Column</th>
                          <th className="py-1.5 pr-3">Type</th>
                          <th className="py-1.5 pr-3">Missing</th>
                          <th className="py-1.5 pr-3">Distinct</th>
                          <th className="py-1.5 pr-3">Range / Stats</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-gray-300 font-mono">
                        {(tbl.columns || []).map((c) => (
                          <tr key={c.name}>
                            <td className="py-1 pr-3 font-semibold text-white">{c.name}</td>
                            <td className="py-1 pr-3 text-sky-500">{c.semanticType} ({c.rawType})</td>
                            <td className="py-1 pr-3">{c.missingPct}% ({c.missingCount})</td>
                            <td className="py-1 pr-3">{c.distinctCount}</td>
                            <td className="py-1 pr-3">
                              {c.stats?.min !== undefined && c.stats?.min !== null
                                ? `min ${c.stats.min} | avg ${c.stats.avg} | max ${c.stats.max}`
                                : c.stats?.minDate
                                ? `${c.stats.minDate} → ${c.stats.maxDate}`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>

            {previewTableData && (
              <div className="border border-white/10 rounded-lg overflow-hidden bg-dark-900">
                <div className="px-3 py-2 bg-dark-800/60 text-xs font-bold text-white border-b border-white/10">
                  Live Table Preview: {previewTableData.table} ({previewTableData.rows.length} rows)
                </div>
                <div className="overflow-x-auto max-h-56">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead className="bg-dark-800/40 text-gray-400">
                      <tr>
                        {Object.keys(previewTableData.rows[0] || {}).map((k) => (
                          <th key={k} className="px-3 py-1.5 border-b border-white/10 whitespace-nowrap">{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 text-gray-300">
                      {previewTableData.rows.map((r, idx) => (
                        <tr key={idx}>
                          {Object.keys(previewTableData.rows[0] || {}).map((k) => (
                            <td key={k} className="px-3 py-1 whitespace-nowrap">
                              {r[k] === null || r[k] === undefined ? 'null' : String(r[k])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
