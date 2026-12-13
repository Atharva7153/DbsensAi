import express from 'express'
import { getActorScope, getBusinessSource, listBusinessSources } from './businessDb.js'
import { resolveExecutionTarget } from './connectors/connectorRegistry.js'
import {
  computeDeepTableProfile,
  computeUnivariateAndBivariate,
  runCustomerOrSegmentClustering
} from './statisticsEngine.js'
import { computeTimeSeriesForecast } from './forecastEngine.js'
import { getBusinessRagIndexStats } from './businessRagEngine.js'

const router = express.Router()

async function resolveActiveContext(req) {
  const { workspaceId, userId } = getActorScope(req)
  const { sourceId = null, connectionId = null, dbConfig = null, tableName = null } = req.body || {}

  let chosenSourceId = sourceId
  if (!chosenSourceId) {
    const catalog = await listBusinessSources(workspaceId, userId)
    const first = catalog.find((s) => s.connection_status === 'connected') || catalog[0]
    if (first) chosenSourceId = first.sourceId
  }

  const target = await resolveExecutionTarget({ workspaceId, userId, sourceId: chosenSourceId, connectionId, dbConfig })
  if (target.source?.connection_status === 'superseded') {
    throw new Error('This file source was superseded by a newer file upload in the active workspace.')
  }
  const schema = await target.adapter.getSchema(target.config, target.source?.selected_tables || null)
  const tables = schema?.tables || []

  let activeTable = tableName ? tables.find((t) => t.name === tableName) : null
  if (!activeTable && tables.length > 0) {
    activeTable = [...tables].sort((a, b) => (b.records || 0) - (a.records || 0))[0]
  }

  return { workspaceId, userId, chosenSourceId, target, tables, activeTable }
}

router.post('/analytics/eda', async (req, res) => {
  try {
    const { chosenSourceId, target, tables, activeTable } = await resolveActiveContext(req)
    if (!activeTable) {
      return res.json({ success: true, emptyDatabase: true, tables: [] })
    }
    const profile = await computeDeepTableProfile({
      target,
      tableName: activeTable.name,
      sampleLimit: req.body?.sampleLimit || 4000
    })
    return res.json({
      success: true,
      sourceId: chosenSourceId,
      dialect: target.dialect,
      tables: tables.map((t) => ({ name: t.name, records: t.records })),
      activeTable: activeTable.name,
      profile
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to compute statistical profile.' })
  }
})

router.post('/analytics/drivers', async (req, res) => {
  try {
    const { target, tables, activeTable } = await resolveActiveContext(req)
    if (!activeTable) return res.json({ success: true, emptyDatabase: true })

    const analysis = await computeUnivariateAndBivariate({
      target,
      tableName: activeTable.name,
      targetColumn: req.body?.targetColumn,
      featureColumns: req.body?.featureColumns || []
    })
    return res.json({
      success: true,
      activeTable: activeTable.name,
      tables: tables.map((t) => ({ name: t.name, records: t.records })),
      ...analysis
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to compute target driver analysis.' })
  }
})

router.post('/analytics/cluster', async (req, res) => {
  try {
    const { target, activeTable } = await resolveActiveContext(req)
    if (!activeTable) return res.status(400).json({ error: 'No active table available for clustering.' })

    const result = await runCustomerOrSegmentClustering({
      target,
      tableName: activeTable.name,
      features: req.body?.features || [],
      k: req.body?.k || 3,
      maxRows: req.body?.maxRows || 2000
    })
    return res.json({ success: true, ...result })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Clustering failed.' })
  }
})

router.post('/analytics/forecast', async (req, res) => {
  try {
    const { chosenSourceId, target, tables, activeTable } = await resolveActiveContext(req)
    if (!activeTable) {
      return res.json({ success: true, emptyDatabase: true, supported: false })
    }

    const cols = activeTable.columns || []
    const samples = activeTable.sampleRows || []
    const dateCols = cols
      .filter((c) => {
        const tu = String(c.type || '').toUpperCase()
        const nl = String(c.name || '').toLowerCase()
        const dateLike = samples.slice(0, 10).some((r) => /^\d{4}-\d{2}(-\d{2})?/.test(String(r?.[c.name] || '').trim()))
        return tu.includes('DATE') || tu.includes('TIME') || dateLike || /(^date$|_date$|_at$|month|timestamp)/.test(nl)
      })
      .map((c) => c.name)

    const numericCols = cols
      .filter((c) => {
        const tu = String(c.type || '').toUpperCase()
        const nl = String(c.name || '').toLowerCase()
        return (
          (tu.includes('INT') || tu.includes('REAL') || tu.includes('FLOAT') || tu.includes('DOUBLE') || tu.includes('NUM') || tu.includes('DEC')) &&
          !c.pk &&
          !/(^id$|_id$|^year$)/i.test(nl)
        )
      })
      .map((c) => c.name)
      .sort((a, b) => (/revenue|sales|amount/i.test(a) ? -1 : /revenue|sales|amount/i.test(b) ? 1 : 0))

    const dateCol = req.body?.dateColumn && cols.some((c) => c.name === req.body.dateColumn)
      ? req.body.dateColumn
      : dateCols[0]
    const metricCol = req.body?.metricColumn && cols.some((c) => c.name === req.body.metricColumn)
      ? req.body.metricColumn
      : numericCols[0]

    if (!dateCol || !metricCol) {
      return res.json({
        success: true,
        supported: false,
        reason: 'Forecasting requires both a date/time column and a numeric metric column.',
        availableDateColumns: dateCols,
        availableMetricColumns: numericCols,
        tables: tables.map((t) => ({ name: t.name, records: t.records })),
        activeTable: activeTable.name
      })
    }

    const forecast = await computeTimeSeriesForecast({
      target,
      tableName: activeTable.name,
      dateColumn: dateCol,
      metricColumn: metricCol,
      horizon: req.body?.horizon || 6
    })

    return res.json({
      success: true,
      sourceId: chosenSourceId,
      dialect: target.dialect,
      tables: tables.map((t) => ({ name: t.name, records: t.records })),
      activeTable: activeTable.name,
      availableDateColumns: dateCols,
      availableMetricColumns: numericCols,
      ...forecast
    })
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Forecast generation failed.' })
  }
})

router.get('/rag/index', async (req, res) => {
  try {
    const { workspaceId, userId } = getActorScope(req)
    const sourceIdsParam = req.query.sourceIds ? String(req.query.sourceIds).split(',').filter(Boolean) : null
    const stats = await getBusinessRagIndexStats({ workspaceId, sourceIds: sourceIdsParam })

    // Attach catalog names for UI display
    const catalog = await listBusinessSources(workspaceId, userId)
    const nameMap = new Map(catalog.map((c) => [c.sourceId, c.sourceName]))
    return res.json({
      success: true,
      ...stats,
      chunks: stats.chunks.map((c) => ({ ...c, sourceName: nameMap.get(c.sourceId) || c.sourceId }))
    })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

export default router
