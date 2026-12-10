import React from 'react'
import { Route, Navigate } from 'react-router-dom'
import BusinessLayout from './components/BusinessLayout'
import BusinessLanding from './pages/BusinessLanding'
import BusinessIntel from './pages/BusinessIntel'
import BusinessInsights from './pages/BusinessInsights'
import BusinessCopilot from './pages/BusinessCopilot'

export { BUSINESS_NAV_LINKS } from './components/BusinessSidebar'
export { BusinessLanding }

export function renderBusinessRoutes() {
  return (
    <>
      <Route path="/" element={<BusinessLanding />} />
      <Route path="/dashboard" element={<Navigate to="/business-intel" replace />} />
      <Route path="/business-intel" element={<BusinessLayout><BusinessIntel /></BusinessLayout>} />
      <Route path="/insights" element={<BusinessLayout><BusinessInsights /></BusinessLayout>} />
      <Route path="/rag-knowledge" element={<BusinessLayout><BusinessCopilot /></BusinessLayout>} />
      <Route path="*" element={<Navigate to="/business-intel" replace />} />
    </>
  )
}
