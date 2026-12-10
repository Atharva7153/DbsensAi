/**
 * ⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED
 * Used in unified dev mode when no version (Business vs AI) is locked.
 * Before modifying this file, WARN your teammates and confirm no one else is editing it.
 */
import React from 'react'
import { motion } from 'framer-motion'
import { BarChart3, Cpu, ArrowRight, Sparkles } from 'lucide-react'
import { useAppVersion, APP_VERSIONS } from '../config/appVersion'

export default function UnifiedLanding() {
  const { setVersion } = useAppVersion()

  return (
    <div className="flex flex-col min-h-[calc(100vh-64px)] justify-center items-center max-w-6xl mx-auto px-6 py-24 text-center">
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }} className="w-full">
        <div className="flex items-center justify-center gap-3 mb-6">
          <Sparkles className="w-6 h-6 text-primary" />
          <span className="text-sm md:text-base font-bold text-primary uppercase tracking-wider">
            Select Workspace Edition
          </span>
        </div>

        <h1 className="text-5xl md:text-7xl font-black mb-6 text-transparent bg-clip-text bg-gradient-to-b from-red-500 via-red-800 to-black leading-tight tracking-tighter">
          DBSense Platform
        </h1>
        <p className="text-lg md:text-xl text-gray-400 mb-12 max-w-3xl mx-auto">
          Choose the edition you are working on. You can switch versions anytime from the navigation bar, or launch a dedicated edition with <code className="text-xs px-2 py-0.5 rounded bg-white/10 text-gray-200">npm run dev:business</code> or <code className="text-xs px-2 py-0.5 rounded bg-white/10 text-gray-200">npm run dev:ai</code>.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto text-left">
          <button
            onClick={() => setVersion(APP_VERSIONS.BUSINESS)}
            className="glass-dark p-8 rounded-2xl border border-white/10 hover:border-primary/60 transition-all group text-left flex flex-col justify-between"
          >
            <div>
              <div className="w-12 h-12 rounded-xl bg-primary/20 border border-primary/30 flex items-center justify-center mb-5">
                <BarChart3 className="w-6 h-6 text-primary" />
              </div>
              <h2 className="text-2xl font-bold text-white mb-2">DBSense Business</h2>
              <p className="text-sm text-gray-400 leading-relaxed mb-6">
                Executive KPIs, dynamic charts, business trend insights, and plain-English AI assistant for small and enterprise businesses.
              </p>
            </div>
            <span className="inline-flex items-center gap-2 text-sm font-bold text-primary group-hover:translate-x-1 transition-transform">
              Open DBSense Business <ArrowRight className="w-4 h-4" />
            </span>
          </button>

          <button
            onClick={() => setVersion(APP_VERSIONS.AI)}
            className="glass-dark p-8 rounded-2xl border border-white/10 hover:border-secondary/60 transition-all group text-left flex flex-col justify-between"
          >
            <div>
              <div className="w-12 h-12 rounded-xl bg-secondary/20 border border-secondary/30 flex items-center justify-center mb-5">
                <Cpu className="w-6 h-6 text-secondary" />
              </div>
              <h2 className="text-2xl font-bold text-white mb-2">DBSense AI</h2>
              <p className="text-sm text-gray-400 leading-relaxed mb-6">
                7-point EDA, ML Benchmark Lab, PCA clustering, target analysis, ER schema explorer, data quality diagnostics, and RAG vector inspector.
              </p>
            </div>
            <span className="inline-flex items-center gap-2 text-sm font-bold text-secondary group-hover:translate-x-1 transition-transform">
              Open DBSense AI <ArrowRight className="w-4 h-4" />
            </span>
          </button>
        </div>
      </motion.div>
    </div>
  )
}
