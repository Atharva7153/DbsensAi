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
import { formatAnalysisPayload, pollAiJob } from '../lib/analysisFormatter.js'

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

    const forwardHeaders = getAiForwardHeaders(req)
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(
      `${aiLayerUrl}/api/analyze`,
      { ...resolvedConfig, workspaceId },
      { ...forwardHeaders, timeout: 20000 }
    )

    const rawResult =
      response.status === 202 || response.data?.async
        ? await pollAiJob(aiLayerUrl, response.data.job_id, forwardHeaders, 300000)
        : response.data

    const formatted = formatAnalysisPayload(rawResult, {
      name: `${resolvedConfig.dbName || resolvedConfig.filename || 'Database'} (${resolvedConfig.dbType || 'Unknown'})`,
      connectionId,
      workspaceId,
      dbConfig: {
        dbType: resolvedConfig.dbType,
        host: resolvedConfig.host,
        dbName: resolvedConfig.dbName,
        username: resolvedConfig.username,
        connectionId
      }
    })

    return res.json({
      success: true,
      datasetKey: 'Custom Database',
      customDetails: formatted.customDetails
    })
  } catch (err) {
    console.error('Database analysis error:', err.message || err)
    return res.status(500).json({ error: err.response?.data?.detail || err.message || 'Failed to extract schema from database via AI Layer' })
  }
})

export default router
