import React from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import { ArrowRight, BarChart3, ChevronDown, Database } from 'lucide-react'
import { useAppVersion, APP_VERSIONS } from '../../../shared/config/appVersion'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import BusinessDataSources from './BusinessDataSources'

/**
 * DBSense Business Main Page (/):
 * Centered minimal hero aligned with DBSense AI's home page layout,
 * followed by the Unified Upload & Data-Source Management hub below the fold.
 */
export default function BusinessLanding() {
  const { catalogSources } = useBusinessFilters()
  const { isLocked, setVersion } = useAppVersion()

  const connectedCount = catalogSources.filter((s) => s.connection_status === 'connected').length

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: { staggerChildren: 0.12, delayChildren: 0.05 }
    }
  }

  const itemVariants = {
    hidden: { opacity: 0, y: 16 },
    visible: {
      opacity: 1,
      y: 0,
      transition: { duration: 0.45, ease: 'easeOut' }
    }
  }

  const titleVariants = {
    hidden: { opacity: 0, scale: 1.04 },
    visible: {
      opacity: 1,
      scale: 1,
      transition: { duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }
    }
  }

  const scrollToSources = () => {
    const el = document.getElementById('business-data-sources')
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="w-full overflow-x-hidden">
      {/* Minimal Centered Hero — Visually Aligned with DBSense AI Landing */}
      <section className="flex flex-col min-h-[calc(100vh-64px)] justify-center items-center max-w-5xl mx-auto px-5 sm:px-6 pt-20 pb-24 sm:py-24 text-center">
        <motion.div variants={containerVariants} initial="hidden" animate="visible" className="w-full">
          <motion.div variants={itemVariants} className="flex items-center justify-center gap-2.5 sm:gap-3 mb-5 sm:mb-8">
            <BarChart3 className="w-5 h-5 sm:w-6 sm:h-6 md:w-8 md:h-8 text-primary shrink-0" />
            <span className="text-xs sm:text-base md:text-xl font-bold text-primary uppercase tracking-wider">
              Autonomous Business Intelligence &amp; Decision Suite
            </span>
          </motion.div>

          <motion.h1
            variants={titleVariants}
            className="text-4xl sm:text-6xl md:text-8xl lg:text-9xl font-black mb-6 sm:mb-10 text-transparent bg-clip-text bg-gradient-to-b from-red-500 via-red-800 to-black leading-tight tracking-tighter animate-float-slow glow-text"
          >
            DBSense Business
          </motion.h1>

          <motion.p variants={itemVariants} className="text-base sm:text-xl md:text-3xl text-gray-400 mb-8 sm:mb-14 leading-relaxed max-w-4xl mx-auto">
            Autonomous business intelligence, unified multi-source data analysis, market intelligence, and AI-powered executive decision support across every spreadsheet, database, and warehouse.
          </motion.p>

          <motion.div variants={itemVariants} className="flex flex-col sm:flex-row items-center justify-center gap-4 sm:gap-6">
            <Link
              to="/business-intel"
              className="button-primary justify-center w-full sm:w-auto px-8 py-4 sm:px-10 sm:py-5 text-base sm:text-lg md:text-xl font-bold"
            >
              Open Business Intelligence
              <ArrowRight className="w-5 h-5 sm:w-6 sm:h-6 ml-2" />
            </Link>
            <Link
              to="/architecture"
              className="button-secondary justify-center w-full sm:w-auto px-8 py-4 sm:px-10 sm:py-5 text-base sm:text-lg md:text-xl font-bold"
            >
              View Architecture
            </Link>
          </motion.div>

          {!isLocked && (
            <motion.div variants={itemVariants} className="mt-7 sm:mt-10">
              <button
                type="button"
                onClick={() => setVersion(APP_VERSIONS.AI)}
                className="text-xs text-gray-400 hover:text-white underline underline-offset-4 transition-colors"
              >
                Looking for AI &amp; ML Studio? Switch to DBSense AI.
              </button>
            </motion.div>
          )}

          <motion.div variants={itemVariants} className="mt-6 sm:mt-10 flex justify-center">
            <button
              type="button"
              onClick={scrollToSources}
              className="inline-flex items-center gap-2 text-xs font-semibold text-gray-400 hover:text-primary transition-colors px-4 py-2 rounded-full border border-white/10 hover:border-primary/40"
            >
              <Database className="w-3.5 h-3.5 text-primary" />
              <span>
                Upload &amp; Connect Data Sources{connectedCount > 0 ? ` (${connectedCount} connected)` : ''}
              </span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        </motion.div>
      </section>

      {/* Preserved Main Page Unified Upload, Warehouse, Database & Catalog Management */}
      <section
        id="business-data-sources"
        className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-20 scroll-mt-20 border-t border-white/10"
      >
        <BusinessDataSources embedded />
      </section>
    </div>
  )
}
