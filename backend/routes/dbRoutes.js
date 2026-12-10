/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import express from 'express'
import axios from 'axios'
import { testDatabaseConnection } from '../lib/dbConnector.js'
import { getAiForwardHeaders } from '../services/llmService.js'
import { getWorkspaceId, saveWorkspaceConnection, resolveWorkspaceConnection } from '../lib/security.js'

const router = express.Router()

// Test Direct Database Connection Endpoint
router.post('/api/test-db', async (req, res) => {
  try {
    const workspaceId = getWorkspaceId(req)
    const resolvedConfig = resolveWorkspaceConnection(workspaceId, req.body)
    const result = await testDatabaseConnection(resolvedConfig)
    return res.json(result)
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || 'Connection test failed' })
  }
})

// Connect & Analyze Database Schema Endpoint
router.post('/api/connect-db', async (req, res) => {
  try {
    const workspaceId = getWorkspaceId(req)
    const resolvedConfig = resolveWorkspaceConnection(workspaceId, req.body)
    const connectionId = saveWorkspaceConnection(workspaceId, resolvedConfig)

    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(
      `${aiLayerUrl}/api/analyze`,
      { ...resolvedConfig, workspaceId },
      getAiForwardHeaders(req)
    )

    const pyData = response.data?.results || {}
    const pySchema = pyData.schema || {}
    const tablesArray = Array.isArray(pySchema.tables)
      ? pySchema.tables
      : Object.values(pySchema.tables || {})
    const relationships = Array.isArray(pyData.relationships)
      ? pyData.relationships
      : (pyData.relationships?.relationships || [])
    const ragChunks = Array.isArray(pyData.rag?.chunks)
      ? pyData.rag.chunks
      : []

    const customDetails = {
      name: `${resolvedConfig.dbName || resolvedConfig.filename || 'Database'} (${resolvedConfig.dbType || 'Unknown'})`,
      connectionId,
      workspaceId,
      dbConfig: {
        dbType: resolvedConfig.dbType,
        host: resolvedConfig.host,
        dbName: resolvedConfig.dbName,
        username: resolvedConfig.username,
        connectionId
      },
      tablesCount: pySchema.table_count || tablesArray.length,
      columnsCount: pySchema.column_count || 0,
      relationshipsCount: relationships.length,
      totalRecords: tablesArray.reduce((acc, t) => acc + (t.row_count || 0), 0),
      qualityScore: pyData.quality?.overall_score ?? 100,
      anomaliesCount: (pyData.quality?.anomalies || []).length,
      tables: tablesArray.map(t => ({
        ...t,
        records: t.row_count || 0,
        columns: t.columns || [],
        sampleRows: t.sample_rows || t.sampleRows || []
      })),
      relationships,
      ragChunks,
      ragStats: pyData.rag?.stats || { chunks: ragChunks.length, backend: 'chromadb' },
      insights: pyData.insights || null,
      dynamicCharts: pyData.visualizations?.charts || null
    }

    return res.json({
      success: true,
      datasetKey: 'Custom Database',
      customDetails
    })
  } catch (err) {
    console.error('Database analysis error:', err.message || err)
    return res.status(500).json({ error: err.response?.data?.detail || err.message || 'Failed to extract schema from database via AI Layer' })
  }
})

export default router
