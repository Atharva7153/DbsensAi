/**
 * ⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED
 * Used by BOTH DBSense Business and DBSense AI.
 * Before modifying this file, WARN your teammates and confirm no one else is editing it.
 */
import React, { useState, useEffect } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Menu, X, GitBranch, Upload as UploadIcon, LogOut, Database, Sun, Moon, Settings, Users } from 'lucide-react'
import { loadAnalysis, clearAnalysis } from '../lib/analysisState'
import AiSettingsModal from './AiSettingsModal'
import { useAppVersion, APP_VERSIONS } from '../config/appVersion'
import { BUSINESS_NAV_LINKS } from '../../apps/business/components/BusinessSidebar'
import { AI_NAV_LINKS } from '../../apps/ai/components/AiSidebar'

export default function Navbar() {
  const [isOpen, setIsOpen] = useState(false)
  const [hasDb, setHasDb] = useState(false)
  const [theme, setTheme] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('theme') === 'dark' ? 'dark' : 'cream'
    }
    return 'cream'
  })
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const { version, isLocked, setVersion } = useAppVersion()

  const isBusiness = version === APP_VERSIONS.BUSINESS
  const isAi = version === APP_VERSIONS.AI
  const brandTitle = isBusiness ? 'DBSense Business' : isAi ? 'DBSense AI' : 'DBSense'
  const versionBadge = isBusiness ? 'Business Edition' : isAi ? 'AI & ML Edition' : 'Dual Edition'
  const dashboardPath = isBusiness ? '/business-intel' : '/dataset-info'
  const mobileWorkspaceLinks = isBusiness ? BUSINESS_NAV_LINKS : isAi ? AI_NAV_LINKS : []

  useEffect(() => {
    const savedTheme = localStorage.getItem('theme')
    if (savedTheme === 'dark') {
      document.documentElement.classList.remove('theme-cream')
      setTheme('dark')
    } else {
      document.documentElement.classList.add('theme-cream')
      setTheme('cream')
    }
  }, [])

  const toggleTheme = () => {
    const x = Math.random() * window.innerWidth
    const y = Math.random() * window.innerHeight
    document.documentElement.style.setProperty('--click-x', `${x}px`)
    document.documentElement.style.setProperty('--click-y', `${y}px`)

    const isCurrentlyDark = theme === 'dark'

    const updateDOM = () => {
      if (isCurrentlyDark) {
        document.documentElement.classList.add('theme-cream')
        localStorage.setItem('theme', 'cream')
        setTheme('cream')
      } else {
        document.documentElement.classList.remove('theme-cream')
        localStorage.setItem('theme', 'dark')
        setTheme('dark')
      }
    }

    if (!document.startViewTransition) {
      updateDOM()
      return
    }

    document.startViewTransition(() => updateDOM())
  }

  useEffect(() => {
    const analysis = loadAnalysis()
    setHasDb(Boolean(analysis?.hasAnalysis))
  }, [location.pathname])

  const isActive = (path) => location.pathname === path

  const handleDisconnect = () => {
    clearAnalysis()
    setHasDb(false)
    navigate('/upload')
    setIsOpen(false)
  }

  const handleSwitchVersion = (nextVersion) => {
    setVersion(nextVersion)
    setIsOpen(false)
    if (location.pathname !== '/' && location.pathname !== '/upload' && location.pathname !== '/processing' && location.pathname !== '/architecture' && location.pathname !== '/team') {
      navigate(nextVersion === APP_VERSIONS.BUSINESS ? '/business-intel' : '/dataset-info')
    }
  }

  const links = [
    { name: 'Architecture', path: '/architecture', icon: GitBranch },
    { name: 'Team', path: '/team', icon: Users }
  ]

  return (
    <div className="absolute top-0 w-full z-50 px-4 pt-4 pb-2 animate-float-slow">
      <nav className="max-w-6xl mx-auto glass-dark border border-white/10 rounded-full px-4 sm:px-6 h-14 flex items-center justify-between backdrop-blur-xl bg-dark-950/80 animate-glow-continuous">
        {/* Logo and Version */}
        <div className="flex items-center gap-3">
          <Link to="/" className="flex items-center gap-2 group">
            <Database className="w-5 h-5 text-red-500 group-hover:text-red-400 transition-colors" />
            <span className="text-lg font-bold tracking-tight bg-gradient-to-r from-primary via-secondary to-accent text-transparent bg-clip-text animate-text-gradient transition-opacity hover:opacity-80">
              {brandTitle}
            </span>
          </Link>
          <div className="hidden sm:flex items-center">
            <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-[10px] font-semibold text-gray-400 tracking-wide uppercase">
              {versionBadge}
            </span>
          </div>
        </div>

        {/* Desktop Navigation (Center) */}
        <div className="hidden lg:flex items-center gap-6">
          {links.map((link) => {
            const Icon = link.icon
            return (
              <Link
                key={link.path}
                to={link.path}
                className={`text-sm font-medium flex items-center gap-1.5 transition-colors ${
                  isActive(link.path) ? 'text-white' : 'text-gray-400 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                {link.name}
              </Link>
            )
          })}

          {!isLocked && (
            <div className="flex items-center bg-white/5 border border-white/10 rounded-full p-0.5 text-[11px] font-semibold">
              <button
                onClick={() => handleSwitchVersion(APP_VERSIONS.BUSINESS)}
                className={`px-3 py-1 rounded-full transition-all ${
                  isBusiness ? 'bg-primary text-white shadow-sm' : 'text-gray-400 hover:text-white'
                }`}
              >
                Business
              </button>
              <button
                onClick={() => handleSwitchVersion(APP_VERSIONS.AI)}
                className={`px-3 py-1 rounded-full transition-all ${
                  isAi ? 'bg-secondary text-white shadow-sm' : 'text-gray-400 hover:text-white'
                }`}
              >
                AI Studio
              </button>
            </div>
          )}
        </div>

        {/* Desktop Actions (Right) */}
        <div className="hidden lg:flex items-center gap-3">
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="text-gray-400 hover:text-white p-2 rounded-full hover:bg-white/5 transition-colors"
            title="AI Gateway Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            onClick={toggleTheme}
            className="text-gray-400 hover:text-white p-2 rounded-full hover:bg-white/5 transition-colors"
            title="Toggle Theme"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {hasDb && (isBusiness || isAi) ? (
            <>
              <button
                onClick={handleDisconnect}
                className="text-gray-400 hover:text-red-400 text-sm font-medium transition-colors flex items-center gap-1.5 px-2"
                title="Disconnect Database"
              >
                <LogOut className="w-4 h-4" />
              </button>
              <Link to={dashboardPath} className="bg-white text-black hover:bg-gray-200 px-5 py-1.5 rounded-full text-sm font-bold transition-colors">
                Dashboard
              </Link>
            </>
          ) : (
            <Link to="/upload" className="bg-white text-black hover:bg-gray-200 px-5 py-1.5 rounded-full text-sm font-bold transition-colors flex items-center gap-1.5">
              <UploadIcon className="w-4 h-4" />
              Upload
            </Link>
          )}
        </div>

        {/* Mobile Menu Toggle */}
        <div className="flex items-center gap-2 lg:hidden">
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="text-gray-400 hover:text-white p-2 rounded-full hover:bg-white/5 transition-colors"
          >
            <Settings className="w-5 h-5" />
          </button>
          <button
            onClick={toggleTheme}
            className="text-gray-400 hover:text-white p-2 rounded-full hover:bg-white/5 transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
          <button
            onClick={() => setIsOpen(!isOpen)}
            className="text-gray-400 hover:text-white transition-colors p-1"
          >
            {isOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </nav>

      {/* Mobile Dropdown */}
      {isOpen && (
        <div className="lg:hidden absolute top-[72px] left-4 right-4 glass-dark border border-white/10 rounded-2xl p-4 shadow-card flex flex-col gap-2 backdrop-blur-2xl bg-dark-950/95">
          {!isLocked && (
            <div className="flex items-center gap-2 pb-3 mb-1 border-b border-white/10">
              <button
                onClick={() => handleSwitchVersion(APP_VERSIONS.BUSINESS)}
                className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all ${
                  isBusiness ? 'bg-primary text-white' : 'bg-white/5 text-gray-400'
                }`}
              >
                DBSense Business
              </button>
              <button
                onClick={() => handleSwitchVersion(APP_VERSIONS.AI)}
                className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all ${
                  isAi ? 'bg-secondary text-white' : 'bg-white/5 text-gray-400'
                }`}
              >
                DBSense AI
              </button>
            </div>
          )}

          {hasDb && mobileWorkspaceLinks.length > 0 && (
            <div className="pb-3 mb-2 border-b border-white/10 flex flex-col gap-1">
              <p className="text-[10px] uppercase font-bold text-gray-500 tracking-wider mb-1">
                {isBusiness ? 'Business Workspace' : 'AI & ML Studio'}
              </p>
              {mobileWorkspaceLinks.map((item) => (
                <Link
                  key={item.path}
                  to={item.path}
                  onClick={() => setIsOpen(false)}
                  className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive(item.path)
                      ? 'bg-white/10 text-white'
                      : 'text-gray-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {item.name}
                </Link>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-1">
            {links.map((link) => {
              const Icon = link.icon
              return (
                <Link
                  key={link.path}
                  to={link.path}
                  className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive(link.path)
                      ? 'bg-white/10 text-white'
                      : 'text-gray-400 hover:text-white hover:bg-white/5'
                  }`}
                  onClick={() => setIsOpen(false)}
                >
                  <Icon className="w-4 h-4" />
                  {link.name}
                </Link>
              )
            })}
          </div>

          <div className="pt-3 mt-2 border-t border-white/10 flex flex-col gap-2">
            {hasDb && (isBusiness || isAi) ? (
              <>
                <Link
                  to={dashboardPath}
                  onClick={() => setIsOpen(false)}
                  className="bg-white text-black text-center font-bold text-sm py-2.5 rounded-xl transition-colors hover:bg-gray-200"
                >
                  Go to Dashboard
                </Link>
                <button
                  onClick={handleDisconnect}
                  className="text-red-400 text-center text-sm font-medium py-2.5 rounded-xl hover:bg-red-500/10 transition-colors flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  Disconnect Database
                </button>
              </>
            ) : (
              <Link
                to="/upload"
                onClick={() => setIsOpen(false)}
                className="bg-white text-black text-center font-bold text-sm py-2.5 rounded-xl transition-colors hover:bg-gray-200 flex items-center justify-center gap-2"
              >
                <UploadIcon className="w-4 h-4" />
                Upload Database
              </Link>
            )}
          </div>
        </div>
      )}

      <AiSettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  )
}
