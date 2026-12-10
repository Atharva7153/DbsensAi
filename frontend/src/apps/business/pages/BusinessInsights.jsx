import React, { useState, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Sparkles, AlertTriangle, AlertCircle, Info, CheckCircle2,
  TrendingUp, ArrowRight, ChevronDown, ChevronUp
} from 'lucide-react'
import { loadAnalysis } from '../../../shared/lib/analysisState'

const SEV = {
  high: {
    icon: AlertCircle,
    iconColor: 'text-red-400',
    bg: 'bg-red-500/10',
    border: 'border-red-500/30',
    badgeBg: 'bg-red-500/20 text-red-400 border-red-500/30',
    label: 'Critical',
  },
  warning: {
    icon: AlertTriangle,
    iconColor: 'text-yellow-400',
    bg: 'bg-yellow-500/10',
    border: 'border-yellow-500/30',
    badgeBg: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
    label: 'Warning',
  },
  info: {
    icon: Info,
    iconColor: 'text-primary',
    bg: 'bg-primary/10',
    border: 'border-primary/30',
    badgeBg: 'bg-primary/20 text-primary border-primary/30',
    label: 'Info',
  },
}

function BusinessInsightCard({ insight, idx }) {
  const [expanded, setExpanded] = useState(false)
  const sev = SEV[insight.severity] || SEV.info
  const SevIcon = sev.icon
  const confidence = insight.confidence ?? 90

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, delay: idx * 0.055 }}
      className={`glass-dark rounded-2xl border ${sev.border} overflow-hidden`}
    >
      <div className="p-5">
        <div className="flex items-start gap-4 mb-3">
          <div className={`p-2.5 rounded-xl ${sev.bg} border ${sev.border} flex-shrink-0 mt-0.5`}>
            <SevIcon className={`w-4 h-4 ${sev.iconColor}`} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${sev.badgeBg} uppercase tracking-wide`}>
                {sev.label}
              </span>
              <span className="flex items-center gap-1 text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-white/5 border border-white/10 text-green-400">
                <TrendingUp className="w-2.5 h-2.5" />
                Business
              </span>
              <span className="ml-auto text-[10px] font-mono text-gray-500 bg-dark-800 border border-white/10 px-2 py-0.5 rounded">
                {confidence}% confidence
              </span>
            </div>
            <h3 className="text-sm font-bold text-white leading-snug">{insight.title}</h3>
            {insight.affectedTable && (
              <p className="text-[11px] text-gray-500 mt-0.5 font-mono">
                Source: <span className="text-gray-400">{insight.affectedTable}</span>
              </p>
            )}
          </div>
        </div>

        <div className="mb-3 pl-[52px]">
          <div className="h-1 bg-dark-700 rounded-full overflow-hidden">
            <motion.div
              initial={{ width: 0 }}
              animate={{ width: `${confidence}%` }}
              transition={{ duration: 0.7, delay: idx * 0.055 + 0.25 }}
              className={`h-full rounded-full ${confidence >= 95 ? 'bg-green-500' : confidence >= 85 ? 'bg-primary' : 'bg-yellow-500'}`}
            />
          </div>
        </div>

        <p className="text-xs text-gray-300 leading-relaxed mb-3 pl-[52px]">{insight.description}</p>

        {(insight.impact || insight.recommendation) && (
          <div className="pl-[52px]">
            <button
              onClick={() => setExpanded(v => !v)}
              className="flex items-center gap-1.5 text-[11px] text-gray-400 hover:text-white font-semibold transition-colors"
            >
              {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {expanded ? 'Hide details' : 'View recommendation'}
            </button>

            <AnimatePresence>
              {expanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 space-y-3">
                    {insight.impact && (
                      <div className="flex items-start gap-2.5 bg-white/4 border border-white/8 rounded-xl p-3">
                        <ArrowRight className="w-3.5 h-3.5 text-accent mt-0.5 flex-shrink-0" />
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-accent mb-0.5">Expected Impact</p>
                          <p className="text-xs text-gray-300">{insight.impact}</p>
                        </div>
                      </div>
                    )}
                    {insight.recommendation && (
                      <div className="bg-dark-800/70 border border-white/10 rounded-xl p-3">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-primary mb-1">Recommended Action</p>
                        <p className="text-xs text-gray-300">{insight.recommendation}</p>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </motion.div>
  )
}

export default function BusinessInsights() {
  const [analysis] = useState(() => loadAnalysis())
  const datasetName = analysis.dataset || analysis.customData?.name || 'Your Dataset'

  const rawInsights = analysis.customData?.insights?.length
    ? analysis.customData.insights
    : analysis.insights?.length ? analysis.insights : []

  const businessInsights = useMemo(() => {
    return rawInsights.filter(i => (i.category || i.type?.toLowerCase()) === 'business')
  }, [rawInsights])

  return (
    <div className="p-8 pb-20 max-w-6xl mx-auto w-full">
      <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
        <div className="mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-green-500/20 text-green-400 border border-green-500/30 text-xs font-semibold mb-3">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Business Intelligence · Strategic Trends</span>
          </div>
          <h1 className="text-4xl font-bold text-white mb-2">Business Insights</h1>
          <p className="text-gray-400 text-sm max-w-2xl">
            Data-driven business trends, sales metrics, and strategic implications discovered for <strong className="text-white">{datasetName}</strong>.
          </p>
        </div>

        <div className="space-y-4">
          <AnimatePresence mode="popLayout">
            {businessInsights.length === 0 ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="py-12 text-center glass-dark rounded-2xl border border-white/10"
              >
                <CheckCircle2 className="w-8 h-8 text-green-400 mx-auto mb-2" />
                <p className="text-white font-bold text-sm">No business trends detected</p>
                <p className="text-gray-400 text-xs mt-1">
                  Use Business Intelligence or AI Data Assistant to explore metrics on this dataset.
                </p>
              </motion.div>
            ) : (
              businessInsights.map((insight, i) => (
                <BusinessInsightCard key={insight.id || `biz-${i}`} insight={insight} idx={i} />
              ))
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  )
}
