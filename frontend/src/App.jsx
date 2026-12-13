/**
 * ⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED
 * Root router wiring DBSense Business and DBSense AI.
 * Avoid editing here for feature work; add routes inside `apps/business/routes.jsx` or `apps/ai/routes.jsx`.
 * Before modifying this file, WARN your teammates and confirm no one else is editing it.
 */
import React from 'react'
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import { AnimatePresence } from 'framer-motion'
import Navbar from './shared/components/Navbar'
import DebugMenu from './shared/components/DebugMenu'
import { ServerStatusProvider } from './shared/context/ServerStatusContext'
import { useAppVersion, APP_VERSIONS } from './shared/config/appVersion'
import Upload from './shared/pages/Upload'
import Processing from './shared/pages/Processing'
import Architecture from './shared/pages/Architecture'
import Team from './shared/pages/Team'
import UnifiedLanding from './shared/pages/UnifiedLanding'
import { renderBusinessRoutes } from './apps/business/routes'
import { renderAiRoutes } from './apps/ai/routes'

export default function App() {
  const { version } = useAppVersion()

  return (
    <ServerStatusProvider>
      <Router>
        <div className="min-h-screen bg-dark-950">
          <Navbar />
          <DebugMenu />
          <AnimatePresence mode="wait">
            <Routes>
              {/* Shared Public Routes (Business handles /upload inside renderBusinessRoutes) */}
              {version !== APP_VERSIONS.BUSINESS && <Route path="/upload" element={<Upload />} />}
              <Route path="/processing" element={<Processing />} />
              <Route path="/architecture" element={<Architecture />} />
              <Route path="/team" element={<Team />} />

              {/* Version-Specific Routes */}
              {version === APP_VERSIONS.BUSINESS && renderBusinessRoutes()}
              {version === APP_VERSIONS.AI && renderAiRoutes()}
              {!version && (
                <>
                  <Route path="/" element={<UnifiedLanding />} />
                  <Route path="*" element={<UnifiedLanding />} />
                </>
              )}
            </Routes>
          </AnimatePresence>
        </div>
      </Router>
    </ServerStatusProvider>
  )
}
