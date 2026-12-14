import express from 'express'
import { getActorScope } from './businessDb.js'
import { resolveBusinessExecutionContext } from './federatedQueryEngine.js'
import { getSemanticRoleDefinitions, updateWorkspaceSemanticOverrides } from './semanticModelEngine.js'

const router = express.Router()

router.get('/semantic-model/roles', (_req, res) => {
  res.json({ success: true, roles: getSemanticRoleDefinitions() })
})

router.post('/semantic-model', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const { sourceId = null, sourceIds = [], connectionId = null, dbConfig = null } = req.body || {}
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext({ workspaceId, userId, sourceId, sourceIds, connectionId, dbConfig })
    return res.json({
      success: true,
      sourceId: ctx.sourceId,
      isFederated: ctx.isFederated,
      rolesCatalog: getSemanticRoleDefinitions(),
      semanticModel: ctx.semanticModel
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to inspect semantic model.' })
  } finally {
    await ctx?.close?.()
  }
})

router.patch('/semantic-model', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const { sourceId = 'workspace_default', tableOverrides = {}, sourceIds = [], connectionId = null, dbConfig = null } = req.body || {}
  let ctx = null
  try {
    await updateWorkspaceSemanticOverrides({ workspaceId, sourceId, tableOverrides })
    ctx = await resolveBusinessExecutionContext({ workspaceId, userId, sourceId, sourceIds, connectionId, dbConfig })
    return res.json({
      success: true,
      semanticModel: ctx.semanticModel
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to save semantic model overrides.' })
  } finally {
    await ctx?.close?.()
  }
})

export default router
