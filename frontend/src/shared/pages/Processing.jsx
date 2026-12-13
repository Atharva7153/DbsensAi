/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  CheckCircle2, Zap, Brain, RefreshCw, GitBranch, Gauge, BarChart3,
  Eye, Trash2, ArrowRight, Play, Pause, Database, Layers, Upload, AlertCircle
} from 'lucide-react'
import {
  clearAnalysis, completeAnalysis, loadAnalysis, saveAnalysis,
  AGENT_PIPELINE_STEPS, isCustomDatasetKey
} from '../lib/analysisState'
import { useNavigate, Link } from 'react-router-dom'
import { apiPost, buildApiUrl, buildApiHeaders } from '../lib/apiClient'
import { awaitAsyncJob } from '../lib/jobClient'
import { useAppVersion, APP_VERSIONS } from '../config/appVersion'

const AGENT_NAME_TO_IDX = {
  master: 0,
  schema: 1,
  relationship: 2,
  quality: 3,
  rag: 4,
  reasoning: 5,
  visualization: 6
}

export default function Processing() {
  const [analysis, setAnalysis] = useState(() => loadAnalysis())
  const [isPaused, setIsPaused] = useState(false)
  const [liveTime, setLiveTime] = useState(0)
  const [analysisError, setAnalysisError] = useState(null)
  const [retryCount, setRetryCount] = useState(0)
  const navigate = useNavigate()
  const { version } = useAppVersion()
  const agentRefs = useRef([])
  const startedRef = useRef(false)

  const activeAgent = analysis.activeAgent || 0
  const completedAgents = analysis.completedAgents || []
  const progress = analysis.progress || 0
  const isCustom = isCustomDatasetKey(analysis.datasetKey)

  const agentIcons = [Brain, GitBranch, Gauge, Eye, Database, Zap, BarChart3]

  const updateAnalysis = useCallback((updater) => {
    setAnalysis((current) => {
      const next = updater(current)
      saveAnalysis(next)
      return next
    })
  }, [])

  const resetAnalysis = () => {
    clearAnalysis()
    const fresh = loadAnalysis()
    setAnalysis(fresh)
    setAnalysisError(null)
    startedRef.current = false
  }

  // Live Clock for currently running agent (declared unconditionally before any early return)
  useEffect(() => {
    if (!analysis?.hasAnalysis || analysis.status !== 'processing' || isPaused) return undefined
    const liveTimer = setInterval(() => {
      setLiveTime((prev) => prev + 0.1)
    }, 100)
    return () => clearInterval(liveTimer)
  }, [analysis?.hasAnalysis, analysis?.status, isPaused, activeAgent])

  // Auto-scroll when active agent changes
  useEffect(() => {
    setLiveTime(0)
    if (analysis?.hasAnalysis && agentRefs.current[activeAgent]) {
      setTimeout(() => {
        agentRefs.current[activeAgent]?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 100)
    }
  }, [activeAgent, analysis?.hasAnalysis])

  // Demo-only progression (non-custom built-in datasets)
  useEffect(() => {
    if (!analysis?.hasAnalysis || analysis.status !== 'processing' || isPaused || isCustom) return undefined

    if (activeAgent < AGENT_PIPELINE_STEPS.length) {
      const timer = setTimeout(() => {
        updateAnalysis((current) => {
          if (!current.hasAnalysis || current.status !== 'processing') return current
          const nextActiveAgent = current.activeAgent + 1
          const nextCompleted = [...new Set([...current.completedAgents, current.activeAgent])]
          const targetProgress = Math.round((nextActiveAgent / AGENT_PIPELINE_STEPS.length) * 100)

          if (nextActiveAgent >= AGENT_PIPELINE_STEPS.length) {
            return completeAnalysis({
              ...current,
              activeAgent: nextActiveAgent,
              completedAgents: nextCompleted,
              progress: 100
            })
          }

          return {
            ...current,
            activeAgent: nextActiveAgent,
            completedAgents: nextCompleted,
            progress: Math.max(current.progress, targetProgress),
            updatedAt: new Date().toISOString()
          }
        })
      }, 650)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [analysis?.hasAnalysis, analysis?.status, activeAgent, isPaused, isCustom, updateAnalysis])

  // Real Backend SSE Streaming Analysis for Custom Datasets
  useEffect(() => {
    if (!analysis?.hasAnalysis || analysis.status !== 'processing' || isPaused || !isCustom) return undefined
    if (startedRef.current) return undefined
    startedRef.current = true

    const applyPythonResults = (resultsPayload, agentTimes = {}) => {
      const pyData = resultsPayload?.results || resultsPayload || {}
      const pySchema = pyData.schema || {}
      const tablesArray = Array.isArray(pySchema.tables)
        ? pySchema.tables
        : Object.values(pySchema.tables || {})
      const relationships = Array.isArray(pyData.relationships)
        ? pyData.relationships
        : (pyData.relationships?.relationships || [])
      const ragChunks = Array.isArray(pyData.rag?.chunks) ? pyData.rag.chunks : []

      updateAnalysis((current) => {
        const prevTables = current.tables || current.customData?.tables || []
        const mergedTables = tablesArray.length > 0
          ? tablesArray.map((t) => {
              const existing = prevTables.find((pt) => pt.name === t.name)
              return {
                ...existing,
                ...t,
                records: t.row_count ?? existing?.records ?? 0,
                columns: t.columns || existing?.columns || [],
                sampleRows: (t.sample_rows || t.sampleRows || existing?.sampleRows || []).slice(0, 50)
              }
            })
          : prevTables

        const mergedCustom = {
          ...(current.customData || {}),
          tables: mergedTables,
          relationships,
          ragChunks,
          ragStats: pyData.rag?.stats || current.customData?.ragStats,
          insights: pyData.insights || current.customData?.insights,
          qualityScore: pyData.quality?.overall_score ?? current.customData?.qualityScore ?? 100,
          anomaliesCount: (pyData.quality?.anomalies || []).length,
          tablesCount: pySchema.table_count || mergedTables.length,
          columnsCount: pySchema.column_count || current.customData?.columnsCount || 0,
          relationshipsCount: relationships.length,
          totalRecords: mergedTables.reduce((acc, t) => acc + (t.records || t.row_count || 0), 0)
        }

        return completeAnalysis({
          ...current,
          tables: mergedTables,
          relationships,
          ragChunks,
          insights: pyData.insights?.insights || current.insights || [],
          agentTimes,
          customData: mergedCustom,
          metrics: {
            ...current.metrics,
            tables: mergedCustom.tablesCount,
            relationships: relationships.length,
            quality: mergedCustom.qualityScore,
            anomalies: mergedCustom.anomaliesCount,
            embeddings: ragChunks.length,
            totalRecords: mergedCustom.totalRecords
          }
        })
      })
    }

    const runRealPipeline = async () => {
      setAnalysisError(null)
      const dbCfg = analysis.dbConfig || analysis.customData?.dbConfig || { dbType: 'sqlite' }
      const payload = {
        ...dbCfg,
        dbType: dbCfg.dbType || 'sqlite',
        host: dbCfg.host || 'localhost',
        dbName: dbCfg.dbName || 'dbsense.db',
        username: dbCfg.username || '',
        password: '',
        filename: dbCfg.filename || '',
        dynamicKpis: analysis.dynamicKpis || analysis.customData?.dynamicKpis || []
      }

      try {
        // Mark Master Agent running
        updateAnalysis((c) => ({ ...c, activeAgent: 1, completedAgents: [0], progress: 14 }))

        const streamRes = await fetch(buildApiUrl('/api/analyze-stream'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildApiHeaders() },
          body: JSON.stringify(payload)
        })

        if (!streamRes.ok || !streamRes.body) {
          throw new Error(`Stream endpoint returned HTTP ${streamRes.status}`)
        }

        const reader = streamRes.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let completedReceived = false

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split('\n\n')
          buffer = parts.pop() || ''

          for (const chunk of parts) {
            const line = chunk.trim()
            if (!line.startsWith('data:')) continue
            const jsonStr = line.replace(/^data:\s*/, '')
            let evt = null
            try { evt = JSON.parse(jsonStr) } catch { continue }

            if (evt.type === 'progress') {
              const doneNames = evt.completed_agents || []
              const doneIndices = [0, ...doneNames.map((n) => AGENT_NAME_TO_IDX[n]).filter((i) => i !== undefined)]
              const uniqueDone = [...new Set(doneIndices)]
              const nextIdx = Math.min(AGENT_PIPELINE_STEPS.length - 1, Math.max(...uniqueDone, 0) + 1)
              const pct = Math.min(95, Math.round((uniqueDone.length / AGENT_PIPELINE_STEPS.length) * 100))
              updateAnalysis((c) => ({
                ...c,
                completedAgents: uniqueDone,
                activeAgent: nextIdx,
                progress: Math.max(c.progress || 0, pct),
                agentTimes: evt.agent_times || c.agentTimes
              }))
            } else if (evt.type === 'complete') {
              completedReceived = true
              applyPythonResults(evt.results, evt.results?.agent_times || {})
            } else if (evt.type === 'error') {
              throw new Error(evt.error || 'AI pipeline reported an error.')
            }
          }
        }

        if (!completedReceived) {
          // Enqueue async worker job via /api/analyze & track SSE/polling progress
          const aiRes = await apiPost('/api/analyze', payload, { timeout: 20000 })
          let resolvedPayload = aiRes.data
          if (aiRes.data?.async && aiRes.data?.job_id) {
            const awaited = await awaitAsyncJob(aiRes.data, {
              onProgress: (jobEvt) => {
                const doneNames = jobEvt.completed_agents || []
                const doneIndices = [0, ...doneNames.map((n) => AGENT_NAME_TO_IDX[n]).filter((i) => i !== undefined)]
                const uniqueDone = [...new Set(doneIndices)]
                const pct = Number.isFinite(jobEvt.progress)
                  ? Math.min(95, jobEvt.progress)
                  : Math.min(95, Math.round((uniqueDone.length / AGENT_PIPELINE_STEPS.length) * 100))
                updateAnalysis((c) => ({
                  ...c,
                  completedAgents: uniqueDone,
                  activeAgent: Math.min(AGENT_PIPELINE_STEPS.length - 1, Math.max(...uniqueDone, 0) + 1),
                  progress: Math.max(c.progress || 0, pct),
                  agentTimes: jobEvt.agent_times || c.agentTimes
                }))
              }
            })
            resolvedPayload = awaited.result
          }
          if (resolvedPayload?.success && resolvedPayload?.customDetails) {
            updateAnalysis((c) => completeAnalysis({
              ...c,
              customData: { ...(c.customData || {}), ...resolvedPayload.customDetails },
              tables: resolvedPayload.customDetails.tables || c.tables,
              relationships: resolvedPayload.customDetails.relationships || c.relationships,
              ragChunks: resolvedPayload.customDetails.ragChunks || c.ragChunks,
              insights: resolvedPayload.customDetails.insights?.insights || c.insights,
              agentTimes: resolvedPayload.agentTimes || c.agentTimes
            }))
          }
        }
      } catch (err) {
        console.error('AI Analysis failed:', err)
        setAnalysisError(err.message || 'Analysis failed while connecting to backend AI layer.')
        startedRef.current = false
      }
    }

    runRealPipeline()
  }, [analysis?.hasAnalysis, analysis?.status, isPaused, isCustom, retryCount, updateAnalysis])

  // Empty State if no database uploaded (placed AFTER all hooks!)
  if (!analysis || !analysis.hasAnalysis) {
    return (
      <div className="pt-32 pb-20 px-4 min-h-[85vh] flex items-center justify-center">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="max-w-xl w-full glass-dark p-10 rounded-2xl border border-primary/30 text-center shadow-glow"
        >
          <div className="w-20 h-20 rounded-2xl bg-gradient-to-r from-primary to-secondary flex items-center justify-center mx-auto mb-6 shadow-lg">
            <GitBranch className="w-10 h-10 text-white" />
          </div>

          <h1 className="text-3xl font-bold mb-3">No Active Workflow</h1>
          <p className="text-gray-400 mb-8 text-sm leading-relaxed">
            Upload or connect a database schema to launch the 7-agent autonomous processing framework.
          </p>

          <Link
            to="/upload"
            className="button-primary text-base justify-center inline-flex hover:shadow-glow py-3 px-8"
          >
            <Upload className="w-5 h-5" />
            Upload / Connect Database
          </Link>
        </motion.div>
      </div>
    )
  }

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: { staggerChildren: 0.1 } }
  }

  const itemVariants = {
    hidden: { opacity: 0, y: 20 },
    visible: { opacity: 1, y: 0 }
  }

  return (
    <div className="pt-28 pb-20 px-4 min-h-screen">
      <motion.div
        variants={containerVariants}
        initial="hidden"
        animate="visible"
        className="max-w-5xl mx-auto"
      >
        {/* Header */}
        <motion.div variants={itemVariants} className="text-center mb-12">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-6 mb-8 glass-dark p-8 rounded-2xl border border-white/10">
            <div className="text-center md:text-left flex-1">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/20 text-primary border border-primary/30 text-xs font-semibold mb-3">
                <Layers className="w-3.5 h-3.5" />
                <span>Multi-Agent Workflow Engine</span>
              </div>
              <h1 className="text-4xl font-bold mb-2">
                Analyzing: {analysis.dataset || 'Database Schema'}
              </h1>
              <p className="text-gray-400">
                Executing 7 autonomous agents across {analysis.metrics.tables || 0} tables and {analysis.metrics.relationships || 0} relationships.
              </p>
            </div>

            <div className="flex items-center justify-center gap-3">
              {analysis.status === 'processing' && !isCustom && (
                <button onClick={() => setIsPaused(!isPaused)} className="button-secondary text-sm">
                  {isPaused ? <Play className="w-4 h-4 text-green-400" /> : <Pause className="w-4 h-4 text-yellow-400" />}
                  {isPaused ? 'Resume' : 'Pause'}
                </button>
              )}

              <button onClick={resetAnalysis} className="button-secondary text-sm">
                <Trash2 className="w-4 h-4 text-red-400" />
                Reset Pipeline
              </button>
            </div>
          </div>
        </motion.div>

        {analysisError && (
          <div className="mb-8 p-5 rounded-2xl bg-red-500/10 border border-red-500/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-red-300">Pipeline Execution Error</p>
                <p className="text-xs text-red-200/80 mt-0.5">{analysisError}</p>
              </div>
            </div>
            <button
              onClick={() => {
                startedRef.current = false
                setAnalysisError(null)
                setRetryCount((c) => c + 1)
              }}
              className="px-4 py-2 bg-red-500/20 hover:bg-red-500/30 text-red-200 border border-red-500/40 rounded-xl text-xs font-bold shrink-0"
            >
              Retry Analysis
            </button>
          </div>
        )}

        {/* Overall Progress Bar */}
        <motion.div
          variants={itemVariants}
          className="glass-dark p-6 rounded-2xl border border-white/10 mb-8 sticky top-[100px] z-40 backdrop-blur-xl shadow-2xl"
        >
          <div className="flex justify-between items-center text-sm font-semibold mb-3">
            <span className="flex items-center gap-2">
              {analysis.status === 'completed' ? (
                <CheckCircle2 className="w-5 h-5 text-green-400" />
              ) : (
                <RefreshCw className="w-5 h-5 text-primary animate-spin" />
              )}
              <span>
                {analysis.status === 'completed'
                  ? 'All 7 Agents Completed Successfully'
                  : `Agent ${Math.min(activeAgent + 1, AGENT_PIPELINE_STEPS.length)} of ${AGENT_PIPELINE_STEPS.length}: ${AGENT_PIPELINE_STEPS[activeAgent]?.name || 'Processing'}`}
              </span>
            </span>
            <span className="text-xl font-bold gradient-text">{Math.min(Math.round(progress), 100)}%</span>
          </div>

          <div className="w-full bg-dark-800 rounded-full h-3 overflow-hidden border border-white/10">
            <motion.div
              className="h-full bg-gradient-to-r from-primary via-secondary to-accent"
              initial={{ width: 0 }}
              animate={{ width: `${Math.min(progress, 100)}%` }}
              transition={{ duration: 0.5 }}
            />
          </div>
        </motion.div>

        {/* Agent Steps Flow */}
        <motion.div variants={itemVariants} className="space-y-4 mb-12">
          {AGENT_PIPELINE_STEPS.map((agentStep, index) => {
            const Icon = agentIcons[index] || Brain
            const isActive = activeAgent === index && analysis.status === 'processing'
            const isCompleted = completedAgents.includes(index) || analysis.status === 'completed'
            const agentOutput = analysis.agents?.[index]

            return (
              <motion.div
                key={agentStep.id}
                ref={(el) => (agentRefs.current[index] = el)}
                layout
                className={`glass-dark p-6 rounded-2xl transition-all duration-300 ${
                  isActive
                    ? 'border-2 border-primary shadow-glow bg-primary/5'
                    : isCompleted
                    ? 'border border-green-500/30'
                    : 'border border-white/10 opacity-70'
                }`}
              >
                <div className="flex items-start gap-4">
                  <motion.div
                    className={`flex-shrink-0 w-12 h-12 rounded-xl flex items-center justify-center font-bold ${
                      isCompleted
                        ? 'bg-green-500/20 text-green-400 border border-green-500/30'
                        : isActive
                        ? 'bg-gradient-to-r from-primary to-secondary text-white shadow-lg'
                        : 'bg-dark-700 text-gray-400 border border-white/10'
                    }`}
                    animate={isActive ? { scale: [1, 1.08, 1] } : {}}
                    transition={{ duration: 1.2, repeat: Infinity }}
                  >
                    {isCompleted ? (
                      <CheckCircle2 className="w-6 h-6" />
                    ) : isActive ? (
                      <RefreshCw className="w-6 h-6 animate-spin" />
                    ) : (
                      <Icon className="w-6 h-6" />
                    )}
                  </motion.div>

                  <div className="flex-1">
                    <div className="flex items-center justify-between mb-1">
                      <h3 className={`font-bold text-xl ${isCompleted ? 'text-green-400' : isActive ? 'text-primary' : 'text-white'}`}>
                        {agentStep.name}
                      </h3>
                      <div className="flex items-center gap-2">
                        {isCompleted && analysis.agentTimes && (
                          <span className="badge text-gray-300 border border-white/10 bg-dark-700/50">
                            {(() => {
                              const keys = ['master', 'schema', 'relationship', 'quality', 'rag', 'reasoning', 'visualization']
                              const time = analysis.agentTimes[keys[agentStep.id]]
                              return time !== undefined ? `${time}s` : 'done'
                            })()}
                          </span>
                        )}
                        {isActive && (
                          <span className="badge text-primary border border-primary/30 bg-primary/10">
                            {liveTime.toFixed(1)}s
                          </span>
                        )}
                        {isCompleted && <span className="badge badge-success">Completed</span>}
                        {isActive && <span className="badge badge-warning animate-pulse">Running</span>}
                        {!isCompleted && !isActive && <span className="badge">Queued</span>}
                      </div>
                    </div>

                    <p className={`text-sm mb-3 ${isActive ? 'text-gray-200' : 'text-gray-400'}`}>
                      {agentStep.status}
                    </p>

                    <div className="bg-dark-800/80 border border-white/10 rounded-xl p-4 mb-3">
                      <p className="text-sm text-gray-300 font-medium">
                        {agentOutput?.summary || agentStep.summary}
                      </p>
                    </div>

                    <AnimatePresence>
                      {(isActive || isCompleted) && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          className="grid md:grid-cols-2 gap-2 pt-3 border-t border-white/10 text-xs"
                        >
                          {agentStep.tasks.map((task, taskIdx) => (
                            <div key={taskIdx} className="flex items-center gap-2 text-gray-300">
                              {isCompleted ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-green-400 flex-shrink-0" />
                              ) : isActive && taskIdx <= (progress % 4) ? (
                                <RefreshCw className="w-3.5 h-3.5 text-primary flex-shrink-0 animate-spin" />
                              ) : (
                                <div className="w-3.5 h-3.5 rounded-full border border-gray-600 flex-shrink-0" />
                              )}
                              <span>{task}</span>
                            </div>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </motion.div>
            )
          })}
        </motion.div>

        {/* Next Action Navigation */}
        <AnimatePresence>
          {analysis.status === 'completed' && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex flex-wrap gap-4 justify-center mt-10"
            >
              {version === APP_VERSIONS.BUSINESS ? (
                <>
                  <button onClick={() => navigate('/business-intel')} className="button-primary text-lg hover:shadow-glow">
                    Explore Business Dashboard <ArrowRight className="w-5 h-5" />
                  </button>
                  <button onClick={() => navigate('/insights')} className="button-secondary text-lg">
                    Business Insights
                  </button>
                  <button onClick={() => navigate('/rag-knowledge')} className="button-secondary text-lg">
                    Ask AI Assistant
                  </button>
                </>
              ) : (
                <>
                  <button onClick={() => navigate('/dataset-info')} className="button-primary text-lg hover:shadow-glow">
                    Dataset Info (EDA) <ArrowRight className="w-5 h-5" />
                  </button>
                  <button onClick={() => navigate('/model-lab')} className="button-secondary text-lg">
                    ML Benchmark Lab
                  </button>
                  <button onClick={() => navigate('/schema-explorer')} className="button-secondary text-lg">
                    Schema Explorer
                  </button>
                  <button onClick={() => navigate('/rag-knowledge')} className="button-secondary text-lg">
                    RAG Inspector
                  </button>
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  )
}
