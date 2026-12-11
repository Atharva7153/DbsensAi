import React, { useState, useRef, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import {
  Brain, Database, Sparkles, MessageSquare, Send, RefreshCw,
  FileText, CornerDownRight, Zap, Layers, User, Code2
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiPost } from '../../../shared/lib/apiClient'
import { loadAnalysis, queryRAGKnowledgeBase } from '../../../shared/lib/analysisState'
import Mermaid from '../../../shared/components/Mermaid'

export default function RAGKnowledge() {
  const [analysis] = useState(() => loadAnalysis())
  const [selectedChunkIndex, setSelectedChunkIndex] = useState(0)
  const [lastLatencyMs, setLastLatencyMs] = useState(null)
  const [totalIndexedChunks, setTotalIndexedChunks] = useState(null)

  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content: 'Hello! I am your **AI Data Assistant** (Hybrid Text-to-SQL + ChromaDB Schema Search). Ask questions about your tables, metrics, or data quality.',
      retrievedChunks: [],
      timestamp: new Date().toISOString()
    }
  ])
  const [queryInput, setQueryInput] = useState('')
  const [isQuerying, setIsQuerying] = useState(false)

  const chatEndRef = useRef(null)
  const scrollToBottom = () => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  useEffect(() => {
    scrollToBottom()
  }, [messages, isQuerying])

  const currentDatasetKey = analysis.datasetKey || 'E-Commerce Dataset'
  const tables = analysis.tables || analysis.customData?.tables || []

  const defaultCustomChunks = useMemo(() => {
    const out = []
    if (tables.length > 0) {
      tables.forEach((table, index) => {
        const sampleRows = table.sampleRows || []
        const cols = table.columns || (sampleRows.length > 0 ? Object.keys(sampleRows[0]).map(name => ({ name })) : [])
        const colNames = cols.map(c => typeof c === 'string' ? c : c.name).join(', ')
        out.push({
          id: `chunk-schema-${index}`,
          title: `Schema: ${table.name}`,
          category: 'SCHEMA',
          content: `Table '${table.name}' columns: ${colNames}. Total records: ${table.records || sampleRows.length || 0}.`,
          tokens: colNames.split(',').length + 6
        })
      })
    } else if (analysis.customData?.sampleRows?.length > 0) {
      const sampleRows = analysis.customData.sampleRows
      const colNames = Object.keys(sampleRows[0]).join(', ')
      out.push({
        id: 'chunk-schema-csv',
        title: 'Dataset Schema',
        category: 'SCHEMA',
        content: `Columns: ${colNames}. Total records: ${analysis.customData.totalRecords || sampleRows.length}.`,
        tokens: colNames.split(',').length + 5
      })
    }
    return out
  }, [tables, analysis.customData])

  const rawChunks = analysis.ragChunks?.length ? analysis.ragChunks : (analysis.customData?.ragChunks || [])
  const chunksList = rawChunks.length > 0 ? rawChunks : defaultCustomChunks

  // Dynamic dataset-aware suggested questions (never hardcoded to E-Commerce/Orders)
  const suggestedQuestions = useMemo(() => {
    const firstTable = tables[0]
    const tName = firstTable?.name || analysis.dataset || 'dataset'
    const cols = (firstTable?.columns || []).map(c => typeof c === 'string' ? c : c.name).filter(Boolean)
    const firstCol = cols.find(c => !/(^id$|_id$)/i.test(c)) || cols[0]
    const numCol = cols.find(c => /amount|price|revenue|total|score|count|qty|salary|age|gpa|balance/i.test(c))

    const qs = [
      `How many rows are in ${tName} and what are the columns?`,
      firstCol ? `Show top distinct values and counts for ${firstCol} in ${tName}` : `Summarize key patterns in ${tName}`,
      numCol ? `What are the min, max, and average of ${numCol} in ${tName}?` : `Are there any missing values or quality issues in ${tName}?`
    ]
    return qs
  }, [tables, analysis.dataset])

  const executeQuery = async (userQuery) => {
    if (!userQuery.trim()) return

    setMessages(prev => [...prev, { role: 'user', content: userQuery, timestamp: new Date().toISOString() }])
    setIsQuerying(true)

    try {
      const response = await apiPost('/api/rag-query', {
        query: userQuery,
        chatHistory: messages.slice(-6),
        dbConfig: analysis.dbConfig || analysis.customData?.dbConfig || undefined,
        schemaContext: {
          dataset: currentDatasetKey,
          tablesCount: tables.length || analysis.metrics?.tables || 0,
          tables: chunksList.slice(0, 15)
        }
      }, { timeout: 45000 })

      if (response.data?.success) {
        if (response.data.retrievalLatencyMs !== null && response.data.retrievalLatencyMs !== undefined) {
          setLastLatencyMs(response.data.retrievalLatencyMs)
        }
        if (response.data.totalChunks !== null && response.data.totalChunks !== undefined) {
          setTotalIndexedChunks(response.data.totalChunks)
        }

        setMessages(prev => [...prev, {
          role: 'assistant',
          content: response.data.answer,
          confidence: response.data.confidence || 90,
          provider: response.data.provider || 'AI Backend',
          sqlQuery: response.data.sqlQuery || null,
          retrievedChunks: response.data.retrievedChunks || [],
          timestamp: new Date().toISOString()
        }])
      } else {
        throw new Error(response.data?.error || 'Backend response unsuccessful')
      }
    } catch (err) {
      console.warn('Backend query error, falling back to offline summary:', err.message)
      const fallback = queryRAGKnowledgeBase(userQuery, currentDatasetKey)
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: fallback.answer,
        confidence: fallback.confidence,
        provider: fallback.provider,
        retrievedChunks: fallback.retrievedChunks,
        timestamp: new Date().toISOString()
      }])
    } finally {
      setIsQuerying(false)
    }
  }

  const handleQuerySubmit = async (e) => {
    e.preventDefault()
    const q = queryInput
    setQueryInput('')
    await executeQuery(q)
  }

  const containerVariants = { hidden: { opacity: 0 }, visible: { opacity: 1, transition: { staggerChildren: 0.1 } } }
  const itemVariants = { hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }

  return (
    <div className="p-4 sm:p-8 pb-20 max-w-[1600px] mx-auto w-full min-h-[calc(100vh-80px)] lg:h-[calc(100vh-80px)] flex flex-col relative">
      <div className="absolute top-20 -left-10 w-96 h-96 bg-primary/20 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-10 -right-10 w-96 h-96 bg-secondary/20 rounded-full blur-[120px] pointer-events-none" />

      <motion.div variants={containerVariants} initial="hidden" animate="visible" className="flex flex-col h-full relative z-10">
        {/* Header */}
        <motion.div variants={itemVariants} className="mb-6 flex-shrink-0">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-secondary/20 text-secondary border border-secondary/30 text-xs font-semibold mb-3">
            <Brain className="w-3.5 h-3.5" />
            <span>Hybrid Text-to-SQL + ChromaDB Schema Index</span>
          </div>
          <h1 className="text-3xl font-bold mb-2">AI Data Assistant</h1>
          <p className="text-gray-400 text-sm">
            Queries your isolated database with read-only SQL grounded in ChromaDB schema embeddings
          </p>
        </motion.div>

        <div className="flex flex-col lg:flex-row gap-6 flex-1 min-h-0">
          {/* Left: Chat Interface */}
          <motion.div variants={itemVariants} className="flex-1 glass-dark rounded-2xl border border-primary/40 flex flex-col min-h-[500px] overflow-hidden shadow-[0_0_30px_rgb(var(--color-primary)/0.15)] relative">
            <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-secondary/5 pointer-events-none" />

            <div className="p-4 border-b border-white/10 bg-dark-900/50 flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-r from-primary to-secondary flex items-center justify-center">
                <MessageSquare className="w-4 h-4 text-white" />
              </div>
              <div>
                <h2 className="font-bold text-sm">Ask Your Data</h2>
                <p className="text-[10px] text-gray-400">Schema-RAG retrieval + read-only SQL execution</p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {messages.map((msg, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div className={`max-w-[85%] flex gap-3 ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 mt-1 ${msg.role === 'user' ? 'bg-dark-700 border border-white/20' : 'bg-primary/20 text-primary border border-primary/30'}`}>
                      {msg.role === 'user' ? <User className="w-4 h-4 text-gray-300" /> : <Sparkles className="w-4 h-4" />}
                    </div>

                    <div className={`rounded-2xl p-4 relative ${msg.role === 'user' ? 'bg-dark-800 border border-white/10' : 'bg-dark-900/60 border border-primary/30 backdrop-blur-md'}`}>
                      <div className="relative z-10">
                        {msg.role === 'assistant' && msg.confidence && (
                          <div className="flex flex-wrap items-center gap-2 mb-3 pb-2 border-b border-white/5">
                            <span className="badge badge-success text-[10px] py-0.5">{msg.confidence}% Confidence</span>
                            {msg.provider && (
                              <span className="text-[10px] text-gray-400 font-mono">{msg.provider}</span>
                            )}
                          </div>
                        )}

                        {msg.role === 'user' ? (
                          <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                        ) : (
                          <div className="markdown-body">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={{
                                code: ({ inline, className, children, ...props }) => {
                                  const match = /language-(\w+)/i.exec(className || '')
                                  if (!inline && match && match[1].toLowerCase() === 'mermaid') {
                                    return <Mermaid chart={String(children).replace(/\n$/, '')} />
                                  }
                                  return <code className={className} {...props}>{children}</code>
                                }
                              }}
                            >
                              {msg.content}
                            </ReactMarkdown>
                          </div>
                        )}
                      </div>

                      {msg.sqlQuery && (
                        <div className="mt-3 pt-3 border-t border-white/10">
                          <p className="text-[10px] uppercase font-semibold text-gray-400 mb-1 flex items-center gap-1">
                            <Code2 className="w-3 h-3 text-primary" /> Executed SQL
                          </p>
                          <pre className="bg-dark-950 p-2 rounded-md border border-white/5 text-[11px] font-mono text-primary overflow-x-auto">{msg.sqlQuery}</pre>
                        </div>
                      )}

                      {msg.retrievedChunks && msg.retrievedChunks.length > 0 && (
                        <div className="mt-4 pt-3 border-t border-white/10">
                          <p className="text-[10px] uppercase font-semibold text-gray-400 mb-2 flex items-center gap-1">
                            <FileText className="w-3 h-3 text-secondary" /> Retrieved Schema Chunks
                          </p>
                          <div className="space-y-1.5">
                            {msg.retrievedChunks.map((chunk, idx) => (
                              <div key={idx} className="bg-dark-950 p-2 rounded-md border border-white/5 text-[11px] flex gap-2">
                                <CornerDownRight className="w-3 h-3 text-secondary flex-shrink-0 mt-0.5" />
                                <div>
                                  <span className="font-semibold text-gray-300 block mb-0.5">{chunk.title}</span>
                                  <span className="text-gray-500 font-mono block">{String(chunk.content || '').substring(0, 120)}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </motion.div>
              ))}

              {isQuerying && (
                <div className="flex justify-start">
                  <div className="flex gap-3">
                    <div className="w-8 h-8 rounded-full bg-primary/20 text-primary border border-primary/30 flex items-center justify-center flex-shrink-0">
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    </div>
                    <div className="rounded-2xl p-4 bg-dark-900/80 border border-primary/20 text-xs text-gray-400">
                      Retrieving schema chunks &amp; executing read-only SQL...
                    </div>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {messages.length <= 2 && !isQuerying && (
              <div className="px-6 py-2 flex flex-wrap gap-2">
                {suggestedQuestions.map((q, idx) => (
                  <button
                    key={idx}
                    onClick={() => executeQuery(q)}
                    className="text-[11px] bg-dark-800 hover:bg-primary/20 hover:text-primary text-gray-400 hover:border-primary/50 px-3 py-1.5 rounded-full border border-white/10 transition-all"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            <div className="p-4 border-t border-white/10 bg-dark-900/50">
              <form onSubmit={handleQuerySubmit} className="relative flex items-center">
                <input
                  type="text"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Ask anything about your database..."
                  className="input-dark w-full pr-12 text-sm bg-dark-800/80 focus:bg-dark-900 border-white/20 focus:border-primary/50 shadow-inner"
                />
                <button
                  type="submit"
                  disabled={isQuerying || !queryInput.trim()}
                  className="absolute right-2 p-1.5 rounded-md bg-primary hover:bg-primary/80 disabled:opacity-50 transition-colors"
                >
                  <Send className="w-4 h-4 text-white" />
                </button>
              </form>
            </div>
          </motion.div>

          {/* Right: Real Schema Vector Index Explorer */}
          <motion.div variants={itemVariants} className="w-full lg:w-80 xl:w-96 flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="glass-dark p-3 rounded-xl border border-white/10">
                <Database className="w-4 h-4 text-primary mb-1" />
                <p className="text-lg font-bold text-white">
                  {(totalIndexedChunks ?? chunksList.length).toLocaleString()}
                </p>
                <p className="text-[10px] text-gray-400">Indexed Schema Chunks</p>
              </div>
              <div className="glass-dark p-3 rounded-xl border border-white/10">
                <Zap className="w-4 h-4 text-secondary mb-1" />
                <p className="text-lg font-bold text-white">
                  {lastLatencyMs !== null ? `${lastLatencyMs} ms` : '—'}
                </p>
                <p className="text-[10px] text-gray-400">Last Retrieval Latency</p>
              </div>
            </div>

            <div className="glass-dark rounded-2xl border border-white/10 flex-1 flex flex-col min-h-0 overflow-hidden">
              <div className="p-4 border-b border-white/10 bg-dark-900/50">
                <h3 className="font-bold text-sm flex items-center gap-2">
                  <Layers className="w-4 h-4 text-accent" /> Schema Vector Index
                </h3>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {chunksList.length === 0 ? (
                  <p className="text-xs text-gray-500 p-3">No schema chunks indexed yet.</p>
                ) : (
                  chunksList.map((chunk, i) => (
                    <button
                      key={chunk.id || i}
                      onClick={() => setSelectedChunkIndex(i)}
                      className={`w-full text-left p-3 rounded-lg border text-xs transition-all ${
                        selectedChunkIndex === i
                          ? 'bg-primary/10 border-primary shadow-glow'
                          : 'bg-dark-900 border-white/5 hover:border-white/20'
                      }`}
                    >
                      <h4 className="font-bold text-white mb-1 truncate">{chunk.title}</h4>
                      <p className="text-gray-500 truncate">{chunk.content}</p>
                    </button>
                  ))
                )}
              </div>

              {chunksList[selectedChunkIndex] && (
                <div className="p-4 border-t border-white/10 bg-dark-900/80">
                  <span className="badge badge-info text-[9px] mb-2">{chunksList[selectedChunkIndex].category || 'SCHEMA'}</span>
                  <p className="text-xs text-gray-300 font-mono leading-relaxed mb-3 line-clamp-4">
                    {chunksList[selectedChunkIndex].content}
                  </p>
                  <div className="text-[10px] text-gray-500 font-mono flex justify-between">
                    <span>ID: {chunksList[selectedChunkIndex].id}</span>
                    <span>{chunksList[selectedChunkIndex].tokens || 0} tkns</span>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      </motion.div>
    </div>
  )
}
