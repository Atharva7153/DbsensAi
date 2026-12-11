import React from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import AiSidebar from './AiSidebar'
import { loadAnalysis } from '../../../shared/lib/analysisState'
import { motion } from 'framer-motion'

export default function AiLayout({ children }) {
  const analysis = loadAnalysis()
  const location = useLocation()

  if (!analysis || !analysis.hasAnalysis) {
    return <Navigate to="/upload" state={{ from: location }} replace />
  }

  return (
    <div className="flex min-h-screen bg-dark-950">
      <AiSidebar />
      <div className="flex-1 min-w-0 overflow-x-hidden lg:pl-64 flex flex-col pt-16 pb-16">
        <motion.main
          key={location.pathname}
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -15 }}
          transition={{ duration: 0.3 }}
          className="flex-1 w-full relative"
        >
          {children}
        </motion.main>
      </div>
    </div>
  )
}
