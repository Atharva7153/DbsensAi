import express from 'express'
import {
  getActorScope,
  listGlossaryMetrics,
  createGlossaryMetric,
  updateGlossaryMetric,
  deleteGlossaryMetric,
  getBriefingConfig,
  saveBriefingConfig,
  listBusinessSources
} from './businessDb.js'

const router = express.Router()

function validateMetricExpression(expr) {
  const s = String(expr || '').trim()
  if (!s) return 'Metric formula expression is required.'
  if (s.length > 500) return 'Metric formula expression must be under 500 characters.'
  if (/\b(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|TRUNCATE|ATTACH|PRAGMA|EXEC)\b/i.test(s) || /;/.test(s)) {
    return 'Formula expression must be a read-only calculation expression (no write statements or semicolons).'
  }
  return null
}

// ─── Semantic Metric Glossary CRUD ────────────────────────────────────────────

router.get('/glossary', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const verifiedOnly = String(req.query.verified || '').toLowerCase() === 'true'
    const metrics = await listGlossaryMetrics(workspaceId, { verifiedOnly })

    const departments = {}
    let verifiedCount = 0
    for (const m of metrics) {
      if (m.verified_flag) verifiedCount++
      const dept = m.owner_department || 'Executive'
      departments[dept] = (departments[dept] || 0) + 1
    }

    return res.json({
      success: true,
      totalCount: metrics.length,
      verifiedCount,
      departments,
      metrics
    })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to load metric glossary.' })
  }
})

router.post('/glossary', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const {
      metric_name,
      sql_expression,
      owner_department = 'Executive',
      description = '',
      verified_flag = false
    } = req.body || {}

    if (!metric_name || !String(metric_name).trim()) {
      return res.status(400).json({ error: 'Metric name is required.' })
    }
    const exprErr = validateMetricExpression(sql_expression)
    if (exprErr) {
      return res.status(400).json({ error: exprErr })
    }

    const created = await createGlossaryMetric(workspaceId, userId, {
      metric_name,
      sql_expression,
      owner_department,
      description,
      verified_flag: Boolean(verified_flag)
    })

    return res.status(201).json({ success: true, metric: created })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to save metric definition.' })
  }
})

router.patch('/glossary/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const { metric_name, sql_expression, owner_department, description, verified_flag } = req.body || {}

    if (sql_expression !== undefined) {
      const exprErr = validateMetricExpression(sql_expression)
      if (exprErr) return res.status(400).json({ error: exprErr })
    }

    const updated = await updateGlossaryMetric(workspaceId, req.params.id, {
      metric_name,
      sql_expression,
      owner_department,
      description,
      verified_flag
    })
    if (!updated) return res.status(404).json({ error: 'Metric definition not found.' })

    return res.json({ success: true, metric: updated })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to update metric definition.' })
  }
})

router.delete('/glossary/:id', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const removed = await deleteGlossaryMetric(workspaceId, req.params.id)
    if (!removed) return res.status(404).json({ error: 'Metric definition not found.' })
    return res.json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to delete metric definition.' })
  }
})

// ─── Scheduled Executive Briefing Config & Digest Preview ─────────────────────

router.get('/briefings/config', async (req, res) => {
  try {
    const { workspaceId } = getActorScope(req)
    const config = await getBriefingConfig(workspaceId)
    return res.json({ success: true, config })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to load briefing schedule.' })
  }
})

router.post('/briefings/config', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const { enabled, frequency, channel, destination, sendTime, includeKpis, includeTrends } = req.body || {}

    if (enabled && (!destination || !String(destination).trim())) {
      return res.status(400).json({
        error: `Please provide a ${channel === 'slack' ? 'Slack channel or webhook' : 'recipient email'} before enabling scheduled briefings.`
      })
    }

    const saved = await saveBriefingConfig(workspaceId, userId, {
      enabled,
      frequency,
      channel,
      destination,
      sendTime,
      includeKpis,
      includeTrends
    })
    return res.json({ success: true, config: saved })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to save briefing schedule.' })
  }
})

router.post('/briefings/preview', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const config = await getBriefingConfig(workspaceId)
    const metrics = await listGlossaryMetrics(workspaceId, { verifiedOnly: true })
    const sources = await listBusinessSources(workspaceId, userId)
    const connected = sources.filter((s) => s.connection_status === 'connected')

    const digestLines = [
      `DBSense Business ${config.frequency === 'daily' ? 'Daily' : 'Weekly'} Executive Digest`,
      `Channel: ${config.channel === 'slack' ? 'Slack' : 'Email'} -> ${config.destination || 'Not configured'} (at ${config.sendTime})`,
      `Connected Data Sources: ${connected.map((s) => s.sourceName).join(', ') || 'None connected yet'}`,
      config.includeKpis ? `Verified KPI Formulas Included: ${metrics.length} metric(s)` : 'KPI Formulas: Excluded',
      config.includeTrends ? 'Market & Performance Trends: Included' : 'Market & Performance Trends: Excluded'
    ]

    const now = new Date().toISOString()
    const updated = await saveBriefingConfig(workspaceId, userId, { lastSentAt: now })

    return res.json({
      success: true,
      deliveryMode: 'preview',
      notice: 'Schedule saved and digest preview generated locally. Configure an SMTP/Slack webhook relay in environment settings for automated external delivery.',
      digestText: digestLines.join('\n'),
      config: updated
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to build briefing preview.' })
  }
})

export default router
