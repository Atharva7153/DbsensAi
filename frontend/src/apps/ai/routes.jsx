import React from 'react'
import { Route, Navigate } from 'react-router-dom'
import AiLayout from './components/AiLayout'
import AiLanding from './pages/AiLanding'
import DatasetInfo from './pages/DatasetInfo'
import ModelLab from './pages/ModelLab'
import TargetAnalysis from './pages/TargetAnalysis'
import SchemaExplorer from './pages/SchemaExplorer'
import QualityMetrics from './pages/QualityMetrics'
import DataExplorer from './pages/DataExplorer'
import Clustering from './pages/Clustering'
import AiInsights from './pages/AiInsights'
import RAGKnowledge from './pages/RAGKnowledge'

export { AI_NAV_LINKS } from './components/AiSidebar'
export { AiLanding }

export function renderAiRoutes() {
  return (
    <>
      <Route path="/" element={<AiLanding />} />
      <Route path="/dashboard" element={<Navigate to="/dataset-info" replace />} />
      <Route path="/dataset-info" element={<AiLayout><DatasetInfo /></AiLayout>} />
      <Route path="/model-lab" element={<AiLayout><ModelLab /></AiLayout>} />
      <Route path="/target-analysis" element={<AiLayout><TargetAnalysis /></AiLayout>} />
      <Route path="/schema-explorer" element={<AiLayout><SchemaExplorer /></AiLayout>} />
      <Route path="/quality-metrics" element={<AiLayout><QualityMetrics /></AiLayout>} />
      <Route path="/data-explorer" element={<AiLayout><DataExplorer /></AiLayout>} />
      <Route path="/clustering" element={<AiLayout><Clustering /></AiLayout>} />
      <Route path="/insights" element={<AiLayout><AiInsights /></AiLayout>} />
      <Route path="/rag-knowledge" element={<AiLayout><RAGKnowledge /></AiLayout>} />
      <Route path="*" element={<Navigate to="/dataset-info" replace />} />
    </>
  )
}
