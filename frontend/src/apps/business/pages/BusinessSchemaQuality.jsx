import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ShieldCheck,
  Table as TableIcon,
  GitBranch,
  Database,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ArrowRight,
  Code2,
  Copy,
  Check,
  Eye,
  X
} from 'lucide-react'
import { apiPost } from '../../../shared/lib/apiClient'
import Mermaid from '../../../shared/components/Mermaid'
import { useBusinessFilters } from '../context/BusinessFilterContext'

export default function BusinessSchemaQuality() {
  const { activeSourceId, catalogSources, refreshCatalog } = useBusinessFilters()
  const [refreshing, setRefreshing] = useState(false)
  const [expandedDdl, setExpandedDdl] = useState({})
  const [copiedTable, setCopiedTable] = useState(null)
  const [diagTable, setDiagTable] = useState('')
  const [diagProfile, setDiagProfile] = useState(null)
  const [diagLoading, setDiagLoading] = useState(false)
  const [contextRow, setContextRow] = useState(null)

  useEffect(() => {
    refreshCatalog()
  }, [refreshCatalog])

  const connectedSources = catalogSources.filter((s) => s.connection_status === 'connected')
  const activeSource = connectedSources.find((s) => s.sourceId === activeSourceId) || connectedSources[0] || null

  const loadCellDiagnostics = async (srcId, tblName) => {
    if (!srcId || !tblName) return
    setDiagLoading(true)
    try {
      const res = await apiPost('/api/business/analytics/eda', {
        sourceId: srcId,
        tableName: tblName,
        sampleLimit: 1500
      })
      if (res.data?.profile) {
        setDiagProfile(res.data.profile)
      }
    } catch {
      setDiagProfile(null)
    } finally {
      setDiagLoading(false)
    }
  }

  useEffect(() => {
    const firstTbl = activeSource?.profiling_summary?.tables?.[0]?.tableName
    if (activeSource?.sourceId && firstTbl) {
      setDiagTable((prev) => prev || firstTbl)
    }
  }, [activeSource?.sourceId, activeSource?.profiling_summary])

  useEffect(() => {
    if (activeSource?.sourceId && diagTable) {
      loadCellDiagnostics(activeSource.sourceId, diagTable)
    }
  }, [activeSource?.sourceId, diagTable])

  const handleRefreshAnalysis = async () => {
    if (!activeSource || refreshing) return
    setRefreshing(true)
    try {
      await apiPost(`/api/business/catalog/${activeSource.sourceId}/analyze`, {})
      await refreshCatalog()
      if (diagTable) await loadCellDiagnostics(activeSource.sourceId, diagTable)
    } finally {
      setRefreshing(false)
    }
  }

  const handleCopyDdl = async (tblName, ddl) => {
    try {
      await navigator.clipboard.writeText(ddl)
      setCopiedTable(tblName)
      setTimeout(() => setCopiedTable(null), 1800)
    } catch {}
  }

  if (!activeSource) {
    return (
      <div className="p-6 lg:p-8 max-w-6xl mx-auto">
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-4">
          <Database className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-xl font-bold text-white">No Registered Dataset in Active Source Registry</h2>
          <p className="text-sm text-gray-400">
            Upload files or connect a database/warehouse on the Main Page first to inspect schema, relationships, and quality metrics.
          </p>
          <Link to="/" className="button-primary inline-flex px-5 py-2.5 text-xs font-bold">
            Return to Main Page (Data Management)
          </Link>
        </div>
      </div>
    )
  }

  const quality = activeSource.quality_report || {}
  const profilingTables = activeSource.profiling_summary?.tables || []
  const schemaTables = activeSource.schema_metadata?.tables || []
  const relationships = activeSource.relationships || []
  const mermaidErDiagram = activeSource.schema_metadata?.mermaidErDiagram || ''
  const circularDeps = activeSource.schema_metadata?.circularDependencies || []

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            Unified Business Analysis Engine
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Schema, Relationships &amp; Data Quality</h1>
          <p className="text-sm text-gray-400 mt-1">
            Source: <strong className="text-white">{activeSource.sourceName}</strong> ({activeSource.sourceType}) •{' '}
            {profilingTables.length} table(s) profiled
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={handleRefreshAnalysis}
            disabled={refreshing}
            className="button-secondary px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing...' : 'Re-Run Quality & Profiling'}
          </button>
          <Link to="/business-intel" className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5">
            Dashboard <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>

      {/* Quality Score Overview */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <div className="card p-5 border border-primary/30 bg-dark-900/70 md:col-span-2 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-gray-400 uppercase">Composite Quality Score</span>
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
          </div>
          <div className="text-4xl font-black text-white my-2">
            {quality.overallScore !== undefined ? `${quality.overallScore}%` : '—'}
          </div>
          <div className="text-[11px] text-gray-400">
            Formula: {quality.formula || '0.45 * Completeness + 0.25 * Uniqueness + 0.15 * Consistency + 0.15 * Validity'}
          </div>
        </div>

        <div className="card p-5 border border-white/10 bg-dark-900/70 md:col-span-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Object.entries(quality.breakdown || {}).map(([metric, val]) => (
            <div key={metric} className="p-3 rounded-lg bg-dark-800/50 border border-white/10">
              <div className="text-[11px] uppercase text-gray-400 font-semibold">{metric}</div>
              <div className="text-2xl font-black text-white mt-1">{val}%</div>
            </div>
          ))}
        </div>
      </div>

      {/* Discovered Relationships & Interactive ER Diagram */}
      <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-primary" /> Entity-Relationship Architecture &amp; Joins ({relationships.length})
          </h2>
          {circularDeps.length > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30 text-[11px] font-bold">
              {circularDeps.length} Circular Join Path(s) Detected
            </span>
          )}
        </div>

        {mermaidErDiagram && (
          <div className="p-4 rounded-xl bg-dark-950/60 border border-white/10 overflow-x-auto">
            <Mermaid chart={mermaidErDiagram} />
          </div>
        )}

        {relationships.length === 0 ? (
          <p className="text-xs text-gray-400">Single-table source or no cross-table foreign keys inferred.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {relationships.map((r, idx) => (
              <div key={idx} className="p-3 rounded-lg bg-dark-800/50 border border-white/10 text-xs font-mono text-gray-200 flex items-center justify-between">
                <span>
                  {r.from_table}.{r.from_column} → {r.to_table}.{r.to_column}
                </span>
                <span className="text-[10px] text-emerald-500 font-sans font-bold">
                  {Math.round((r.confidence || 0.85) * 100)}%
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* WHAT & WHERE Bad-Cell Quality Diagnostics */}
      <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-500" /> Precision WHAT &amp; WHERE Cell Diagnostics
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Exact row coordinates and primary keys for null cells, string-masked numbers, or duplicate records.
            </p>
          </div>
          {profilingTables.length > 0 && (
            <select
              value={diagTable}
              onChange={(e) => setDiagTable(e.target.value)}
              className="bg-dark-800 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white"
            >
              {profilingTables.map((t) => (
                <option key={t.tableName} value={t.tableName}>
                  Inspect: {t.tableName}
                </option>
              ))}
            </select>
          )}
        </div>

        {diagLoading ? (
          <p className="text-xs text-gray-400">Scanning sample rows for cell-level anomalies...</p>
        ) : !diagProfile || (diagProfile.cellDiagnostics || []).length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-emerald-500">
            <CheckCircle2 className="w-4 h-4" /> Zero cell-level formatting or null anomalies found in {diagTable || 'active table'} sample.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="text-gray-400 border-b border-white/10">
                  <th className="py-2 pr-3">Where (Row #)</th>
                  <th className="py-2 pr-3">Column</th>
                  <th className="py-2 pr-3">Issue (What)</th>
                  <th className="py-2 pr-3">Raw Value</th>
                  <th className="py-2 pr-3">Inspect Row</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-gray-200">
                {diagProfile.cellDiagnostics.slice(0, 20).map((cell, idx) => (
                  <tr key={idx}>
                    <td className="py-2 pr-3 font-mono text-primary font-bold">Row #{cell.rowIndex}</td>
                    <td className="py-2 pr-3 font-mono">{cell.column}</td>
                    <td className="py-2 pr-3">
                      <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-bold uppercase">
                        {cell.issueType}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-gray-400">{String(cell.badValue ?? 'NULL')}</td>
                    <td className="py-2 pr-3">
                      <button
                        onClick={() => setContextRow(cell)}
                        className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-[11px] font-semibold text-white flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" /> Row Context
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quality Issues */}
      <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-500" /> Data Quality Findings ({(quality.issues || []).length})
        </h2>
        {(quality.issues || []).length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-emerald-500">
            <CheckCircle2 className="w-4 h-4" /> No completeness, uniqueness, validity, or outlier anomalies detected.
          </div>
        ) : (
          <div className="space-y-2">
            {quality.issues.slice(0, 15).map((iss, idx) => (
              <div key={idx} className="p-3 rounded-lg bg-dark-800/40 border border-white/10 text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="uppercase px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-500">
                    {iss.category}
                  </span>
                  <span className="text-gray-200">{iss.message}</span>
                </div>
                <span className="font-mono text-gray-400">{iss.metric}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Table & Column Profiling */}
      <div className="space-y-4">
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <TableIcon className="w-4 h-4 text-primary" /> Push-Down Schema &amp; Column Profiling
        </h2>
        {profilingTables.map((tbl) => {
          const meta = schemaTables.find((m) => m.name === tbl.tableName) || {}
          const ddl = meta.ddl || ''
          const showDdl = Boolean(expandedDdl[tbl.tableName])
          return (
          <div key={tbl.tableName} className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">{tbl.tableName}</h3>
                {meta.domainTag && (
                  <span className="px-2 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/30 text-[10px] font-bold uppercase">
                    {meta.domainTag}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-gray-400">
                  {tbl.rowCount.toLocaleString()} rows • {tbl.columnCount} cols • {tbl.duplicateCount || 0} duplicate keys
                </span>
                {ddl && (
                  <button
                    onClick={() => setExpandedDdl((prev) => ({ ...prev, [tbl.tableName]: !prev[tbl.tableName] }))}
                    className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-gray-200 flex items-center gap-1"
                  >
                    <Code2 className="w-3 h-3" /> {showDdl ? 'Hide DDL' : 'View DDL'}
                  </button>
                )}
              </div>
            </div>
            {showDdl && ddl && (
              <div className="relative p-3 rounded-lg bg-dark-950/80 border border-white/10">
                <button
                  onClick={() => handleCopyDdl(tbl.tableName, ddl)}
                  className="absolute top-2 right-2 px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-[10px] text-white flex items-center gap-1"
                >
                  {copiedTable === tbl.tableName ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedTable === tbl.tableName ? 'Copied' : 'Copy SQL'}
                </button>
                <pre className="text-[11px] font-mono text-emerald-400 overflow-x-auto pr-20">{ddl}</pre>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="text-gray-400 border-b border-white/10">
                    <th className="py-2 pr-4">Column</th>
                    <th className="py-2 pr-4">Semantic / Raw Type</th>
                    <th className="py-2 pr-4">Missing %</th>
                    <th className="py-2 pr-4">Distinct</th>
                    <th className="py-2 pr-4">Range / Statistics</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 font-mono text-gray-300">
                  {(tbl.columns || []).map((c) => (
                    <tr key={c.name}>
                      <td className="py-1.5 pr-4 font-semibold text-white">
                        {c.name} {c.pk ? <span className="text-[10px] text-primary ml-1">PK</span> : ''}
                      </td>
                      <td className="py-1.5 pr-4 text-sky-500">
                        {c.semanticType} ({c.rawType})
                      </td>
                      <td className="py-1.5 pr-4">{c.missingPct}%</td>
                      <td className="py-1.5 pr-4">{c.distinctCount}</td>
                      <td className="py-1.5 pr-4">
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
          )
        })}
      </div>

      {/* Row Context Modal */}
      {contextRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="card max-w-xl w-full p-5 bg-dark-900 border border-white/15 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <h3 className="text-sm font-bold text-white">
                Row Context — Row #{contextRow.rowIndex} ({contextRow.column})
              </h3>
              <button onClick={() => setContextRow(null)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-amber-400 font-semibold">
              Issue: {contextRow.issueType} — {contextRow.detail} (Value: {String(contextRow.badValue ?? 'NULL')})
            </div>
            <pre className="p-3 rounded-lg bg-dark-950 border border-white/10 text-[11px] font-mono text-gray-200 max-h-72 overflow-auto">
              {JSON.stringify(contextRow.rowContext || {}, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  )
}
