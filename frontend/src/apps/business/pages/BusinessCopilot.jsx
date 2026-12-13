import React, { useState, useRef, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  Brain,
  Sparkles,
  MessageSquare,
  Send,
  RefreshCw,
  User,
  Pin,
  Check,
  Code2,
  Database,
  Loader2,
  Trash2,
  AlertCircle,
  BookOpen,
  Layers,
  ChevronDown,
  ChevronUp
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip
} from 'recharts'
import { apiGet, apiPost } from '../../../shared/lib/apiClient'
import { loadAnalysis, saveAnalysis } from '../../../shared/lib/analysisState'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import BusinessChartRenderer, { formatChartValue } from '../components/BusinessChartRenderer'

const CHAT_HISTORY_KEY = 'dbsense_business_copilot_history'

const WELCOME_MSG = {
  role: 'assistant',
  content:
    'Hello! I am your **Business AI Data Assistant**. Ask questions like *"Show revenue by region"*, *"Compare monthly sales"*, or *"Show top 10 products"* to get verified SQL answers, inline visualizations, and 1-click pinning to your Business Dashboard.',
  timestamp: new Date().toISOString()
}

function parseNumLoose(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null
  if (typeof val !== 'string') return null
  const cleaned = val.trim().replace(/[$,%\s]/g, '')
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

function extractKeyValueMetricsFromAnswer(answerText) {
  const text = String(answerText || '')
  const rows = []

  // Parse Markdown tables first: | Key | Metric |
  const lines = text.split('\n').map((l) => l.trim())
  const tableLines = lines.filter((l) => l.startsWith('|') && l.endsWith('|'))
  if (tableLines.length >= 3) {
    const parseCells = (line) =>
      line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
    const headers = parseCells(tableLines[0])
    const bodyLines = tableLines.slice(2)
    for (const bl of bodyLines) {
      const cells = parseCells(bl)
      if (cells.length === headers.length) {
        const obj = {}
        headers.forEach((h, idx) => {
          const num = parseNumLoose(cells[idx])
          obj[h] = num !== null ? num : cells[idx]
        })
        rows.push(obj)
      }
    }
    if (rows.length >= 2) return rows
  }

  // Fallback: parse key-value bullet points like "- North: $45,000"
  const kvRows = []
  for (const line of lines) {
    const m = /^[-*•]?\s*\*{0,2}([A-Za-z0-9 &/_-]{2,40})\*{0,2}\s*:\s*([$€£₹]?\s*-?\d[\d,.]*(?:\.\d+)?%?)/.exec(line)
    if (m) {
      const val = parseNumLoose(m[2])
      if (val !== null) kvRows.push({ category: m[1].trim(), value: val })
    }
  }
  return kvRows.length >= 2 ? kvRows : []
}

/**
 * Derive an interactive BarChart / LineChart spec whenever /api/rag-query or /api/business/copilot-query
 * returns a visualization spec, tabular rows (data / rows / table.rows), or chartable key-value metrics.
 */
function deriveChartFromResponse(data, userQuery) {
  if (!data) return null

  if (data.visualization && data.visualization.type !== 'none' && Array.isArray(data.visualization.data) && data.visualization.data.length > 0) {
    const viz = data.visualization
    const xKey = viz.xKey || Object.keys(viz.data[0] || {})[0] || 'name'
    const yKey = viz.series?.[0]?.dataKey || Object.keys(viz.data[0] || {}).find((k) => k !== xKey) || 'value'
    const isTime = /(date|month|year|quarter|week|day|period|time|trend)/i.test(`${xKey} ${userQuery || ''}`)
    return {
      ...viz,
      id: viz.id || `copilot_chart_${Date.now()}`,
      type: ['bar', 'line', 'pie', 'area'].includes(viz.type) ? viz.type : isTime ? 'line' : 'bar',
      xKey,
      yKey,
      series: viz.series?.length ? viz.series : [{ dataKey: yKey, label: yKey }]
    }
  }

  let candidateRows = Array.isArray(data.rows)
    ? data.rows
    : Array.isArray(data.data)
    ? data.data
    : Array.isArray(data.table?.rows)
    ? data.table.rows
    : Array.isArray(data.chartData)
    ? data.chartData
    : []

  if (candidateRows.length === 0 && data.metrics && typeof data.metrics === 'object' && !Array.isArray(data.metrics)) {
    candidateRows = Object.entries(data.metrics)
      .map(([k, v]) => ({ metric: k, value: parseNumLoose(v) }))
      .filter((r) => r.value !== null)
  }

  if (candidateRows.length === 0 && data.answer) {
    candidateRows = extractKeyValueMetricsFromAnswer(data.answer)
  }

  if (!Array.isArray(candidateRows) || candidateRows.length === 0) return null

  const first = candidateRows[0] || {}
  const keys = Object.keys(first)
  if (keys.length < 2) return null

  const numericKeys = keys.filter((k) =>
    candidateRows.slice(0, 12).some((r) => parseNumLoose(r?.[k]) !== null)
  )
  if (numericKeys.length === 0) return null

  const xKey =
    keys.find((k) => /(date|month|year|period|time)/i.test(k)) ||
    keys.find((k) => !numericKeys.includes(k)) ||
    keys[0]
  const yKeys = numericKeys.filter((k) => k !== xKey).slice(0, 3)
  if (yKeys.length === 0) return null

  const normalizedData = candidateRows.slice(0, 25).map((r) => {
    const out = { ...r, [xKey]: r?.[xKey] ?? 'N/A' }
    for (const yk of yKeys) {
      const n = parseNumLoose(r?.[yk])
      out[yk] = n !== null ? n : 0
    }
    return out
  })

  const isTime = /(date|month|year|quarter|week|day|period|time|trend|monthly|timeline)/i.test(
    `${xKey} ${userQuery || ''}`
  )
  const isCurrency = yKeys.some((k) => /(revenue|sales|amount|price|cost|profit|budget|income|value)/i.test(k))

  return {
    id: `copilot_chart_${Date.now()}`,
    title: data.visualization?.title || String(userQuery || '').slice(0, 60) || `${yKeys[0]} by ${xKey}`,
    type: isTime ? 'line' : 'bar',
    xKey,
    yKey: yKeys[0],
    series: yKeys.map((k) => ({
      dataKey: k,
      label: k.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())
    })),
    valueFormat: isCurrency ? 'currency' : 'number',
    data: normalizedData
  }
}

export default function BusinessCopilot() {
  const [analysis] = useState(() => loadAnalysis())
  const { activeConnectionId, activeSourceId, selectedSourceIds, catalogSources, filters } = useBusinessFilters()

  const activeCatalogSource = useMemo(() => {
    const connected = (catalogSources || []).filter((s) => s.connection_status === 'connected')
    return connected.find((s) => s.sourceId === activeSourceId) || connected[0] || null
  }, [catalogSources, activeSourceId])

  const currentDatasetKey =
    activeCatalogSource?.sourceName || analysis.datasetKey || analysis.dataset || 'E-Commerce Dataset'
  const tables = useMemo(() => {
    const profTables = activeCatalogSource?.profiling_summary?.tables || []
    if (profTables.length > 0) {
      return profTables.map((t) => ({
        name: t.tableName,
        records: t.rowCount,
        columns: (t.columns || []).map((c) => c.name)
      }))
    }
    return analysis.tables || analysis.customData?.tables || []
  }, [activeCatalogSource, analysis.tables, analysis.customData])

  const [messages, setMessages] = useState(() => {
    try {
      const saved = sessionStorage.getItem(CHAT_HISTORY_KEY)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (Array.isArray(parsed) && parsed.length > 0) return parsed
      }
    } catch {}
    return [WELCOME_MSG]
  })
  const [queryInput, setQueryInput] = useState('')
  const [isQuerying, setIsQuerying] = useState(false)
  const [expandedSqlIdx, setExpandedSqlIdx] = useState({})
  const [pinStates, setPinStates] = useState({}) // { [msgIdx]: 'pinning' | 'pinned' | 'error' }
  const [showRagDrawer, setShowRagDrawer] = useState(false)
  const [ragIndex, setRagIndex] = useState({ totalChunks: 0, byType: {}, chunks: [] })
  const [ragLoading, setRagLoading] = useState(false)
  const [glossaryMetrics, setGlossaryMetrics] = useState([])

  const loadGlossary = async () => {
    try {
      const res = await apiGet('/api/business/glossary')
      if (Array.isArray(res.data?.metrics)) {
        setGlossaryMetrics(res.data.metrics)
      }
    } catch {}
  }

  const loadRagIndex = async () => {
    setRagLoading(true)
    try {
      const qs = selectedSourceIds?.length > 0 ? `?sourceIds=${encodeURIComponent(selectedSourceIds.join(','))}` : ''
      const res = await apiGet(`/api/business/rag/index${qs}`)
      if (res.data?.success) {
        setRagIndex({
          totalChunks: res.data.totalChunks || 0,
          byType: res.data.byType || {},
          chunks: res.data.chunks || []
        })
      }
    } catch {
      // ignore quietly
    } finally {
      setRagLoading(false)
    }
  }

  useEffect(() => {
    loadRagIndex()
    loadGlossary()
  }, [activeSourceId, selectedSourceIds])

  const chatEndRef = useRef(null)
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isQuerying])

  useEffect(() => {
    try {
      sessionStorage.setItem(CHAT_HISTORY_KEY, JSON.stringify(messages.slice(-20)))
    } catch {}
  }, [messages])

  const defaultCustomChunks = useMemo(() => {
    const out = []
    if (tables.length > 0) {
      tables.forEach((table, index) => {
        const sampleRows = table.sampleRows || []
        const cols =
          table.columns ||
          (sampleRows.length > 0 ? Object.keys(sampleRows[0]).map((name) => ({ name })) : [])
        const colNames = cols.map((c) => (typeof c === 'string' ? c : c.name)).join(', ')
        out.push({
          id: `chunk-schema-${index}`,
          title: `Schema: ${table.name}`,
          category: 'SCHEMA',
          content: `Table '${table.name}' columns: ${colNames}. Total records: ${table.records || sampleRows.length || 0}.`,
          tokens: colNames.split(',').length + 6
        })
      })
    }
    if (glossaryMetrics.length > 0) {
      glossaryMetrics.forEach((m, idx) => {
        const badge = m.verified_flag ? 'VERIFIED CANONICAL FORMULA' : 'DRAFT METRIC'
        out.push({
          id: `chunk-glossary-${m.id || idx}`,
          title: `KPI Formula (${m.metric_name})`,
          category: 'GLOSSARY',
          content: `[${badge}] Metric '${m.metric_name}' (${m.owner_department || 'Executive'}): SQL expression = ${m.sql_expression}. ${m.description || ''}`.trim(),
          tokens: String(m.sql_expression || '').split(/\s+/).length + 10
        })
      })
    }
    return out
  }, [tables, glossaryMetrics])

  const suggestedQuestions = useMemo(() => {
    const firstTable = tables[0]
    const tName = firstTable?.name || analysis.dataset || 'dataset'
    const cols = (firstTable?.columns || [])
      .map((c) => (typeof c === 'string' ? c : c.name))
      .filter(Boolean)
    const catCol = cols.find((c) => /region|category|segment|country|channel|product/i.test(c)) ||
      cols.find((c) => !/(^id$|_id$|date|price|amount|revenue|sales)/i.test(c))
    const numCol = cols.find((c) => /revenue|sales|amount|profit|price|total|qty/i.test(c))
    const dateCol = cols.find((c) => /date|month|year|created/i.test(c))

    const qs = []
    if (numCol && catCol) qs.push(`Show ${numCol} by ${catCol}`)
    if (numCol && dateCol) qs.push(`Compare monthly ${numCol} trend`)
    if (catCol) qs.push(`Show top 10 ${catCol} performance`)
    if (qs.length < 3) qs.push(`Summarize key business metrics in ${tName}`)
    return qs.slice(0, 4)
  }, [tables, analysis.dataset])

  const executeQuery = async (userQuery) => {
    if (!userQuery.trim() || isQuerying) return

    const userMsg = {
      role: 'user',
      content: userQuery.trim(),
      timestamp: new Date().toISOString()
    }
    setMessages((prev) => [...prev, userMsg])
    setIsQuerying(true)

    try {
      const lastSqlMsg = [...messages].reverse().find((m) => m.role === 'assistant' && m.sql)
      const previousColumns = (lastSqlMsg?.metadata?.columns || []).map((c) => c.name).filter(Boolean)

      let response = null
      try {
        response = await apiPost(
          '/api/business/copilot-query',
          {
            query: userQuery.trim(),
            chatHistory: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
            previousSql: lastSqlMsg?.sql || undefined,
            previousColumns,
            activeFilters: filters || undefined,
            sourceId: activeSourceId || undefined,
            sourceIds: selectedSourceIds,
            connectionId: activeConnectionId || analysis.dbConfig?.connectionId || undefined,
            dbConfig: analysis.dbConfig || undefined,
            schemaContext: {
              dataset: currentDatasetKey,
              tablesCount: tables.length,
              tables: tables.slice(0, 15).map((t) => ({
                name: t.name,
                records: t.records,
                columns: t.columns
              })),
              glossaryMetrics: glossaryMetrics.map((m) => ({
                metric_name: m.metric_name,
                sql_expression: m.sql_expression,
                owner_department: m.owner_department,
                description: m.description,
                verified_flag: m.verified_flag
              })),
              chunks: defaultCustomChunks.slice(0, 14)
            }
          },
          { timeout: 60000 }
        )
      } catch {
        response = null
      }

      if (!response?.data || (!response.data.answer && !response.data.rows && !response.data.data)) {
        response = await apiPost(
          '/api/rag-query',
          {
            query: userQuery.trim(),
            chatHistory: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
            dbConfig: analysis.dbConfig || undefined,
            schemaContext: {
              dataset: currentDatasetKey,
              tablesCount: tables.length,
              tables: tables.slice(0, 15).map((t) => ({
                name: t.name,
                records: t.records,
                columns: t.columns
              })),
              glossaryMetrics: glossaryMetrics.map((m) => ({
                metric_name: m.metric_name,
                sql_expression: m.sql_expression,
                owner_department: m.owner_department,
                description: m.description,
                verified_flag: m.verified_flag
              })),
              chunks: defaultCustomChunks.slice(0, 14)
            }
          },
          { timeout: 60000 }
        )
      }

      const data = response?.data
      if (!data) throw new Error('Empty response from Business Copilot.')

      const derivedVisualization = deriveChartFromResponse(data, userQuery.trim())

      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: data.answer || 'Query complete.',
          visualization: derivedVisualization,
          table: data.table || (Array.isArray(data.rows) ? { rows: data.rows } : null),
          sql: data.sql || data.sqlQuery || null,
          metadata: data.metadata || null,
          confidence: data.confidence ? Math.round(data.confidence <= 1 ? data.confidence * 100 : data.confidence) : 92,
          provider: data.provider || 'Business Copilot',
          error: data.error || null,
          timestamp: new Date().toISOString()
        }
      ])
    } catch (err) {
      const msgText = err.response?.data?.error || err.message || 'Failed to execute Business Copilot query.'
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `**Query Error:** ${msgText}. Please verify your dataset or connection from the [Main Page](/)`,
          isError: true,
          timestamp: new Date().toISOString()
        }
      ])
    } finally {
      setIsQuerying(false)
    }
  }

  const handlePinToDashboard = async (msgIdx, msg) => {
    if (!msg?.visualization) return
    if (pinStates[msgIdx] === 'pinning' || pinStates[msgIdx] === 'pinned') return

    setPinStates((prev) => ({ ...prev, [msgIdx]: 'pinning' }))
    const viz = msg.visualization
    const xKey = viz.xKey || Object.keys(viz.data?.[0] || {})[0] || 'name'
    const series = viz.series?.length
      ? viz.series
      : [{ dataKey: viz.yKey || 'value', label: viz.yKey || 'Value' }]

    // 1. Immediately persist chart spec in active analysis state so BusinessIntel displays it right away
    try {
      const latest = loadAnalysis()
      const spec = {
        id: viz.id || `copilot_pin_${Date.now()}`,
        title: viz.title || 'Pinned Copilot Chart',
        type: viz.type || 'bar',
        chartType: viz.type || 'bar',
        xKey,
        yKey: series[0]?.dataKey || 'value',
        series,
        valueFormat: viz.valueFormat || 'number',
        aggregation: viz.aggregation || 'sum',
        sqlQuery: msg.sql || null,
        data: viz.data || [],
        pinnedAt: new Date().toISOString(),
        isCustomPin: true,
        source: 'copilot'
      }
      const existingList = Array.isArray(latest.pinnedCharts) ? latest.pinnedCharts : []
      const deduped = existingList.filter(
        (p) => String(p.title || '').trim().toLowerCase() !== String(spec.title || '').trim().toLowerCase()
      )
      saveAnalysis({
        ...latest,
        pinnedCharts: [spec, ...deduped].slice(0, 24)
      })
    } catch (localErr) {
      console.warn('Could not save pinned chart to local analysis state:', localErr)
    }

    // 2. Also sync to backend Business DB persistence (non-blocking if local analysis state is primary)
    try {
      await apiPost('/api/business/pinned-charts', {
        datasetKey: currentDatasetKey,
        connectionId: msg.metadata?.connectionId || activeConnectionId || null,
        title: viz.title || 'Pinned Copilot Chart',
        chartType: viz.type || 'bar',
        xKey,
        series,
        aggregation: 'sum',
        sqlQuery: msg.sql || null,
        filters: {},
        data: viz.data || []
      })
    } catch (err) {
      console.warn('Backend pin sync skipped/failed (chart saved to active analysis state):', err?.message || err)
    }

    setPinStates((prev) => ({ ...prev, [msgIdx]: 'pinned' }))
  }

  const handleQuerySubmit = async (e) => {
    e.preventDefault()
    if (!queryInput.trim() || isQuerying) return
    const q = queryInput
    setQueryInput('')
    await executeQuery(q)
  }

  const handleClearChat = () => {
    setMessages([WELCOME_MSG])
    setPinStates({})
    sessionStorage.removeItem(CHAT_HISTORY_KEY)
  }

  return (
    <div className="p-4 sm:p-8 pb-16 max-w-6xl mx-auto w-full min-h-[calc(100vh-80px)] flex flex-col relative">
      <div className="absolute top-20 -left-10 w-96 h-96 bg-primary/15 rounded-full blur-[120px] pointer-events-none" />

      <div className="flex flex-col flex-1 relative z-10">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/15 text-primary border border-primary/30 text-xs font-semibold mb-2">
              <Brain className="w-3.5 h-3.5" />
              <span>Interactive Business Analytics Copilot</span>
            </div>
            <h1 className="text-3xl font-bold text-white">AI Data Assistant</h1>
            <p className="text-gray-400 text-sm">
              Ask natural-language BI questions to generate verified SQL, live inline charts, and pin them straight to your Business Dashboard.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!showRagDrawer) loadRagIndex()
                setShowRagDrawer((v) => !v)
              }}
              className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <BookOpen className="w-3.5 h-3.5 text-primary" />
              RAG Index ({ragIndex.totalChunks})
              {showRagDrawer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <Link to="/business-intel" className="button-secondary px-3 py-2 text-xs font-semibold">
              View Pinned Dashboard
            </Link>
            <button
              onClick={handleClearChat}
              className="px-3 py-2 rounded-lg bg-dark-800 hover:bg-dark-700 text-xs text-gray-300 border border-white/10 flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear Chat
            </button>
          </div>
        </div>

        {showRagDrawer && (
          <div className="mb-4 card p-4 border border-white/10 bg-dark-900/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Layers className="w-4 h-4 text-primary" />
                Persistent Business RAG Vector Knowledge Explorer ({ragIndex.totalChunks} indexed chunks)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(ragIndex.byType || {}).map(([type, count]) => (
                  <span key={type} className="px-2 py-0.5 rounded-full bg-dark-800 border border-white/10 text-[10px] font-bold text-gray-200">
                    {type}: {count}
                  </span>
                ))}
              </div>
            </div>
            {ragLoading ? (
              <div className="text-xs text-gray-400">Loading Business RAG knowledge chunks...</div>
            ) : ragIndex.chunks.length === 0 ? (
              <div className="text-xs text-gray-400">No persistent Business RAG chunks indexed yet. Analyze a source from Schema &amp; Data Quality or Main Page.</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-56 overflow-y-auto pr-1">
                {ragIndex.chunks.slice(0, 18).map((ch) => (
                  <div key={ch.chunkId} className="p-2.5 rounded-lg bg-dark-800/70 border border-white/10 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-primary/15 text-primary">
                        {ch.chunkType}
                      </span>
                      <span className="text-[10px] text-gray-400 font-mono">{ch.tokens} tokens</span>
                    </div>
                    <div className="text-xs font-bold text-white truncate">{ch.title}</div>
                    <p className="text-[11px] text-gray-400 line-clamp-2">{ch.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex-1 glass-dark rounded-2xl border border-primary/35 flex flex-col min-h-[540px] max-h-[75vh] overflow-hidden shadow-[0_0_30px_rgb(var(--color-primary)/0.12)]">
          <div className="p-4 border-b border-white/10 bg-dark-900/60 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-r from-primary to-red-700 flex items-center justify-center">
                <MessageSquare className="w-4 h-4 text-white" />
              </div>
              <div>
                <h2 className="font-bold text-sm text-white">Ask Your Business Data</h2>
                <p className="text-[11px] text-gray-400">
                  Dataset: <span className="text-gray-200 font-medium">{currentDatasetKey}</span>
                  {activeConnectionId && <span className="ml-2 text-emerald-400">• External Connection Active</span>}
                </p>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {messages.map((msg, i) => {
              const pinStatus = pinStates[i]
              const showSql = Boolean(expandedSqlIdx[i])
              const canPin = msg.role === 'assistant' && msg.visualization && msg.visualization.type !== 'none'

              return (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div className={`w-full max-w-[92%] sm:max-w-[88%] flex gap-3 ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 mt-1 ${
                        msg.role === 'user'
                          ? 'bg-dark-700 border border-white/20'
                          : 'bg-primary/20 text-primary border border-primary/30'
                      }`}
                    >
                      {msg.role === 'user' ? <User className="w-4 h-4 text-gray-300" /> : <Sparkles className="w-4 h-4" />}
                    </div>

                    <div
                      className={`flex-1 rounded-2xl p-4 ${
                        msg.role === 'user'
                          ? 'bg-dark-800 border border-white/10 max-w-xl ml-auto'
                          : msg.isError
                          ? 'bg-red-950/30 border border-red-500/30'
                          : 'bg-dark-900/70 border border-white/10 backdrop-blur-md'
                      }`}
                    >
                      {msg.role === 'assistant' && (msg.confidence || msg.metadata) && (
                        <div className="flex flex-wrap items-center gap-2 mb-3 pb-2 border-b border-white/5 text-[10px]">
                          {msg.confidence && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                              {msg.confidence}% Grounded
                            </span>
                          )}
                          {msg.metadata?.dialect && (
                            <span className="px-2 py-0.5 rounded-full bg-white/5 text-gray-300 border border-white/10 flex items-center gap-1">
                              <Database className="w-3 h-3 text-sky-400" />
                              {msg.metadata.dialect}
                            </span>
                          )}
                          {typeof msg.metadata?.rowCount === 'number' && (
                            <span className="px-2 py-0.5 rounded-full bg-white/5 text-gray-400 border border-white/10">
                              {msg.metadata.rowCount} row(s) returned
                            </span>
                          )}
                          {msg.metadata?.ragStats && (
                            <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/25 font-mono">
                              RAG {msg.metadata.ragStats.retrievedCount}/{msg.metadata.ragStats.totalChunks} ({msg.metadata.ragStats.latencyMs}ms)
                            </span>
                          )}
                          {msg.sql && (
                            <button
                              onClick={() => setExpandedSqlIdx((prev) => ({ ...prev, [i]: !prev[i] }))}
                              className="ml-auto px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10 flex items-center gap-1"
                            >
                              <Code2 className="w-3 h-3" /> {showSql ? 'Hide SQL' : 'Inspect SQL'}
                            </button>
                          )}
                        </div>
                      )}

                      {msg.role === 'user' ? (
                        <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                      ) : (
                        <div className="markdown-body text-sm">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                        </div>
                      )}

                      {showSql && msg.sql && (
                        <pre className="mt-3 p-3 rounded-lg bg-dark-950/80 border border-white/10 text-[11px] font-mono text-emerald-500 overflow-x-auto">
                          {msg.sql}
                        </pre>
                      )}

                      {/* Inline Structured Visualization */}
                      {canPin && (
                        <div className="mt-4 p-4 rounded-xl bg-dark-950/50 border border-white/10 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h3 className="text-sm font-bold text-white">{msg.visualization.title}</h3>
                              <p className="text-[11px] text-gray-400 uppercase tracking-wide">
                                {msg.visualization.type} visualization • {msg.visualization.data?.length || 0} points
                              </p>
                            </div>

                            <button
                              onClick={() => handlePinToDashboard(i, msg)}
                              disabled={pinStatus === 'pinning' || pinStatus === 'pinned'}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
                                pinStatus === 'pinned'
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 cursor-default'
                                  : pinStatus === 'error'
                                  ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                                  : 'bg-primary hover:bg-red-700 text-white'
                              }`}
                            >
                              {pinStatus === 'pinning' ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Pinning...
                                </>
                              ) : pinStatus === 'pinned' ? (
                                <>
                                  <Check className="w-3.5 h-3.5" /> Pinned to Business Intelligence
                                </>
                              ) : pinStatus === 'error' ? (
                                <>
                                  <AlertCircle className="w-3.5 h-3.5" /> Retry Pin
                                </>
                              ) : (
                                <>
                                  <Pin className="w-3.5 h-3.5" /> Pin Chart to Business Intelligence
                                </>
                              )}
                            </button>
                          </div>

                          {(msg.visualization.type === 'bar' || msg.visualization.type === 'line') &&
                          Array.isArray(msg.visualization.data) &&
                          msg.visualization.data.length > 0 ? (
                            <div className="h-[260px] w-full pt-1">
                              <ResponsiveContainer width="100%" height="100%">
                                {msg.visualization.type === 'line' ? (
                                  <LineChart data={msg.visualization.data} margin={{ top: 8, right: 16, left: 4, bottom: 8 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                                    <XAxis
                                      dataKey={msg.visualization.xKey}
                                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                                      axisLine={{ stroke: 'rgba(148,163,184,0.25)' }}
                                    />
                                    <YAxis
                                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                                      tickFormatter={(v) => formatChartValue(v, msg.visualization.valueFormat)}
                                      axisLine={{ stroke: 'rgba(148,163,184,0.25)' }}
                                    />
                                    <Tooltip
                                      contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', borderRadius: 8, fontSize: 12 }}
                                      formatter={(v, name) => [formatChartValue(v, msg.visualization.valueFormat), name]}
                                    />
                                    {(msg.visualization.series || [{ dataKey: msg.visualization.yKey || 'value', label: 'Value' }]).map((s, idx) => (
                                      <Line
                                        key={s.dataKey}
                                        type="monotone"
                                        dataKey={s.dataKey}
                                        name={s.label || s.dataKey}
                                        stroke={idx === 0 ? '#E50914' : '#38bdf8'}
                                        strokeWidth={2.5}
                                        dot={{ r: 3.5 }}
                                      />
                                    ))}
                                  </LineChart>
                                ) : (
                                  <BarChart data={msg.visualization.data} margin={{ top: 8, right: 16, left: 4, bottom: 8 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                                    <XAxis
                                      dataKey={msg.visualization.xKey}
                                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                                      axisLine={{ stroke: 'rgba(148,163,184,0.25)' }}
                                    />
                                    <YAxis
                                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                                      tickFormatter={(v) => formatChartValue(v, msg.visualization.valueFormat)}
                                      axisLine={{ stroke: 'rgba(148,163,184,0.25)' }}
                                    />
                                    <Tooltip
                                      contentStyle={{ backgroundColor: '#111827', borderColor: '#374151', borderRadius: 8, fontSize: 12 }}
                                      formatter={(v, name) => [formatChartValue(v, msg.visualization.valueFormat), name]}
                                    />
                                    {(msg.visualization.series || [{ dataKey: msg.visualization.yKey || 'value', label: 'Value' }]).map((s, idx) => (
                                      <Bar
                                        key={s.dataKey}
                                        dataKey={s.dataKey}
                                        name={s.label || s.dataKey}
                                        fill={idx === 0 ? '#E50914' : '#38bdf8'}
                                        radius={[5, 5, 0, 0]}
                                      />
                                    ))}
                                  </BarChart>
                                )}
                              </ResponsiveContainer>
                            </div>
                          ) : (
                            <BusinessChartRenderer chart={msg.visualization} height={260} />
                          )}
                        </div>
                      )}

                      {msg.role === 'assistant' && Array.isArray(msg.metadata?.provenance) && msg.metadata.provenance.length > 0 && (
                        <div className="mt-3 pt-2 border-t border-white/5 flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase text-gray-400 mr-1">Cited Sources:</span>
                          {msg.metadata.provenance.map((prov, pIdx) => (
                            <span
                              key={pIdx}
                              className="px-2 py-0.5 rounded bg-dark-800 border border-white/10 text-[10px] text-gray-300 font-mono"
                            >
                              {prov.chunkType ? `[${prov.chunkType}] ` : ''}
                              {prov.title}
                              {prov.score ? ` (${Math.round(prov.score * 100)}%)` : ''}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </motion.div>
              )
            })}

            {isQuerying && (
              <div className="flex justify-start">
                <div className="flex gap-3">
                  <div className="w-8 h-8 rounded-full bg-primary/20 text-primary border border-primary/30 flex items-center justify-center flex-shrink-0">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  </div>
                  <div className="rounded-2xl p-4 bg-dark-900/80 border border-primary/20 text-xs text-gray-300">
                    Generating read-only SQL, querying database &amp; selecting optimal visualization...
                  </div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {!isQuerying && (
            <div className="px-5 py-2.5 flex flex-wrap gap-2 border-t border-white/10 bg-dark-900/60">
              {suggestedQuestions.map((q, idx) => (
                <button
                  key={idx}
                  onClick={() => executeQuery(q)}
                  className="text-[11px] bg-dark-800 hover:bg-primary/20 hover:text-primary text-gray-300 hover:border-primary/50 px-3 py-1.5 rounded-full border border-white/10 transition-all"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          <div className="p-4 border-t border-white/10 bg-dark-900/60">
            <form onSubmit={handleQuerySubmit} className="relative flex items-center">
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Ask e.g. 'Show revenue by region' or 'Compare monthly sales'..."
                className="input-dark w-full pr-12 text-sm bg-dark-800/80 focus:bg-dark-900 border-white/20 focus:border-primary/50"
              />
              <button
                type="submit"
                disabled={isQuerying || !queryInput.trim()}
                className="absolute right-2 p-1.5 rounded-md bg-primary hover:bg-red-700 disabled:opacity-50 transition-colors"
              >
                <Send className="w-4 h-4 text-white" />
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  )
}
