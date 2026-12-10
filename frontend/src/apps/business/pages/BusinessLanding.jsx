import React from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import { ArrowRight, BarChart3 } from 'lucide-react'
import { loadAnalysis } from '../../../shared/lib/analysisState'
import { useAppVersion, APP_VERSIONS } from '../../../shared/config/appVersion'

export default function BusinessLanding() {
  const analysis = loadAnalysis()
  const hasDb = Boolean(analysis?.hasAnalysis)
  const { isLocked, setVersion } = useAppVersion()

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: { staggerChildren: 0.4, delayChildren: 0.2 }
    }
  }

  const itemVariants = {
    hidden: { opacity: 0, y: 30 },
    visible: {
      opacity: 1,
      y: 0,
      transition: { duration: 1.5, ease: 'easeOut' }
    }
  }

  const titleVariants = {
    hidden: { opacity: 0, scale: 1.1, filter: 'blur(10px)', letterSpacing: '0.1em' },
    visible: {
      opacity: 1,
      scale: 1,
      filter: 'blur(0px)',
      letterSpacing: 'normal',
      transition: { duration: 2, ease: [0.2, 0.8, 0.2, 1] }
    }
  }

  return (
    <div className="flex flex-col min-h-[calc(100vh-64px)] justify-center items-center max-w-5xl mx-auto px-6 py-24 text-center">
      <motion.div variants={containerVariants} initial="hidden" animate="visible" className="w-full">
        <motion.div variants={itemVariants} className="flex items-center justify-center gap-3 mb-8">
          <BarChart3 className="w-6 h-6 md:w-8 md:h-8 text-primary" />
          <span className="text-base md:text-xl font-bold text-primary uppercase tracking-wider">
            Autonomous Business Intelligence
          </span>
        </motion.div>

        <motion.h1
          variants={titleVariants}
          className="text-5xl md:text-7xl lg:text-8xl font-black mb-10 text-transparent bg-clip-text bg-gradient-to-b from-red-500 via-red-800 to-black leading-tight tracking-tighter animate-float-slow glow-text"
        >
          DBSense Business
        </motion.h1>

        <motion.p variants={itemVariants} className="text-xl md:text-3xl text-gray-400 mb-14 leading-relaxed max-w-4xl mx-auto">
          Turn business spreadsheets and operational databases into executive KPIs, revenue charts, and plain-English answers for small and growing teams.
        </motion.p>

        <motion.div variants={itemVariants} className="flex flex-col sm:flex-row items-center justify-center gap-6">
          <Link
            to={hasDb ? '/business-intel' : '/upload'}
            className="button-primary justify-center w-full sm:w-auto px-10 py-5 text-lg md:text-xl font-bold"
          >
            {hasDb ? 'Open Business Dashboard' : 'Connect Business Data'}
            <ArrowRight className="w-6 h-6 ml-2" />
          </Link>
          <Link
            to="/architecture"
            className="button-secondary justify-center w-full sm:w-auto px-10 py-5 text-lg md:text-xl font-bold"
          >
            View Architecture
          </Link>
        </motion.div>

        {!isLocked && (
          <motion.div variants={itemVariants} className="mt-10">
            <button
              onClick={() => setVersion(APP_VERSIONS.AI)}
              className="text-xs text-gray-400 hover:text-white underline underline-offset-4 transition-colors"
            >
              Looking for Data Analysis &amp; ML Studio? Switch to DBSense AI
            </button>
          </motion.div>
        )}
      </motion.div>
    </div>
  )
}
