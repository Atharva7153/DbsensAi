import express from 'express'
import {
  getActorScope,
  listWorkspaceAnomalies,
  updateAnomalyStatus,
  listBusinessGoals,
  createBusinessGoal,
  updateBusinessGoal,
  deleteBusinessGoal
} from './businessDb.js'
import { resolveBusinessExecutionContext } from './federatedQueryEngine.js'
import { computeFinancialHealth } from './financialHealthEngine.js'
import { computeRootCauseAnalysis } from './rootCauseEngine.js'
import { scanBusinessAnomalies } from './anomalyEngine.js'
import { computeCustomerIntelligence } from './customerIntelEngine.js'
import { computeOperationsEfficiency } from './operationsEngine.js'
import { detectBusinessOpportunities } from './opportunityEngine.js'
import { generatePrescriptivePlan, runWhatIfSimulation } from './prescriptiveEngine.js'

const router = express.Router()

function extractScopeBody(req) {
  const { workspaceId, userId } = getActorScope(req)
  const { sourceId = null, sourceIds = [], connectionId = null, dbConfig = null, tableName = null } = req.body || {}
  return { workspaceId, userId, sourceId, sourceIds, connectionId, dbConfig, tableName }
}

// ─── 1. Financial Health, P&L & Loss Detection ────────────────────────────────

router.post('/financial/health', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext(scope)
    const report = await computeFinancialHealth(ctx, { tableName: scope.tableName })
    return res.json({ success: true, sourceId: ctx.sourceId, isFederated: ctx.isFederated, ...report })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to compute financial health.' })
  } finally {
    await ctx?.close?.()
  }
})

// ─── 2. Root-Cause Attribution & Variance Bridge ──────────────────────────────

router.post('/analytics/root-cause', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext(scope)
    const rca = await computeRootCauseAnalysis(ctx, {
      tableName: scope.tableName,
      metric: req.body?.metric || 'profit',
      baselinePeriod: req.body?.baselinePeriod || null,
      currentPeriod: req.body?.currentPeriod || null
    })
    return res.json({ success: true, sourceId: ctx.sourceId, ...rca })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to run root-cause analysis.' })
  } finally {
    await ctx?.close?.()
  }
})

// ─── 3. Behavioral & Time-Series Anomaly Detection ────────────────────────────

router.post('/anomalies/scan', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext(scope)
    const scan = await scanBusinessAnomalies(ctx, { persist: true })
    return res.json({ success: true, sourceId: ctx.sourceId, ...scan })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Anomaly scan failed.' })
  } finally {
    await ctx?.close?.()
  }
})

router.get('/anomalies', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const includeDismissed = String(req.query.includeDismissed || '') === 'true'
    const alerts = await listWorkspaceAnomalies(workspaceId, { includeDismissed })
    return res.json({ success: true, alerts })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.patch('/anomalies/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const status = ['open', 'dismissed', 'resolved'].includes(req.body?.status) ? req.body.status : 'dismissed'
    const updated = await updateAnomalyStatus(workspaceId, req.params.id, status)
    if (!updated) return res.status(404).json({ error: 'Anomaly alert not found.' })
    return res.json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

// ─── 4. Customer Intelligence (RFM, Cohorts, CLV, Basket) ──────────────────────

router.post('/customers/intelligence', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext(scope)
    const intel = await computeCustomerIntelligence(ctx, { tableName: scope.tableName })
    return res.json({ success: true, sourceId: ctx.sourceId, ...intel })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to compute customer intelligence.' })
  } finally {
    await ctx?.close?.()
  }
})

// ─── 5. Operations & Efficiency (Inventory, Bottlenecks, Waste) ───────────────

router.post('/operations/efficiency', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext(scope)
    const ops = await computeOperationsEfficiency(ctx)
    return res.json({ success: true, sourceId: ctx.sourceId, ...ops })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to compute operations efficiency.' })
  } finally {
    await ctx?.close?.()
  }
})

// ─── 6. Strategy, Opportunities, Prescriptive Plan & What-If Simulator ────────

router.post('/strategy/prescriptive', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    ctx = await resolveBusinessExecutionContext(scope)
    const [financial, rootCause, anomalies, customerIntel, operations, goals] = await Promise.all([
      computeFinancialHealth(ctx, { tableName: scope.tableName }),
      computeRootCauseAnalysis(ctx, { tableName: scope.tableName, metric: 'profit' }),
      scanBusinessAnomalies(ctx, { persist: true }),
      computeCustomerIntelligence(ctx, { tableName: scope.tableName }),
      computeOperationsEfficiency(ctx),
      listBusinessGoals(scope.workspaceId)
    ])

    const opportunities = detectBusinessOpportunities({ financial, customerIntel, operations })
    const prescriptive = await generatePrescriptivePlan({
      req,
      financial,
      rootCause,
      anomalies,
      customerIntel,
      operations,
      opportunities,
      goals
    })

    return res.json({
      success: true,
      sourceId: ctx.sourceId,
      financialSummary: financial.summary || null,
      financialHealthScore: financial.financialHealthScore ?? null,
      opportunities,
      prescriptive
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to generate prescriptive strategy.' })
  } finally {
    await ctx?.close?.()
  }
})

router.post('/strategy/what-if', async (req, res) => {
  const scope = extractScopeBody(req)
  let ctx = null
  try {
    let baseSummary = req.body?.financialSummary || null
    if (!baseSummary) {
      ctx = await resolveBusinessExecutionContext(scope)
      const fin = await computeFinancialHealth(ctx, { tableName: scope.tableName })
      baseSummary = fin.summary || {}
    }
    const simulation = runWhatIfSimulation({
      financialSummary: baseSummary,
      levers: req.body?.levers || {}
    })
    return res.json({ success: true, ...simulation })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'What-If simulation failed.' })
  } finally {
    await ctx?.close?.()
  }
})

// ─── 7. Business Goals / OKR Tracker ──────────────────────────────────────────

router.get('/goals', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const goals = await listBusinessGoals(workspaceId)
    return res.json({ success: true, goals })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

router.post('/goals', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { title, metricRole, targetValue, baselineValue, unit, deadline } = req.body || {}
    if (!title || targetValue === undefined || targetValue === null) {
      return res.status(400).json({ error: 'Goal title and targetValue are required.' })
    }
    const goal = await createBusinessGoal(workspaceId, userId, { title, metricRole, targetValue, baselineValue, unit, deadline })
    return res.status(201).json({ success: true, goal })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.patch('/goals/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const goal = await updateBusinessGoal(workspaceId, req.params.id, req.body || {})
    if (!goal) return res.status(404).json({ error: 'Goal not found.' })
    return res.json({ success: true, goal })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
})

router.delete('/goals/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const ok = await deleteBusinessGoal(workspaceId, req.params.id)
    if (!ok) return res.status(404).json({ error: 'Goal not found.' })
    return res.json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

export default router
