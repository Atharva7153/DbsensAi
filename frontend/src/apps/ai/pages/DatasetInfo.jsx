import React, { useState, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import {
  Info, Database, Table, Columns, AlertTriangle, Calculator,
  Copy, GitCompare, Sparkles, RefreshCw, CheckCircle2, FileWarning
} from 'lucide-react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiPost } from '../../../shared/lib/apiClient'
import { loadAnalysis, DATASETS, isCustomDatasetKey } from '../../../shared/lib/analysisState'

function corrColor(val) {
  if (val === null || val === undefined || isNaN(val)) return 'rgba(255,255,255,0.03)'
  const abs = Math.min(1, Math.abs(val))
  if (val >= 0) return `rgba(16, 185, 129, ${0.12 + abs * 0.65})`
  return `rgba(239, 68, 68, ${0.12 + abs * 0.65})`
}

export default function DatasetInfo() {
  const [analysis] = useState(() => loadAnalysis())
  const currentDatasetKey = analysis.datasetKey || 'E-Commerce Dataset'
  const isBuiltInDemo = Boolean(DATASETS[currentDatasetKey])
  const isCustom = isCustomDatasetKey(currentDatasetKey) || (!isBuiltInDemo && Boolean(analysis.customData || analysis.tables?.length))
  const datasetMeta = isCustom ? null : (DATASETS[currentDatasetKey] || DATASETS['E-Commerce Dataset'])
  const allTables = useMemo(() => analysis.tables || analysis.customData?.tables || datasetMeta?.tables || [], [analysis, datasetMeta])

  const [selectedTableName, setSelectedTableName] = useState('')
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [previewTab, setPreviewTab] = useState('head') // head | tail | sample
  const [corrMethod, setCorrMethod] = useState('pearson') // pearson | spearman
  const [colFilter, setColFilter] = useState('')
  const [aiSummary, setAiSummary] = useState('')
  const [loadingAi, setLoadingAi] = useState(false)

  useEffect(() => {
    if (allTables.length > 0 && !selectedTableName) {
      const tableWithRows = allTables.find(t => t.sampleRows && t.sampleRows.length > 0) || allTables[0]
      setSelectedTableName(tableWithRows.name)
    }
  }, [allTables, selectedTableName])

  const selectedTable = useMemo(() => allTables.find(t => t.name === selectedTableName) || allTables[0], [allTables, selectedTableName])
  const sampleRows = useMemo(() => selectedTable?.sampleRows || analysis.customData?.sampleRows || [], [selectedTable, analysis])

  const fetchProfile = async () => {
    if (!selectedTableName && sampleRows.length === 0) return
    setLoading(true)
    setError('')
    setAiSummary('')
    try {
      const res = await apiPost('/api/eda/profile', {
        table_name: isCustom ? selectedTableName : undefined,
        data: sampleRows,
        db_config: analysis.dbConfig || analysis.customData?.dbConfig || undefined
      })
      if (res.data?.success) {
        setProfile(res.data)
      } else {
        setError(res.data?.error || res.data?.detail || 'Failed to load dataset profile.')
      }
    } catch (err) {
      setError(err.response?.data?.error || err.response?.data?.detail || err.message || 'Failed to compute EDA profile.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (selectedTableName || sampleRows.length > 0) {
      fetchProfile()
    }
  }, [selectedTableName])

  const generateAiSummary = async () => {
    if (!profile) return
    setLoadingAi(true)
    try {
      const res = await apiPost('/api/eda/ai-summary', {
        profile,
        table_name: selectedTableName || analysis.dataset || 'Dataset'
      })
      if (res.data?.success) {
        setAiSummary(res.data.summary)
      } else {
        setAiSummary('Could not generate AI summary: ' + (res.data?.error || res.data?.detail || 'Unknown error'))
      }
    } catch (err) {
      setAiSummary('AI summary unavailable: ' + (err.response?.data?.error || err.response?.data?.detail || err.message))
    } finally {
      setLoadingAi(false)
    }
  }

  const previewRows = useMemo(() => {
    if (!profile?.preview) return []
    return profile.preview[previewTab] || []
  }, [profile, previewTab])

  const filteredColumnTypes = useMemo(() => {
    const cols = profile?.column_types || []
    if (!colFilter.trim()) return cols
    const q = colFilter.toLowerCase()
    return cols.filter(c => c.name.toLowerCase().includes(q) || c.semantic_type.toLowerCase().includes(q))
  }, [profile, colFilter])

  const corrMatrix = useMemo(() => {
    if (!profile?.correlation) return []
    return corrMethod === 'spearman' ? profile.correlation.spearman : profile.correlation.pearson
  }, [profile, corrMethod])

  const sortedCorrPairs = useMemo(() => {
    const pairs = [...(profile?.correlation?.top_pairs || [])]
    pairs.sort((a, b) => {
      const va = Math.abs(corrMethod === 'spearman' ? (a.spearman ?? 0) : (a.pearson ?? 0))
      const vb = Math.abs(corrMethod === 'spearman' ? (b.spearman ?? 0) : (b.pearson ?? 0))
      return vb - va
    })
    return pairs
  }, [profile, corrMethod])

  return (
    <div className="p-8 pb-20 max-w-7xl mx-auto w-full space-y-8">
      {/* Header */}
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="glass-dark p-6 rounded-2xl border border-white/10">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/20 text-primary border border-primary/30 text-xs font-semibold mb-3">
              <Info className="w-3.5 h-3.5" />
              <span>7-Point Exploratory Data Analysis (EDA)</span>
            </div>
            <h1 className="text-3xl font-bold text-white mb-1">Dataset Info &amp; Statistical Profile</h1>
            <p className="text-sm text-gray-400">
              Complete Python-computed answers to the 7 foundational data science questions for <strong className="text-white">{selectedTableName || analysis.dataset}</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {allTables.length > 1 && (
              <select
                value={selectedTableName}
                onChange={(e) => setSelectedTableName(e.target.value)}
                className="bg-dark-800 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-primary"
              >
                {allTables.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            )}
            <button
              onClick={fetchProfile}
              disabled={loading}
              className="button-secondary text-sm py-2.5"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              onClick={generateAiSummary}
              disabled={loadingAi || !profile}
              className="button-primary text-sm py-2.5"
            >
              <Sparkles className={`w-4 h-4 ${loadingAi ? 'animate-spin' : ''}`} />
              {loadingAi ? 'Summarizing...' : 'AI Data Scientist Readout'}
            </button>
          </div>
        </div>
      </motion.div>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-sm">
          {error}
        </div>
      )}

      {aiSummary && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="glass-dark p-6 rounded-2xl border border-primary/30 bg-primary/5">
          <h2 className="text-lg font-bold text-white mb-3 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-primary" /> AI Data Scientist Readout
          </h2>
          <div className="prose prose-invert max-w-none text-sm">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{aiSummary}</ReactMarkdown>
          </div>
        </motion.div>
      )}

      {loading && !profile && (
        <div className="glass-dark p-12 rounded-2xl border border-white/10 text-center text-gray-400">
          <RefreshCw className="w-8 h-8 animate-spin mx-auto mb-3 text-primary" />
          Computing exact Pandas profile across dataset...
        </div>
      )}

      {profile && (
        <div className="space-y-8">
          {/* 1. How Big Is the Data? */}
          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Database className="w-5 h-5 text-primary" /> 1. How Big Is the Data?
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="glass-dark p-5 rounded-2xl border border-primary/30">
                <p className="text-xs uppercase text-gray-400 font-semibold">Total Rows</p>
                <p className="text-3xl font-bold text-white mt-1">{profile.size.rows.toLocaleString()}</p>
                <p className="text-xs text-gray-500 mt-1">{profile.size.total_cells.toLocaleString()} total cells</p>
              </div>
              <div className="glass-dark p-5 rounded-2xl border border-secondary/30">
                <p className="text-xs uppercase text-gray-400 font-semibold">Total Columns</p>
                <p className="text-3xl font-bold text-white mt-1">{profile.size.columns}</p>
                <p className="text-xs text-gray-500 mt-1">
                  {profile.size.semantic_counts.numeric} Numeric · {profile.size.semantic_counts.categorical} Cat
                </p>
              </div>
              <div className="glass-dark p-5 rounded-2xl border border-accent/30">
                <p className="text-xs uppercase text-gray-400 font-semibold">Memory Footprint</p>
                <p className="text-3xl font-bold text-white mt-1">
                  {profile.size.memory_mb >= 1 ? `${profile.size.memory_mb} MB` : `${profile.size.memory_kb} KB`}
                </p>
                <p className="text-xs text-gray-500 mt-1">In-memory DataFrame size</p>
              </div>
              <div className="glass-dark p-5 rounded-2xl border border-white/10">
                <p className="text-xs uppercase text-gray-400 font-semibold">Missing &amp; Duplicate Rate</p>
                <p className="text-3xl font-bold text-white mt-1">{profile.missing.total_missing_pct}%</p>
                <p className="text-xs text-gray-500 mt-1">{profile.duplicates.duplicate_rows} duplicate rows ({profile.duplicates.duplicate_pct}%)</p>
              </div>
            </div>
          </section>

          {/* 2. How Does the Data Look Like? */}
          <section className="glass-dark p-6 rounded-2xl border border-white/10 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Table className="w-5 h-5 text-secondary" /> 2. How Does the Data Look Like?
              </h2>
              <div className="flex bg-dark-900 p-1 rounded-xl border border-white/10 text-xs">
                {[
                  { id: 'head', label: 'First 10 (Head)' },
                  { id: 'tail', label: 'Last 10 (Tail)' },
                  { id: 'sample', label: 'Random 10 Sample' }
                ].map(tab => (
                  <button
                    key={tab.id}
                    onClick={() => setPreviewTab(tab.id)}
                    className={`px-3 py-1.5 rounded-lg font-semibold transition-all ${
                      previewTab === tab.id ? 'bg-secondary text-white' : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto border border-white/10 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-dark-900 text-gray-300 border-b border-white/10">
                  <tr>
                    {(profile.preview.columns || []).map(col => (
                      <th key={col} className="px-3 py-2.5 font-semibold whitespace-nowrap">{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {previewRows.length === 0 ? (
                    <tr>
                      <td colSpan={Math.max(1, (profile.preview.columns || []).length)} className="px-4 py-6 text-center text-gray-500">
                        No rows found in this table.
                      </td>
                    </tr>
                  ) : (
                    previewRows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-white/5">
                        {(profile.preview.columns || []).map(col => {
                          const val = row[col]
                          const isNull = val === null || val === undefined
                          return (
                            <td key={col} className={`px-3 py-2 whitespace-nowrap max-w-[220px] truncate ${isNull ? 'text-red-400 italic' : 'text-gray-200'}`}>
                              {isNull ? 'NULL' : String(val)}
                            </td>
                          )
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 3. What Is the Data Type of Columns? */}
          <section className="glass-dark p-6 rounded-2xl border border-white/10 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Columns className="w-5 h-5 text-primary" /> 3. What Is the Data Type of Columns?
              </h2>
              <input
                type="text"
                value={colFilter}
                onChange={(e) => setColFilter(e.target.value)}
                placeholder="Filter columns..."
                className="bg-dark-900 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-primary"
              />
            </div>

            <div className="overflow-x-auto border border-white/10 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-dark-900 text-gray-300 border-b border-white/10">
                  <tr>
                    <th className="px-4 py-2.5">Column</th>
                    <th className="px-4 py-2.5">Pandas Dtype</th>
                    <th className="px-4 py-2.5">Semantic Type</th>
                    <th className="px-4 py-2.5">Unique Values</th>
                    <th className="px-4 py-2.5">Sample Values</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredColumnTypes.map(col => (
                    <tr key={col.name} className="hover:bg-white/5">
                      <td className="px-4 py-2.5 font-semibold text-white">{col.name}</td>
                      <td className="px-4 py-2.5 font-mono text-gray-400">{col.raw_dtype}</td>
                      <td className="px-4 py-2.5">
                        <span className="px-2 py-0.5 rounded bg-primary/15 text-primary border border-primary/30 text-[11px]">
                          {col.semantic_type}
                        </span>
                        {col.dirty_numeric && (
                          <span className="ml-2 px-2 py-0.5 rounded bg-yellow-500/15 text-yellow-300 border border-yellow-500/30 text-[10px]">
                            Dirty Numeric Text
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-gray-300">{col.unique_count} ({col.unique_pct}%)</td>
                      <td className="px-4 py-2.5 text-gray-400 font-mono truncate max-w-[260px]">
                        {col.sample_values.map(v => String(v)).join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 4. Are There Missing Values? */}
          <section className="glass-dark p-6 rounded-2xl border border-white/10 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-yellow-400" /> 4. Are There Missing Values?
              </h2>
              <span className="text-xs px-3 py-1 rounded-full bg-dark-900 border border-white/10 text-gray-300">
                {profile.missing.columns_with_missing} of {profile.size.columns} columns have nulls ({profile.missing.total_missing_cells} missing cells)
              </span>
            </div>

            {profile.missing.columns_with_missing === 0 ? (
              <div className="p-4 rounded-xl bg-green-500/10 border border-green-500/30 text-green-300 text-sm flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5" /> Zero missing values detected across all columns!
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={profile.missing.columns.filter(c => c.missing_count > 0).slice(0, 12)}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey="column" stroke="rgba(255,255,255,0.5)" tick={{ fontSize: 11 }} />
                      <YAxis stroke="rgba(255,255,255,0.5)" unit="%" />
                      <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px' }} />
                      <Bar dataKey="missing_pct" name="Missing %" fill="#f59e0b" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="overflow-x-auto border border-white/10 rounded-xl max-h-[260px]">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-dark-900 text-gray-300 border-b border-white/10 sticky top-0">
                      <tr>
                        <th className="px-3 py-2">Column</th>
                        <th className="px-3 py-2">Missing</th>
                        <th className="px-3 py-2">Recommended Fix</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {profile.missing.columns.filter(c => c.missing_count > 0).map(m => (
                        <tr key={m.column}>
                          <td className="px-3 py-2 font-semibold text-white">{m.column}</td>
                          <td className="px-3 py-2 text-yellow-300">{m.missing_count} ({m.missing_pct}%)</td>
                          <td className="px-3 py-2 text-gray-300">{m.recommended_fix}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>

          {/* 5. How Does the Data Look Mathematically? */}
          <section className="glass-dark p-6 rounded-2xl border border-white/10 space-y-4">
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Calculator className="w-5 h-5 text-accent" /> 5. How Does the Data Look Mathematically?
            </h2>

            {profile.math.numeric.length > 0 && (
              <div className="overflow-x-auto border border-white/10 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-dark-900 text-gray-300 border-b border-white/10">
                    <tr>
                      <th className="px-3 py-2.5">Column</th>
                      <th className="px-3 py-2.5">Mean</th>
                      <th className="px-3 py-2.5">Std</th>
                      <th className="px-3 py-2.5">Min</th>
                      <th className="px-3 py-2.5">25%</th>
                      <th className="px-3 py-2.5">Median</th>
                      <th className="px-3 py-2.5">75%</th>
                      <th className="px-3 py-2.5">Max</th>
                      <th className="px-3 py-2.5">Skew</th>
                      <th className="px-3 py-2.5">IQR Outliers</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {profile.math.numeric.map(m => (
                      <tr key={m.column} className="hover:bg-white/5">
                        <td className="px-3 py-2 font-semibold text-white">{m.column}</td>
                        <td className="px-3 py-2 font-mono text-gray-200">{m.mean}</td>
                        <td className="px-3 py-2 font-mono text-gray-400">{m.std}</td>
                        <td className="px-3 py-2 font-mono text-gray-400">{m.min}</td>
                        <td className="px-3 py-2 font-mono text-gray-400">{m.q25}</td>
                        <td className="px-3 py-2 font-mono text-primary">{m.median}</td>
                        <td className="px-3 py-2 font-mono text-gray-400">{m.q75}</td>
                        <td className="px-3 py-2 font-mono text-gray-200">{m.max}</td>
                        <td className="px-3 py-2">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${Math.abs(m.skewness) > 1 ? 'bg-yellow-500/20 text-yellow-300' : 'bg-white/5 text-gray-400'}`}>
                            {m.skewness}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-gray-300">{m.iqr_outliers}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {profile.math.categorical.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
                {profile.math.categorical.map(c => (
                  <div key={c.column} className="p-3 rounded-xl bg-dark-900/70 border border-white/10 text-xs">
                    <p className="font-bold text-white mb-1">{c.column}</p>
                    <p className="text-gray-400">Unique: <strong className="text-gray-200">{c.unique}</strong> · Non-null: {c.count}</p>
                    <p className="text-gray-400 truncate">Top: <strong className="text-secondary">{c.top}</strong> ({c.top_pct}%)</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 6. Are There Any Duplicate Values? */}
          <section className="glass-dark p-6 rounded-2xl border border-white/10 space-y-4">
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Copy className="w-5 h-5 text-secondary" /> 6. Are There Any Duplicate Values?
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className={`p-4 rounded-xl border ${profile.duplicates.duplicate_rows > 0 ? 'bg-yellow-500/10 border-yellow-500/30' : 'bg-green-500/10 border-green-500/30'}`}>
                <p className="text-xs uppercase font-bold text-gray-300">Exact Duplicate Rows</p>
                <p className="text-2xl font-bold text-white mt-1">
                  {profile.duplicates.duplicate_rows} rows ({profile.duplicates.duplicate_pct}%)
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  {profile.duplicates.duplicate_rows > 0
                    ? 'Removing duplicates is recommended before training ML models to avoid train/test leakage.'
                    : 'Every row in this dataset is unique.'}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-dark-900/70 border border-white/10">
                <p className="text-xs uppercase font-bold text-gray-300">Unique Primary Key Candidates</p>
                <p className="text-sm text-gray-200 mt-2">
                  {profile.duplicates.pk_candidates.length > 0
                    ? profile.duplicates.pk_candidates.join(', ')
                    : 'No single column is 100% unique & non-null.'}
                </p>
              </div>
            </div>

            {profile.duplicates.preview.length > 0 && (
              <div className="overflow-x-auto border border-white/10 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-dark-900 text-gray-300 border-b border-white/10">
                    <tr>
                      {(profile.preview.columns || []).map(col => (
                        <th key={col} className="px-3 py-2">{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {profile.duplicates.preview.map((row, idx) => (
                      <tr key={idx}>
                        {(profile.preview.columns || []).map(col => (
                          <td key={col} className="px-3 py-2 text-gray-300 whitespace-nowrap">{String(row[col] ?? 'NULL')}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 7. How Is the Correlation Between Columns? */}
          <section className="glass-dark p-6 rounded-2xl border border-white/10 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <GitCompare className="w-5 h-5 text-primary" /> 7. How Is the Correlation Between Columns?
              </h2>
              <div className="flex bg-dark-900 p-1 rounded-xl border border-white/10 text-xs">
                {['pearson', 'spearman'].map(m => (
                  <button
                    key={m}
                    onClick={() => setCorrMethod(m)}
                    className={`px-3 py-1.5 rounded-lg font-semibold capitalize ${corrMethod === m ? 'bg-primary text-white' : 'text-gray-400 hover:text-white'}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            {profile.correlation.columns.length < 2 ? (
              <p className="text-sm text-gray-400">Need at least 2 numeric columns with variance to compute correlation.</p>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
                <div className="xl:col-span-2 overflow-x-auto border border-white/10 rounded-xl">
                  <table className="w-full text-[11px] text-center">
                    <thead className="bg-dark-900 text-gray-300">
                      <tr>
                        <th className="px-2 py-2 text-left">Column</th>
                        {profile.correlation.columns.map(c => (
                          <th key={c} className="px-2 py-2 truncate max-w-[90px]" title={c}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {corrMatrix.map(row => (
                        <tr key={row.row} className="border-t border-white/5">
                          <td className="px-2 py-2 text-left font-semibold text-white whitespace-nowrap">{row.row}</td>
                          {profile.correlation.columns.map(c => {
                            const val = row.values[c]
                            return (
                              <td
                                key={c}
                                style={{ backgroundColor: corrColor(val) }}
                                className="px-2 py-2 font-mono text-white"
                              >
                                {val}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-gray-300">
                    Strongest Pairs ({corrMethod === 'spearman' ? 'Spearman' : 'Pearson'})
                  </h3>
                  {sortedCorrPairs.slice(0, 6).map((p, i) => {
                    const activeVal = corrMethod === 'spearman' ? p.spearman : p.pearson
                    const altLabel = corrMethod === 'spearman' ? `Pearson: ${p.pearson}` : `Spearman: ${p.spearman}`
                    return (
                      <div key={i} className="p-3 rounded-xl bg-dark-900/70 border border-white/10 text-xs flex justify-between items-center">
                        <div className="min-w-0 pr-2">
                          <p className="font-semibold text-white truncate">{p.col1} ↔ {p.col2}</p>
                          <p className="text-[11px] text-gray-400">{p.strength} ({altLabel})</p>
                        </div>
                        <span className={`font-mono font-bold ${activeVal >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {activeVal}
                        </span>
                      </div>
                    )
                  })}
                  {profile.correlation.multicollinearity_alerts.length > 0 && (
                    <div className="p-3 rounded-xl bg-yellow-500/10 border border-yellow-500/30 text-xs text-yellow-200 flex items-start gap-2">
                      <FileWarning className="w-4 h-4 shrink-0 mt-0.5 text-yellow-400" />
                      <div className="space-y-1">
                        <p className="font-bold">Multicollinearity Alert ({profile.correlation.multicollinearity_alerts.length})</p>
                        {profile.correlation.multicollinearity_alerts.slice(0, 4).map((al, idx) => (
                          <p key={idx}>{al.col1} &amp; {al.col2} ({al.pearson})</p>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
