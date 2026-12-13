import axios from 'axios'

/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * Shared helpers for formatting AI Layer results and polling async AI jobs.
 */
export async function pollAiJob(aiLayerUrl, jobId, forwardHeaders = {}, timeoutMs = 300000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { data: job } = await axios.get(`${aiLayerUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      timeout: 15000,
      ...forwardHeaders,
    })
    if (job?.status === 'completed') return job.result || {}
    if (job?.status === 'failed') {
      throw new Error(job.error || `Async AI job '${jobId}' failed`)
    }
    await new Promise((r) => setTimeout(r, 750))
  }
  throw new Error(`Async AI job '${jobId}' timed out after ${Math.round(timeoutMs / 1000)}s`)
}

export function formatAnalysisPayload(pyResponseData = {}, meta = {}) {
  const pyData = pyResponseData?.results || {}
  const pySchema = pyData.schema || {}
  const tablesArray = Array.isArray(pySchema.tables)
    ? pySchema.tables
    : Object.values(pySchema.tables || {})
  const relationships = Array.isArray(pyData.relationships)
    ? pyData.relationships
    : (pyData.relationships?.relationships || [])
  const ragChunks = Array.isArray(pyData.rag?.chunks) ? pyData.rag.chunks : []

  const customDetails = {
    name: meta.name || meta.filename || meta.dbName || 'Uploaded Database',
    ...(meta.connectionId ? { connectionId: meta.connectionId } : {}),
    ...(meta.dbConfig ? { dbConfig: meta.dbConfig } : {}),
    workspaceId: meta.workspaceId || 'default',
    tablesCount: pySchema.table_count || tablesArray.length,
    columnsCount: pySchema.column_count || 0,
    relationshipsCount: relationships.length,
    totalRecords: tablesArray.reduce((acc, t) => acc + (t.row_count || 0), 0),
    qualityScore: pyData.quality?.overall_score ?? 100,
    anomaliesCount: (pyData.quality?.anomalies || []).length,
    tables: tablesArray.map((t) => ({
      ...t,
      records: t.row_count || 0,
      columns: t.columns || [],
      sampleRows: (t.sample_rows || t.sampleRows || []).slice(0, 50),
    })),
    relationships,
    ragChunks,
    ragStats: pyData.rag?.stats || { chunks: ragChunks.length, backend: 'chromadb' },
    insights: pyData.insights || null,
    dynamicCharts: pyData.visualizations?.charts || null,
  }

  return {
    success: true,
    datasetKey: 'Custom Database',
    customDetails,
    agentTimes: pyResponseData?.agent_times || {},
  }
}
