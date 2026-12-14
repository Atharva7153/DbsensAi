import React from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Database, LogOut, BarChart3, Sparkles, Brain, ShieldCheck, ArrowLeftRight, TrendingUp, BookOpen, Table2, DollarSign, Users, Rocket } from 'lucide-react'
import { clearAnalysis, loadAnalysis } from '../../../shared/lib/analysisState'
import { motion } from 'framer-motion'

/**
 * Business Intelligence Workspace Navigation (Analysis-only — NO Upload or Data Sources items inside workspace).
 */
export const BUSINESS_NAV_LINKS = [
  { name: 'Business Intelligence', path: '/business-intel', icon: BarChart3 },
  { name: 'Financial Health & P&L', path: '/financial-health', icon: DollarSign },
  { name: 'Customers & Operations', path: '/customers-ops', icon: Users },
  { name: 'Growth & Action Plan', path: '/strategy', icon: Rocket },
  { name: 'Data Explorer', path: '/data-explorer', icon: Table2 },
  { name: 'Data Analytics & Forecast', path: '/analytics', icon: TrendingUp },
  { name: 'Schema & Data Quality', path: '/schema-quality', icon: ShieldCheck },
  { name: 'Metric Glossary', path: '/metric-glossary', icon: BookOpen },
  { name: 'Trend & Market Insights', path: '/insights', icon: Sparkles },
  { name: 'AI Data Assistant', path: '/rag-knowledge', icon: Brain }
]

export default function BusinessSidebar() {
  const location = useLocation()
  const navigate = useNavigate()
  const analysis = loadAnalysis()

  const isActive = (path) => location.pathname === path

  const handleDisconnect = () => {
    clearAnalysis()
    navigate('/')
  }

  const badgeText =
    analysis.dbConfig?.sourceType ||
    (analysis.datasetKey === 'Custom CSV'
      ? 'CSV'
      : analysis.datasetKey === 'SQL Dump'
      ? 'SQL'
      : analysis.datasetKey === 'Custom Upload'
      ? 'DATA'
      : 'DATA')

  return (
    <div className="w-64 h-screen fixed left-0 top-0 pt-16 bg-dark-950 border-r border-white/10 hidden lg:flex flex-col z-40">
      {/* Active Database Badge */}
      <div className="p-6 border-b border-white/10">
        <p className="text-xs uppercase tracking-wider text-gray-500 font-semibold mb-2">Business Workspace</p>
        <div className="flex items-center gap-3 bg-dark-900 p-3 rounded-xl border border-white/5">
          <div className="w-8 h-8 rounded-lg bg-green-500/20 border border-green-500/30 flex items-center justify-center shrink-0">
            <Database className="w-4 h-4 text-green-400" />
          </div>
          <div className="overflow-hidden min-w-0 flex-1">
            <p className="font-semibold text-sm text-white truncate" title={analysis.dataset}>
              {analysis.dataset || 'Active Dataset'}
            </p>
            <div className="flex items-center justify-between mt-0.5">
              <p className="text-xs text-green-400 flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse"></span> Connected
              </p>
              <span className="text-[10px] uppercase font-bold text-gray-500 bg-white/5 px-1.5 py-0.5 rounded">
                {String(badgeText).toUpperCase()}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Analysis Navigation Links */}
      <div className="flex-1 py-6 px-4 space-y-2 overflow-y-auto">
        {BUSINESS_NAV_LINKS.map((link) => {
          const Icon = link.icon
          const active = isActive(link.path)
          return (
            <Link
              key={link.path}
              to={link.path}
              className={`relative flex items-center gap-3 px-4 py-3 rounded-xl font-medium transition-all ${
                active
                  ? 'bg-primary/20 text-primary shadow-glow border border-primary/30'
                  : 'text-gray-400 hover:text-white hover:bg-white/5 border border-transparent'
              }`}
            >
              <Icon className="w-5 h-5" />
              {link.name}
              {active && (
                <motion.div
                  layoutId="business-sidebar-indicator"
                  className="absolute left-0 w-1 h-8 bg-primary rounded-r-full"
                />
              )}
            </Link>
          )
        })}
      </div>

      {/* Return to Main Page (Data Hub) + Disconnect */}
      <div className="p-4 border-t border-white/10 space-y-2">
        <Link
          to="/"
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-dark-900 hover:bg-dark-800 text-gray-200 rounded-xl text-xs font-semibold transition-all border border-white/10"
        >
          <ArrowLeftRight className="w-3.5 h-3.5 text-primary" />
          Manage Data Sources (Main)
        </Link>
        <button
          onClick={handleDisconnect}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-xl text-xs font-semibold transition-all border border-red-500/30"
        >
          <LogOut className="w-4 h-4" />
          Disconnect Workspace
        </button>
      </div>
    </div>
  )
}
