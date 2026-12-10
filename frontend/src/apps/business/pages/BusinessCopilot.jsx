import React, { useState, useRef, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import { Brain, Sparkles, MessageSquare, Send, RefreshCw, User } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiPost } from '../../../shared/lib/apiClient'
import { loadAnalysis, queryRAGKnowledgeBase } from '../../../shared/lib/analysisState'

export default function BusinessCopilot() {
  const [analysis] = useState(() => loadAnalysis())
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content: 'Hello! I am your **Business AI Data Assistant**. Ask any question about your revenue, customers, operations, or business trends.',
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

  const suggestedQuestions = useMemo(() => {
    const firstTable = tables[0]
    const tName = firstTable?.name || analysis.dataset || 'dataset'
    const cols = (firstTable?.columns || []).map(c => typeof c === 'string' ? c : c.name).filter(Boolean)
    const firstCol = cols.find(c => !/(^id$|_id$)/i.test(c)) || cols[0]
    const numCol = cols.find(c => /amount|price|revenue|total|score|count|qty|salary|age|gpa|balance/i.test(c))

    return [
      `Summarize key business metrics in ${tName}`,
      firstCol ? `What are the top performing categories by ${firstCol}?` : `Show top trends in ${tName}`,
      numCol ? `What is the total and average ${numCol} in ${tName}?` : `Are there any unusual drops or spikes in ${tName}?`
    ]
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
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: response.data.answer,
          confidence: response.data.confidence || 90,
          provider: response.data.provider || 'AI Backend',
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
    <div className="p-4 sm:p-8 pb-20 max-w-5xl mx-auto w-full min-h-[calc(100vh-80px)] lg:h-[calc(100vh-80px)] flex flex-col relative">
      <div className="absolute top-20 -left-10 w-96 h-96 bg-primary/20 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-10 -right-10 w-96 h-96 bg-secondary/20 rounded-full blur-[120px] pointer-events-none" />

      <motion.div variants={containerVariants} initial="hidden" animate="visible" className="flex flex-col h-full relative z-10">
        <motion.div variants={itemVariants} className="mb-6 flex-shrink-0">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-secondary/20 text-secondary border border-secondary/30 text-xs font-semibold mb-3">
            <Brain className="w-3.5 h-3.5" />
            <span>Business Q&amp;A Assistant</span>
          </div>
          <h1 className="text-3xl font-bold mb-2">AI Data Assistant</h1>
          <p className="text-gray-400 text-sm">
            Ask plain-English questions about your business data and get verified answers.
          </p>
        </motion.div>

        <motion.div variants={itemVariants} className="flex-1 glass-dark rounded-2xl border border-primary/40 flex flex-col min-h-[500px] overflow-hidden shadow-[0_0_30px_rgb(var(--color-primary)/0.15)] relative">
          <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-secondary/5 pointer-events-none" />

          <div className="p-4 border-b border-white/10 bg-dark-900/50 flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-r from-primary to-secondary flex items-center justify-center">
              <MessageSquare className="w-4 h-4 text-white" />
            </div>
            <div>
              <h2 className="font-bold text-sm">Ask Your Business Data</h2>
              <p className="text-[10px] text-gray-400">Plain-English questions backed by your connected dataset</p>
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
                        </div>
                      )}

                      {msg.role === 'user' ? (
                        <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                      ) : (
                        <div className="markdown-body">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                        </div>
                      )}
                    </div>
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
                    Analyzing your data to answer your question...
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
                placeholder="Ask anything about your business data..."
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
      </motion.div>
    </div>
  )
}
