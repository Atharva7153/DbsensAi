import React from 'react'
import { Route, Navigate, Outlet } from 'react-router-dom'
import BusinessLayout from './components/BusinessLayout'
import BusinessLanding from './pages/BusinessLanding'
import BusinessIntel from './pages/BusinessIntel'
import BusinessAnalytics from './pages/BusinessAnalytics'
import BusinessSchemaQuality from './pages/BusinessSchemaQuality'
import BusinessInsights from './pages/BusinessInsights'
import BusinessCopilot from './pages/BusinessCopilot'
import MetricGlossary from './pages/MetricGlossary'
import BusinessDataExplorer from './pages/BusinessDataExplorer'
import BusinessFinancialHealth from './pages/BusinessFinancialHealth'
import BusinessCustomerOps from './pages/BusinessCustomerOps'
import BusinessStrategy from './pages/BusinessStrategy'
import { BusinessFilterProvider } from './context/BusinessFilterContext'

function BusinessFilterOutlet() {
  return (
    <BusinessFilterProvider>
      <Outlet />
    </BusinessFilterProvider>
  )
}

export function renderBusinessRoutes() {
  return (
    <>
      <Route element={<BusinessFilterOutlet />}>
        {/* Main Page = Upload & Manage Data Sources (no workspace sidebar) */}
        <Route path="/" element={<BusinessLanding />} />
        <Route path="/upload" element={<Navigate to="/" replace />} />
        <Route path="/data-sources" element={<Navigate to="/" replace />} />
        <Route path="/dashboard" element={<Navigate to="/business-intel" replace />} />

        {/* Business Intelligence Workspace = Analysis & Intelligence Only */}
        <Route
          path="/business-intel"
          element={
            <BusinessLayout>
              <BusinessIntel />
            </BusinessLayout>
          }
        />
        <Route
          path="/financial-health"
          element={
            <BusinessLayout>
              <BusinessFinancialHealth />
            </BusinessLayout>
          }
        />
        <Route
          path="/customers-ops"
          element={
            <BusinessLayout>
              <BusinessCustomerOps />
            </BusinessLayout>
          }
        />
        <Route
          path="/strategy"
          element={
            <BusinessLayout>
              <BusinessStrategy />
            </BusinessLayout>
          }
        />
        <Route
          path="/data-explorer"
          element={
            <BusinessLayout>
              <BusinessDataExplorer />
            </BusinessLayout>
          }
        />
        <Route
          path="/analytics"
          element={
            <BusinessLayout>
              <BusinessAnalytics />
            </BusinessLayout>
          }
        />
        <Route
          path="/schema-quality"
          element={
            <BusinessLayout>
              <BusinessSchemaQuality />
            </BusinessLayout>
          }
        />
        <Route
          path="/metric-glossary"
          element={
            <BusinessLayout>
              <MetricGlossary />
            </BusinessLayout>
          }
        />
        <Route
          path="/insights"
          element={
            <BusinessLayout>
              <BusinessInsights />
            </BusinessLayout>
          }
        />
        <Route
          path="/rag-knowledge"
          element={
            <BusinessLayout>
              <BusinessCopilot />
            </BusinessLayout>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </>
  )
}
