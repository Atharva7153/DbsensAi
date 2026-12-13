import React, { useState, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Wand2, Copy, Check, Loader2, Code2, Sparkles, AlertCircle, ChevronDown, ChevronUp } from 'lucide-react'
import { loadAnalysis, DATASETS, isCustomDatasetKey } from '../../../shared/lib/analysisState'
import { apiPost } from '../../../shared/lib/apiClient'
import UnifiedDataExplorer from '../../../shared/components/UnifiedDataExplorer'

function extractSql(text) {
  const fenced = text.match(/```(?:sql)?\s*([\s\S]*?)```/i)
  if (fenced) return fenced[1].trim()
  const lines = text.split('\n')
  const sqlStart = lines.findIndex((l) => /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(l))
  if (sqlStart !== -1) return lines.slice(sqlStart).join('\n').trim()
  return null
}

function buildSchemaContext(tables) {
  return tables
    .map((t) => {
      const cols = (t.columns || [])
        .map((c) => {
          const obj = typeof c === 'string' ? { name: c } : c
          const flags = [obj.pk && 'PK', obj.fk && 'FK', obj.type].filter(Boolean).join(' ')
          return flags ? `${obj.name} (${flags})` : obj.name
        })
        .join(', ')
      return `Table "${t.name}": ${cols}`
    })
    .join('\n')
}

export default function DataExplorer() {
  const analysis = loadAnalysis()
  const currentDatasetKey = analysis.datasetKey || 'E-Commerce Dataset'
  const isCustom = isCustomDatasetKey(currentDatasetKey)
  const datasetMeta = isCustom ? null : (DATASETS[currentDatasetKey] || DATASETS['E-Commerce Dataset'])
  const allTables = analysis.tables || analysis.customData?.tables || datasetMeta?.tables || []

  const [showSqlBox, setShowSqlBox] = useState(
    currentDatasetKey === 'SQL Dump' || currentDatasetKey === 'Custom Database'
  )
  const [nlQuery, setNlQuery] = useState('')
  const [sqlResult, setSqlResult] = useState(null)
  const [sqlLoading, setSqlLoading] = useState(false)
  const [sqlError, setSqlError] = useState(null)
  const [copied, setCopied] = useState(false)
  const textareaRef = useRef(null)

  const submitTextToSQL = async (promptOverride) => {
    const question = (promptOverride ?? nlQuery).trim()
    if (!question) return
    setSqlLoading(true)
    setSqlResult(null)
    setSqlError(null)
    try {
      const schemaStr = buildSchemaContext(allTables)
      const schemaChunks = allTables.map((t) => ({
        category: 'SCHEMA',
        title: `Table "${t.name}"`,
        content:
          `Table "${t.name}" columns: ` +
          (t.columns || [])
            .map((c) => {
              const o = typeof c === 'string' ? { name: c } : c
              return [o.name, o.type, o.pk && 'PRIMARY KEY', o.fk && 'FOREIGN KEY'].filter(Boolean).join(' ')
            })
            .join(', ')
      }))

      const systemInstruction = `You are an expert SQL query writer. The user will describe what they want in plain English. Respond with ONLY a valid SQL query inside a \`\`\`sql\`\`\` code block. Do NOT include any explanation — only the SQL.\n\nSchema:\n${schemaStr}`

      const response = await apiPost('/api/rag-query', {
        query: systemInstruction + '\n\nUser request: ' + question,
        chatHistory: [],
        dbConfig: analysis.dbConfig || analysis.customData?.dbConfig || undefined,
        schemaContext: { tables: schemaChunks }
      })

      const data = response.data
      if (response.status >= 400 || !data.success) throw new Error(data.error || 'Failed to generate SQL')
      const raw = data.answer || ''
      const sql = extractSql(raw) || raw
      setSqlResult({ sql, raw })
    } catch (err) {
      setSqlError(err.message || 'Something went wrong')
    } finally {
      setSqlLoading(false)
    }
  }

  const handleCopy = () => {
    if (!sqlResult?.sql) return
    navigator.clipboard.writeText(sqlResult.sql).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  const textToSqlHeaderBtn = (
    <button
      type="button"
      onClick={() => setShowSqlBox((v) => !v)}
      className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
    >
      <Wand2 className="w-3.5 h-3.5 text-primary" />
      Text → SQL
      {showSqlBox ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
    </button>
  )

  const textToSqlPanel = showSqlBox ? (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="glass-dark rounded-2xl border border-primary/30 overflow-hidden"
    >
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/10 bg-primary/5">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-primary/20 text-primary">
            <Wand2 className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">Text → SQL Generator</h2>
            <p className="text-[11px] text-gray-400">Describe what you want in plain English. Get a ready-to-paste SQL query.</p>
          </div>
        </div>
        <span className="hidden sm:flex items-center gap-1.5 text-[10px] font-semibold text-primary/70 bg-primary/10 border border-primary/20 px-2.5 py-1 rounded-full">
          <Sparkles className="w-3 h-3" />
          AI Query Writer
        </span>
      </div>

      <div className="p-5">
        <div className="flex flex-wrap gap-2 mb-4">
          {[
            'Show all tables with their row counts',
            'Find top 10 highest-grossing records',
            'List foreign key relationships',
            'Find records with missing or outlier values'
          ].map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => {
                setNlQuery(chip)
                submitTextToSQL(chip)
              }}
              className="text-[11px] px-3 py-1.5 rounded-full border border-white/10 text-gray-400 hover:border-primary/50 hover:text-primary bg-dark-800/60 transition-all font-medium"
            >
              {chip}
            </button>
          ))}
        </div>

        <div className="flex gap-3 items-end">
          <textarea
            ref={textareaRef}
            value={nlQuery}
            onChange={(e) => setNlQuery(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                submitTextToSQL()
              }
            }}
            placeholder="e.g. Show all horror movies with IMDb rating above 7 ordered by revenue…"
            rows={2}
            className="input-dark flex-1 rounded-xl text-sm resize-none py-3 px-4 leading-relaxed placeholder:text-gray-600"
          />
          <button
            type="button"
            onClick={() => submitTextToSQL()}
            disabled={sqlLoading || !nlQuery.trim()}
            className="button-primary py-3 px-5 rounded-xl text-sm font-semibold flex items-center gap-2 disabled:opacity-40 whitespace-nowrap self-stretch"
          >
            {sqlLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" /> Generating…
              </>
            ) : (
              <>
                <Code2 className="w-4 h-4" /> Generate SQL
              </>
            )}
          </button>
        </div>

        <AnimatePresence mode="wait">
          {sqlError && !sqlLoading && (
            <motion.div
              key="error"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mt-4 flex items-start gap-3 p-4 bg-red-500/10 border border-red-500/30 rounded-xl text-red-400 text-sm"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{sqlError}</span>
            </motion.div>
          )}
          {sqlResult && !sqlLoading && (
            <motion.div
              key="result"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mt-4"
            >
              <div className="flex items-center justify-between px-4 py-2 bg-dark-900/80 rounded-t-xl border border-white/10 border-b-0">
                <span className="text-[11px] font-mono text-gray-500 uppercase tracking-wider">SQL</span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className={`flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1 rounded-lg border ${
                    copied
                      ? 'bg-green-500/20 text-green-400 border-green-500/30'
                      : 'bg-white/5 text-gray-400 hover:text-white border-white/10'
                  }`}
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" /> Copied!
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" /> Copy SQL
                    </>
                  )}
                </button>
              </div>
              <pre className="text-sm font-mono bg-dark-950/60 border border-white/10 rounded-b-xl p-4 overflow-x-auto text-emerald-300 whitespace-pre-wrap break-words">
                {sqlResult.sql}
              </pre>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  ) : null

  return (
    <UnifiedDataExplorer
      mode="ai"
      headerSlot={textToSqlHeaderBtn}
      extraPanel={textToSqlPanel}
    />
  )
}
