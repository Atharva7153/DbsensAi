import React, { useState, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import {
  Cpu, Play, Sparkles, Sliders, CheckCircle2, Trophy, Download,
  Code2, AlertCircle, RefreshCw, Wand2, Layers
} from 'lucide-react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiPost } from '../../../shared/lib/apiClient'
import { loadAnalysis, DATASETS, isCustomDatasetKey } from '../../../shared/lib/analysisState'

export default function ModelLab() {
  const [analysis] = useState(() => loadAnalysis())
  const currentDatasetKey = analysis.datasetKey || 'E-Commerce Dataset'
  const isCustom = isCustomDatasetKey(currentDatasetKey)
  const datasetMeta = isCustom ? null : (DATASETS[currentDatasetKey] || DATASETS['E-Commerce Dataset'])
  const allTables = useMemo(() => analysis.tables || analysis.customData?.tables || datasetMeta?.tables || [], [analysis, datasetMeta])

  const [selectedTableName, setSelectedTableName] = useState('')
  const [targetCol, setTargetCol] = useState('')
  const [taskTypeOverride, setTaskTypeOverride] = useState('auto') // auto | classification | regression

  // Preprocessing modes: 'recommended' | 'suggestions' | 'custom'
  const [prepMode, setPrepMode] = useState('recommended')
  const [advice, setAdvice] = useState(null)
  const [prepConfig, setPrepConfig] = useState({
    drop_columns: [],
    drop_duplicates: true,
    parse_dirty_numeric: true,
    numeric_imputation: 'median',
    categorical_imputation: 'most_frequent',
    outlier_strategy: 'none',
    skew_transform: 'none',
    encoding: 'onehot',
    scaling: 'standard',
    handle_imbalance: false,
    cv_folds: 5
  })

  const [loadingAdvice, setLoadingAdvice] = useState(false)
  const [runningBenchmark, setRunningBenchmark] = useState(false)
  const [benchmarkResult, setBenchmarkResult] = useState(null)
  const [error, setError] = useState('')
  const [showCode, setShowCode] = useState(false)
  const [copiedCode, setCopiedCode] = useState(false)

  useEffect(() => {
    if (allTables.length > 0 && !selectedTableName) {
      const tableWithRows = allTables.find(t => t.sampleRows && t.sampleRows.length > 0) || allTables[0]
      setSelectedTableName(tableWithRows.name)
    }
  }, [allTables, selectedTableName])

  const selectedTable = useMemo(() => allTables.find(t => t.name === selectedTableName) || allTables[0], [allTables, selectedTableName])
  const sampleRows = useMemo(() => selectedTable?.sampleRows || analysis.customData?.sampleRows || [], [selectedTable, analysis])

  const allColumns = useMemo(() => {
    if (selectedTable?.columns?.length) return selectedTable.columns.map(c => typeof c === 'string' ? c : c.name)
    if (sampleRows.length > 0) return Object.keys(sampleRows[0])
    return []
  }, [selectedTable, sampleRows])

  useEffect(() => {
    if (allColumns.length > 0 && !allColumns.includes(targetCol)) {
      const nonId = allColumns.filter(c => !/(^id$|_id$|url|link|desc|text|comment|email|name)/i.test(c))
      const pool = nonId.length > 0 ? nonId : allColumns.filter(c => !/(^id$|_id$)/i.test(c))
      setTargetCol(pool[pool.length - 1] || allColumns[allColumns.length - 1])
    }
  }, [allColumns, targetCol])

  const fetchRecommendations = async (tgt = targetCol) => {
    if (!tgt) return
    setLoadingAdvice(true)
    setError('')
    setBenchmarkResult(null)
    try {
      const res = await apiPost('/api/ml/recommend-preprocessing', {
        table_name: isCustom ? selectedTableName : undefined,
        target_column: tgt,
        data: sampleRows,
        db_config: analysis.dbConfig || analysis.customData?.dbConfig || undefined
      })
      if (res.data?.success) {
        setAdvice(res.data)
        setPrepConfig(res.data.recommended_config)
      } else {
        setError(res.data?.error || 'Failed to analyze preprocessing options.')
      }
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to get preprocessing recommendations.')
    } finally {
      setLoadingAdvice(false)
    }
  }

  useEffect(() => {
    if (targetCol && (selectedTableName || sampleRows.length > 0)) {
      fetchRecommendations(targetCol)
    }
  }, [selectedTableName, targetCol])

  const handleModeSwitch = (mode) => {
    setPrepMode(mode)
    if (mode === 'recommended' && advice?.recommended_config) {
      setPrepConfig(advice.recommended_config)
    }
  }

  const toggleDropColumn = (colName) => {
    setPrepConfig(prev => {
      const exists = prev.drop_columns.includes(colName)
      return {
        ...prev,
        drop_columns: exists ? prev.drop_columns.filter(c => c !== colName) : [...prev.drop_columns, colName]
      }
    })
  }

  const toggleSuggestion = (sug) => {
    const rec = advice?.recommended_config
    if (!rec) return
    setPrepConfig(prev => {
      if (sug.field === 'drop_columns') {
        const isActive = prev.drop_columns.length > 0
        return { ...prev, drop_columns: isActive ? [] : (rec.drop_columns || []) }
      }
      if (sug.field === 'drop_duplicates' || sug.field === 'parse_dirty_numeric' || sug.field === 'handle_imbalance') {
        return { ...prev, [sug.field]: !prev[sug.field] }
      }
      if (sug.field === 'outlier_strategy') {
        return { ...prev, outlier_strategy: prev.outlier_strategy === 'none' ? 'iqr_clip' : 'none' }
      }
      if (sug.field === 'skew_transform') {
        return { ...prev, skew_transform: prev.skew_transform === 'none' ? 'yeo_johnson' : 'none' }
      }
      if (sug.field === 'scaling') {
        return { ...prev, scaling: prev.scaling === 'none' ? (rec.scaling || 'standard') : 'none' }
      }
      return prev
    })
  }

  const runComparison = async () => {
    if (!targetCol) return
    setRunningBenchmark(true)
    setError('')
    try {
      const cfgToRun = prepMode === 'recommended' && advice?.recommended_config
        ? advice.recommended_config
        : prepConfig

      const res = await apiPost('/api/ml/compare-algorithms', {
        table_name: isCustom ? selectedTableName : undefined,
        target_column: targetCol,
        task_type: taskTypeOverride === 'auto' ? undefined : taskTypeOverride,
        data: sampleRows,
        db_config: analysis.dbConfig || analysis.customData?.dbConfig || undefined,
        preprocessing: cfgToRun
      }, { timeout: 120000 })

      if (res.data?.success) {
        setBenchmarkResult(res.data)
      } else {
        setError(res.data?.error || 'Benchmark failed.')
      }
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Benchmark execution failed.')
    } finally {
      setRunningBenchmark(false)
    }
  }

  const downloadCleanedCsv = () => {
    if (!benchmarkResult?.cleaned_csv) return
    const blob = new Blob([benchmarkResult.cleaned_csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${selectedTableName || 'dataset'}_preprocessed.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const copyPipelineCode = () => {
    if (!benchmarkResult?.generated_python_code) return
    navigator.clipboard?.writeText(benchmarkResult.generated_python_code)
    setCopiedCode(true)
    setTimeout(() => setCopiedCode(false), 1800)
  }

  const chartData = useMemo(() => {
    if (!benchmarkResult?.comparison) return []
    return benchmarkResult.comparison.map(c => ({
      algorithm: c.algorithm.replace('K-Nearest Neighbors', 'KNN').replace('HistGradientBoosting', 'HistGB'),
      Raw: c.raw_score ?? 0,
      Preprocessed: c.preprocessed_score ?? 0
    }))
  }, [benchmarkResult])

  return (
    <div className="p-8 pb-20 max-w-7xl mx-auto w-full space-y-8">
      {/* Header & Target Setup */}
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="glass-dark p-6 rounded-2xl border border-white/10 space-y-6">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-secondary/20 text-secondary border border-secondary/30 text-xs font-semibold mb-3">
            <Cpu className="w-3.5 h-3.5" />
            <span>Supervised ML Benchmark Lab</span>
          </div>
          <h1 className="text-3xl font-bold text-white mb-1">Raw vs. Preprocessed Algorithm Comparison</h1>
          <p className="text-sm text-gray-400">
            Compare multiple ML algorithms on uncleaned raw data versus preprocessed data using leakage-free cross-validation.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 bg-dark-900/60 p-4 rounded-xl border border-white/5">
          {allTables.length > 1 && (
            <div>
              <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1.5">Table</label>
              <select
                value={selectedTableName}
                onChange={e => setSelectedTableName(e.target.value)}
                className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white outline-none focus:border-primary"
              >
                {allTables.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold text-primary uppercase mb-1.5">Target Column</label>
            <select
              value={targetCol}
              onChange={e => setTargetCol(e.target.value)}
              className="w-full bg-primary/10 border border-primary/30 rounded-lg px-3 py-2.5 text-sm text-primary font-semibold outline-none"
            >
              {allColumns.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-secondary uppercase mb-1.5">Task Type</label>
            <select
              value={taskTypeOverride}
              onChange={e => setTaskTypeOverride(e.target.value)}
              className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white outline-none"
            >
              <option value="auto">Auto ({advice?.task_type || 'detecting...'})</option>
              <option value="classification">Classification</option>
              <option value="regression">Regression</option>
            </select>
          </div>

          <div className="flex items-end">
            <button
              onClick={runComparison}
              disabled={runningBenchmark || !targetCol || loadingAdvice}
              className="w-full py-2.5 bg-gradient-to-r from-primary to-secondary text-white rounded-lg text-sm font-bold hover:shadow-glow transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {runningBenchmark ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              {runningBenchmark ? 'Benchmarking...' : 'Compare Algorithms'}
            </button>
          </div>
        </div>
      </motion.div>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {advice?.target_warning && (
        <div className="p-4 rounded-xl bg-yellow-500/10 border border-yellow-500/30 text-yellow-200 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-yellow-400" />
          <span>{advice.target_warning}</span>
        </div>
      )}

      {/* Step 2: Preprocessing Studio (Recommended / Guided Suggestions / Custom) */}
      {advice && (
        <div className="glass-dark p-6 rounded-2xl border border-white/10 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Sliders className="w-5 h-5 text-primary" /> Preprocessing Studio
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                {advice.rows} rows · {advice.columns_count} columns · Detected task: <strong className="text-white uppercase">{advice.task_type}</strong>
              </p>
            </div>

            <div className="flex bg-dark-900 p-1 rounded-xl border border-white/10 text-xs">
              {[
                { id: 'recommended', label: 'Our Recommended', icon: Wand2 },
                { id: 'suggestions', label: 'Guided Suggestions', icon: Sparkles },
                { id: 'custom', label: 'Custom Manual', icon: Sliders }
              ].map(tab => {
                const Icon = tab.icon
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleModeSwitch(tab.id)}
                    className={`px-3.5 py-2 rounded-lg font-bold flex items-center gap-1.5 transition-all ${
                      prepMode === tab.id ? 'bg-primary text-white shadow-glow' : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                )
              })}
            </div>
          </div>

          {prepMode === 'recommended' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {(advice.suggestions || []).map(sug => (
                <div key={sug.id} className="p-4 rounded-xl bg-dark-900/70 border border-primary/25 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">{sug.title}</span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${sug.recommended ? 'bg-green-500/20 text-green-300' : 'bg-white/5 text-gray-400'}`}>
                      {sug.recommended ? 'Active' : 'Skipped'}
                    </span>
                  </div>
                  <p className="text-gray-300">{sug.reason}</p>
                  <p className="text-gray-500 italic">{sug.impact}</p>
                </div>
              ))}
            </div>
          )}

          {prepMode === 'suggestions' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {(advice.suggestions || []).map(sug => {
                const val = prepConfig[sug.field]
                const isOn = Array.isArray(val) ? val.length > 0 : (typeof val === 'boolean' ? val : val !== 'none')
                return (
                  <div
                    key={sug.id}
                    className={`p-4 rounded-xl border transition-all text-xs space-y-2 ${
                      isOn ? 'bg-primary/10 border-primary/40' : 'bg-dark-900/60 border-white/10'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white text-sm">{sug.title}</span>
                      <button
                        onClick={() => toggleSuggestion(sug)}
                        className={`px-3 py-1 rounded-lg font-bold text-[11px] ${
                          isOn ? 'bg-green-500/20 text-green-300 border border-green-500/30' : 'bg-dark-800 text-gray-400 border border-white/10'
                        }`}
                      >
                        {isOn ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                    <p className="text-gray-300">{sug.reason}</p>
                    {sug.options && (
                      <div className="flex items-center gap-2 pt-1">
                        <span className="text-gray-400">Choice:</span>
                        <select
                          value={String(prepConfig[sug.field])}
                          onChange={e => setPrepConfig(prev => ({ ...prev, [sug.field]: e.target.value }))}
                          className="bg-dark-800 border border-white/15 rounded px-2 py-1 text-white"
                        >
                          {sug.options.map(opt => (
                            <option key={opt} value={opt}>
                              {opt}{opt === sug.recommended_value ? ' (Recommended)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {prepMode === 'custom' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div>
                  <label className="block text-gray-400 font-bold mb-1">Numeric Imputation</label>
                  <select
                    value={prepConfig.numeric_imputation}
                    onChange={e => setPrepConfig(p => ({ ...p, numeric_imputation: e.target.value }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="median">Median</option>
                    <option value="mean">Mean</option>
                    <option value="most_frequent">Most Frequent</option>
                    <option value="drop_rows">Drop Missing Rows</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 font-bold mb-1">Categorical Imputation</label>
                  <select
                    value={prepConfig.categorical_imputation}
                    onChange={e => setPrepConfig(p => ({ ...p, categorical_imputation: e.target.value }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="most_frequent">Most Frequent</option>
                    <option value="constant_unknown">Fill "Unknown"</option>
                    <option value="drop_rows">Drop Missing Rows</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 font-bold mb-1">Feature Scaling</label>
                  <select
                    value={prepConfig.scaling}
                    onChange={e => setPrepConfig(p => ({ ...p, scaling: e.target.value }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="standard">StandardScaler</option>
                    <option value="robust">RobustScaler</option>
                    <option value="minmax">MinMaxScaler</option>
                    <option value="none">None (Unscaled)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 font-bold mb-1">Categorical Encoding</label>
                  <select
                    value={prepConfig.encoding}
                    onChange={e => setPrepConfig(p => ({ ...p, encoding: e.target.value }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="onehot">One-Hot Encoding</option>
                    <option value="ordinal">Ordinal Encoding</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 font-bold mb-1">Outlier Strategy</label>
                  <select
                    value={prepConfig.outlier_strategy}
                    onChange={e => setPrepConfig(p => ({ ...p, outlier_strategy: e.target.value }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="none">None</option>
                    <option value="iqr_clip">IQR Clipping (Winsorize)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 font-bold mb-1">Skewness Transform</label>
                  <select
                    value={prepConfig.skew_transform}
                    onChange={e => setPrepConfig(p => ({ ...p, skew_transform: e.target.value }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="none">None</option>
                    <option value="yeo_johnson">Yeo-Johnson Power</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 font-bold mb-1">CV Folds</label>
                  <select
                    value={prepConfig.cv_folds}
                    onChange={e => setPrepConfig(p => ({ ...p, cv_folds: Number(e.target.value) }))}
                    className="w-full bg-dark-800 border border-white/10 rounded-lg px-3 py-2 text-white"
                  >
                    <option value={3}>3-Fold CV</option>
                    <option value={5}>5-Fold CV</option>
                  </select>
                </div>

                <div className="flex flex-col justify-center gap-2 pt-2">
                  <label className="flex items-center gap-2 text-gray-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prepConfig.drop_duplicates}
                      onChange={e => setPrepConfig(p => ({ ...p, drop_duplicates: e.target.checked }))}
                    />
                    Drop Exact Duplicates
                  </label>
                  <label className="flex items-center gap-2 text-gray-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prepConfig.parse_dirty_numeric}
                      onChange={e => setPrepConfig(p => ({ ...p, parse_dirty_numeric: e.target.checked }))}
                    />
                    Parse Dirty Numeric Strings
                  </label>
                </div>
              </div>

              <div>
                <p className="text-xs font-bold text-gray-400 mb-2">Check Columns to DROP Before Training:</p>
                <div className="flex flex-wrap gap-2">
                  {(advice.columns || []).map(col => {
                    const dropped = prepConfig.drop_columns.includes(col.name)
                    return (
                      <button
                        key={col.name}
                        onClick={() => toggleDropColumn(col.name)}
                        className={`px-2.5 py-1 rounded-lg text-xs border transition-all ${
                          dropped
                            ? 'bg-red-500/20 border-red-500/40 text-red-300 line-through'
                            : 'bg-dark-900 border-white/10 text-gray-300 hover:border-primary/40'
                        }`}
                        title={col.drop_reason || 'Click to drop/keep'}
                      >
                        {col.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Step 3: Results Comparison */}
      {benchmarkResult && (
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
          {/* Best Model + Quick Actions */}
          <div className="glass-dark p-6 rounded-2xl border border-green-500/30 bg-green-500/5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-green-500/20 border border-green-500/40 flex items-center justify-center shrink-0">
                <Trophy className="w-6 h-6 text-green-400" />
              </div>
              <div>
                <p className="text-xs uppercase font-bold text-green-400">Top Performing Model ({benchmarkResult.cv_folds}-Fold CV)</p>
                <h3 className="text-2xl font-bold text-white">
                  {benchmarkResult.best_model?.algorithm} — {benchmarkResult.best_model?.preprocessed_score} ({benchmarkResult.metric_label})
                </h3>
                <p className="text-xs text-gray-400">
                  Raw rows: {benchmarkResult.raw_rows} → Cleaned rows: {benchmarkResult.preprocessed_rows} · Dropped: {benchmarkResult.dropped_columns?.length || 0} column(s)
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button onClick={downloadCleanedCsv} className="button-secondary text-xs py-2 px-3">
                <Download className="w-4 h-4" /> Cleaned CSV
              </button>
              <button onClick={() => setShowCode(!showCode)} className="button-secondary text-xs py-2 px-3">
                <Code2 className="w-4 h-4" /> {showCode ? 'Hide' : 'Sklearn Code'}
              </button>
            </div>
          </div>

          {/* Chart + Leaderboard */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="glass-dark p-6 rounded-2xl border border-white/10">
              <h3 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
                <Layers className="w-5 h-5 text-primary" /> Raw vs. Preprocessed ({benchmarkResult.metric_label})
              </h3>
              <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="algorithm" stroke="rgba(255,255,255,0.5)" tick={{ fontSize: 11 }} />
                    <YAxis stroke="rgba(255,255,255,0.5)" />
                    <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px' }} />
                    <Legend />
                    <Bar dataKey="Raw" fill="#64748b" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Preprocessed" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="glass-dark p-6 rounded-2xl border border-white/10 overflow-x-auto">
              <h3 className="text-lg font-bold text-white mb-4">Benchmark Leaderboard</h3>
              <table className="w-full text-xs text-left">
                <thead className="bg-dark-900 text-gray-300 border-b border-white/10">
                  <tr>
                    <th className="px-3 py-2.5">Algorithm</th>
                    <th className="px-3 py-2.5">Raw</th>
                    <th className="px-3 py-2.5">Preprocessed</th>
                    <th className="px-3 py-2.5">Δ Change</th>
                    <th className="px-3 py-2.5">Overfit Gap</th>
                    <th className="px-3 py-2.5">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {benchmarkResult.comparison.map(row => {
                    const delta = row.delta
                    return (
                      <tr key={row.algorithm} className="hover:bg-white/5">
                        <td className="px-3 py-2.5 font-semibold text-white">{row.algorithm}</td>
                        <td className="px-3 py-2.5 font-mono text-gray-400">{row.raw_score ?? 'Err'}</td>
                        <td className="px-3 py-2.5 font-mono font-bold text-white">{row.preprocessed_score ?? 'Err'}</td>
                        <td className={`px-3 py-2.5 font-mono font-bold ${delta > 0 ? 'text-green-400' : delta < 0 ? 'text-red-400' : 'text-gray-400'}`}>
                          {delta !== null && delta !== undefined ? `${delta > 0 ? '+' : ''}${delta}` : '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-gray-300">{row.overfit_gap ?? '—'}</td>
                        <td className="px-3 py-2.5 font-mono text-gray-400">{row.fit_time_ms} ms</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* DS Explanation */}
          {benchmarkResult.ds_explanation && (
            <div className="glass-dark p-6 rounded-2xl border border-primary/30 bg-primary/5">
              <h3 className="text-lg font-bold text-white mb-2 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-primary" /> Data Scientist Explanation
              </h3>
              <div className="prose prose-invert max-w-none text-sm">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{benchmarkResult.ds_explanation}</ReactMarkdown>
              </div>
            </div>
          )}

          {/* Exportable Python Pipeline */}
          {showCode && (
            <div className="glass-dark p-6 rounded-2xl border border-white/10">
              <div className="flex justify-between items-center mb-3">
                <h3 className="text-sm font-bold text-white">Reproducible scikit-learn Pipeline</h3>
                <button onClick={copyPipelineCode} className="text-xs px-3 py-1 rounded bg-primary/20 text-primary border border-primary/30 flex items-center gap-1">
                  {copiedCode ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
                  {copiedCode ? 'Copied!' : 'Copy Code'}
                </button>
              </div>
              <pre className="bg-dark-950 p-4 rounded-xl border border-white/10 text-xs font-mono text-gray-200 overflow-x-auto">
                {benchmarkResult.generated_python_code}
              </pre>
            </div>
          )}
        </motion.div>
      )}
    </div>
  )
}
