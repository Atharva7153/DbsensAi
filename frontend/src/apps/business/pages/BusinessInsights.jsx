import React, { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import {
  TrendingUp,
  Globe,
  Lightbulb,
  CheckSquare,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  Search,
  Database,
  ShieldAlert,
  Loader2
} from 'lucide-react'
import { apiPost, buildApiHeaders } from '../../../shared/lib/apiClient'
import { useBusinessFilters } from '../context/BusinessFilterContext'

export default function BusinessInsights() {
  const { activeSourceId, selectedSourceIds, activeConnectionId, catalogSources } = useBusinessFilters()

  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Session-only search configuration (kept strictly in React state, never localStorage)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchProvider, setSearchProvider] = useState('tavily')
  const [searchApiKey, setSearchApiKey] = useState('')
  const [marketQuery, setMarketQuery] = useState('')
  const [searchDepth, setSearchDepth] = useState('basic')
  const [searchTopic, setSearchTopic] = useState('news')
  const [timeRange, setTimeRange] = useState('month')
  const [extractedByUrl, setExtractedByUrl] = useState({})
  const [extractingUrl, setExtractingUrl] = useState(null)

  const runAnalysis = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const extraHeaders = buildApiHeaders()
      if (searchApiKey.trim()) {
        extraHeaders['x-market-search-key'] = searchApiKey.trim()
        extraHeaders['x-market-search-provider'] = searchProvider
      }

      const resp = await apiPost(
        '/api/business/trends/analyze',
        {
          sourceId: activeSourceId || undefined,
          sourceIds: selectedSourceIds,
          connectionId: activeConnectionId || undefined,
          marketQuery: marketQuery.trim() || undefined,
          searchDepth,
          topic: searchTopic,
          timeRange
        },
        { headers: extraHeaders, timeout: 45000 }
      )
      setReport(resp.data)
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to compute Trend & Market Intelligence.')
    } finally {
      setLoading(false)
    }
  }, [activeSourceId, selectedSourceIds, activeConnectionId, marketQuery, searchApiKey, searchProvider, searchDepth, searchTopic, timeRange])

  const handleExtractArticle = async (url) => {
    if (!url || extractingUrl) return
    if (extractedByUrl[url]) {
      setExtractedByUrl((prev) => {
        const next = { ...prev }
        delete next[url]
        return next
      })
      return
    }
    setExtractingUrl(url)
    try {
      const extraHeaders = buildApiHeaders()
      if (searchApiKey.trim()) {
        extraHeaders['x-market-search-key'] = searchApiKey.trim()
        extraHeaders['x-market-search-provider'] = searchProvider
      }
      const resp = await apiPost(
        '/api/business/trends/extract',
        {
          url,
          query: report?.externalResearch?.queryUsed || marketQuery || '',
          extractDepth: searchDepth === 'advanced' ? 'advanced' : 'basic'
        },
        { headers: extraHeaders, timeout: 25000 }
      )
      const first = resp.data?.results?.[0]
      setExtractedByUrl((prev) => ({
        ...prev,
        [url]: first?.rawContent || 'No extractable article body returned by source.'
      }))
    } catch (err) {
      setExtractedByUrl((prev) => ({
        ...prev,
        [url]: `Extract unavailable: ${err.response?.data?.error || err.message}`
      }))
    } finally {
      setExtractingUrl(null)
    }
  }

  useEffect(() => {
    runAnalysis()
  }, [activeSourceId, activeConnectionId])

  const activeSourceObj = catalogSources.find((s) => s.sourceId === activeSourceId)

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            DBSense Trend &amp; Market Intelligence
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Business Insights &amp; Market Context</h1>
          <p className="text-sm text-gray-400 mt-1">
            Separates verified internal SQL trend telemetry from live external market research, hypotheses, and recommended actions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeSourceObj && (
            <span className="text-xs px-3 py-1.5 rounded-lg bg-dark-900 border border-white/10 text-gray-300 flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-primary" />
              {activeSourceObj.sourceName} ({activeSourceObj.sourceType})
            </span>
          )}
          <button
            onClick={() => setSearchOpen((o) => !o)}
            className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <Search className="w-3.5 h-3.5" /> Configure Live Search
          </button>
          <button
            onClick={runAnalysis}
            disabled={loading}
            className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh Intelligence
          </button>
        </div>
      </div>

      {/* Optional Session External Search Config */}
      {searchOpen && (
        <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Globe className="w-4 h-4 text-sky-500" /> External Market Search Provider (Session-Only)
            </h2>
            <span className="text-[11px] text-gray-400">Stored in memory only for this session; never saved to localStorage</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-gray-400 mb-1">Provider</label>
              <select
                value={searchProvider}
                onChange={(e) => setSearchProvider(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                <option value="tavily">Tavily Search API</option>
                <option value="serper">Serper News/Search API</option>
                <option value="brave">Brave Search API</option>
              </select>
            </div>
            <div>
              <label className="block text-gray-400 mb-1">API Key (or configure in backend .env)</label>
              <input
                type="password"
                placeholder="Paste provider API key..."
                value={searchApiKey}
                onChange={(e) => setSearchApiKey(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-gray-400 mb-1">Custom Market Query (optional)</label>
              <input
                type="text"
                placeholder="e.g. ecommerce electronics demand 2026"
                value={marketQuery}
                onChange={(e) => setMarketQuery(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-gray-400 mb-1">Tavily Topic Index</label>
              <select
                value={searchTopic}
                onChange={(e) => setSearchTopic(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                <option value="news">Industry News</option>
                <option value="finance">Finance &amp; Macro</option>
                <option value="general">General Web Research</option>
              </select>
            </div>
            <div>
              <label className="block text-gray-400 mb-1">Search Depth</label>
              <select
                value={searchDepth}
                onChange={(e) => setSearchDepth(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                <option value="basic">Basic (Fast &amp; Balanced)</option>
                <option value="advanced">Advanced (High-Precision Snippets)</option>
              </select>
            </div>
            <div>
              <label className="block text-gray-400 mb-1">Freshness Window</label>
              <select
                value={timeRange}
                onChange={(e) => setTimeRange(e.target.value)}
                className="w-full bg-dark-800/60 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                <option value="">Any Time</option>
                <option value="day">Past 24 Hours</option>
                <option value="week">Past Week</option>
                <option value="month">Past Month</option>
                <option value="year">Past Year</option>
              </select>
            </div>
          </div>
          <button onClick={runAnalysis} className="button-primary px-4 py-1.5 text-xs font-bold">
            Run Combined Internal + External Analysis
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-500 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !report ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card p-6 h-48 animate-pulse bg-dark-900/70 border border-white/10" />
          ))}
        </div>
      ) : report?.emptyDatabase ? (
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-3">
          <TrendingUp className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-xl font-bold text-white">No Active Business Dataset Selected</h2>
          <p className="text-sm text-gray-400">Connect Excel, CSV, SQL, DuckDB, Parquet, or Warehouse data to compute trends.</p>
          <Link to="/" className="button-primary inline-flex px-5 py-2 text-xs font-bold">
            Return to Main Page (Data Management)
          </Link>
        </div>
      ) : (
        report && (
          <div className="space-y-6">
            {/* 1. INTERNAL DATASET FINDINGS */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <TrendingUp className="w-5 h-5 text-emerald-500" />
                  1. Internal Data Findings
                </h2>
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 font-semibold">
                  Source: Active Workspace SQL ({report.activeTable})
                </span>
              </div>

              {report.internalFindings?.length === 0 ? (
                <div className="card p-5 border border-white/10 bg-dark-900/70 text-xs text-gray-400">
                  No multi-period numeric trends detected in the primary table.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {report.internalFindings.map((item) => (
                    <div key={item.id} className="card p-5 border border-white/10 bg-dark-900/70 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">
                          {item.origin === 'internal_dataset_signal' ? 'Internal / Synthetic Signals' : 'Internal SQL Telemetry'}
                        </span>
                        <span className="text-[11px] text-gray-400 font-mono">{item.table}</span>
                      </div>
                      <h3 className="text-sm font-bold text-white">{item.title}</h3>
                      <p className="text-xs text-gray-300 leading-relaxed">{item.description}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. VERIFIED EXTERNAL MARKET RESEARCH */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <Globe className="w-5 h-5 text-sky-500" />
                  2. Verified External Market Findings
                </h2>
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-500 border border-sky-500/30 font-semibold">
                  {report.externalResearch?.status === 'verified'
                    ? `Live Search: ${report.externalResearch.provider}`
                    : 'External Research Not Fetched'}
                </span>
              </div>

              {report.externalResearch?.findings?.length > 0 ? (
                <div className="space-y-4">
                  {report.externalResearch?.answer && (
                    <div className="card p-4 border border-sky-500/30 bg-sky-500/10 space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-bold uppercase text-sky-400">
                        <span>Tavily Live Web Synthesis</span>
                        {report.externalResearch.queryUsed && (
                          <span className="font-normal text-gray-400 truncate max-w-md">
                            Query: {report.externalResearch.queryUsed}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-200 leading-relaxed">{report.externalResearch.answer}</p>
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {report.externalResearch.findings.map((ext, idx) => (
                      <div key={idx} className="card p-5 border border-sky-500/25 bg-dark-900/70 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-sky-500">{ext.source}</span>
                          <span className="text-gray-400">Published: {ext.publishedDate}</span>
                        </div>
                        <h3 className="text-sm font-bold text-white">{ext.title}</h3>
                        <p className="text-xs text-gray-300 leading-relaxed">{ext.summary}</p>
                        {ext.url && (
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <a
                              href={ext.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-primary hover:underline font-semibold"
                            >
                              Original Source <ExternalLink className="w-3 h-3" />
                            </a>
                            <button
                              onClick={() => handleExtractArticle(ext.url)}
                              disabled={extractingUrl === ext.url}
                              className="text-[11px] px-2.5 py-1 rounded border border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 font-semibold flex items-center gap-1"
                            >
                              {extractingUrl === ext.url ? (
                                <><Loader2 className="w-3 h-3 animate-spin" /> Extracting...</>
                              ) : extractedByUrl[ext.url] ? (
                                'Hide Extract'
                              ) : (
                                'Deep Extract Article'
                              )}
                            </button>
                          </div>
                        )}
                        {ext.url && extractedByUrl[ext.url] && (
                          <div className="mt-2 p-3 rounded-lg bg-dark-800/80 border border-white/10 max-h-48 overflow-y-auto text-[11px] text-gray-300 whitespace-pre-wrap leading-relaxed">
                            {extractedByUrl[ext.url]}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="card p-5 border border-dashed border-white/15 bg-dark-900/50 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 text-xs text-gray-400">
                    <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                    <span>{report.externalResearch?.message || 'External research not fetched — Connect search.'}</span>
                  </div>
                  <button
                    onClick={() => setSearchOpen(true)}
                    className="button-secondary px-3 py-1.5 text-xs font-semibold"
                  >
                    Connect Search
                  </button>
                </div>
              )}
            </section>

            {/* 3 & 4. HYPOTHESES AND RECOMMENDATIONS */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <section className="space-y-3">
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <Lightbulb className="w-5 h-5 text-amber-500" />
                  3. Analytical Hypotheses
                </h2>
                <div className="space-y-3">
                  {(report.hypotheses || []).map((h, i) => (
                    <div key={i} className="card p-4 border border-amber-500/20 bg-dark-900/70 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] uppercase font-bold text-amber-500">
                        <span>{h.label || 'Hypothesis'}</span>
                        <span>Confidence: {h.confidence}</span>
                      </div>
                      <h3 className="text-sm font-bold text-white">{h.title}</h3>
                      <p className="text-xs text-gray-300 leading-relaxed">{h.statement}</p>
                    </div>
                  ))}
                </div>
              </section>

              <section className="space-y-3">
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <CheckSquare className="w-5 h-5 text-primary" />
                  4. Strategic Recommendations
                </h2>
                <div className="space-y-3">
                  {(report.recommendations || []).map((r, i) => (
                    <div key={i} className="card p-4 border border-primary/25 bg-dark-900/70 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] uppercase font-bold text-primary">
                        <span>{r.label || 'Recommendation'}</span>
                        <span>Priority: {r.priority}</span>
                      </div>
                      <h3 className="text-sm font-bold text-white">{r.title}</h3>
                      <p className="text-xs text-gray-300 leading-relaxed">{r.action}</p>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        )
      )}
    </div>
  )
}
