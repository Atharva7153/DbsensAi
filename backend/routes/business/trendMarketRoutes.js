import express from 'express'
import axios from 'axios'

import { getLLMClient } from '../../services/llmService.js'
import { getActorScope, getBusinessSource, listBusinessSources } from './businessDb.js'
import { resolveExecutionTarget, executeReadOnlyForTarget } from './connectors/connectorRegistry.js'

const router = express.Router()

function quoteIdent(name, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `\`${String(name || '').replace(/`/g, '``')}\``
  if (String(dialect).includes('BigQuery')) {
    return String(name || '').split('.').map((p) => `\`${p.replace(/`/g, '')}\``).join('.')
  }
  return `"${String(name || '').replace(/"/g, '""')}"`
}

function sqlCastText(expr, dialect = 'SQLite') {
  if (dialect === 'MySQL') return `CAST(${expr} AS CHAR)`
  if (String(dialect).includes('BigQuery')) return `CAST(${expr} AS STRING)`
  if (dialect === 'DuckDB SQL' || dialect === 'Snowflake SQL') return `CAST(${expr} AS VARCHAR)`
  return `CAST(${expr} AS TEXT)`
}

function classifyColsFromSchema(table) {
  const cols = table?.columns || []
  const samples = table?.sampleRows || []
  const dateCols = []
  const numericCols = []
  const textCols = []

  for (const c of cols) {
    const tu = String(c.type || '').toUpperCase()
    const nl = String(c.name || '').toLowerCase()
    const vals = samples.map((r) => r?.[c.name]).filter((v) => v !== null && v !== undefined && v !== '')
    const dateLike =
      vals.length > 0 &&
      vals.slice(0, 10).filter((v) => /^\d{4}-\d{2}(-\d{2})?/.test(String(v).trim())).length >=
        Math.ceil(Math.min(vals.length, 10) * 0.6)

    if (tu.includes('DATE') || tu.includes('TIME') || dateLike || /(^date$|_date$|_at$|month|timestamp)/.test(nl)) {
      dateCols.push(c.name)
    } else if (
      (tu.includes('INT') || tu.includes('REAL') || tu.includes('FLOAT') || tu.includes('DOUBLE') || tu.includes('NUM') || tu.includes('DEC')) &&
      !c.pk &&
      !/(^id$|_id$|^year$)/.test(nl)
    ) {
      numericCols.push(c.name)
    } else if (!c.pk && !/(^id$|_id$)/.test(nl)) {
      textCols.push(c.name)
    }
  }

  numericCols.sort((a, b) => {
    const score = (n) => (/revenue|sales|amount/i.test(n) ? 0 : /profit|margin/i.test(n) ? 1 : /qty|units|score|index/i.test(n) ? 2 : 3)
    return score(a) - score(b)
  })

  return { dateCols, numericCols, textCols }
}

function isPublicHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = (parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^::1$|^fc|^fd/i.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

function buildDomainMarketQuery({ sourceName = '', tableName = '', topicWords = [] }) {
  const cleanSource = String(sourceName || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
  const cleanTable = String(tableName || '').replace(/[_-]+/g, ' ').trim()
  const segmentSample = topicWords
    .map((w) => String(w || '').trim())
    .filter((w) => w && w.length >= 2 && w.length <= 40)
    .slice(0, 2)
    .join(' ')
  const subject = [cleanSource || cleanTable, segmentSample].filter(Boolean).join(' ')
  return `${subject || 'business sales'} industry market trends benchmark 2025 2026`.slice(0, 320)
}

/**
 * Execute live external market search ONLY when a real search provider is configured.
 * Never returns invented or synthetic external citations.
 */
export async function fetchExternalMarketResearch({
  query,
  overrideKey = null,
  overrideProvider = null,
  searchDepth = 'basic',
  topic = 'news',
  timeRange = ''
}) {
  const tavilyKey = overrideProvider === 'tavily' && overrideKey ? overrideKey : process.env.TAVILY_API_KEY
  const serperKey = overrideProvider === 'serper' && overrideKey ? overrideKey : process.env.SERPER_API_KEY
  const braveKey = overrideProvider === 'brave' && overrideKey ? overrideKey : process.env.BRAVE_API_KEY
  const customSearchUrl = process.env.MARKET_SEARCH_URL || null

  const cleanQuery = String(query || '').trim().slice(0, 380)
  if (!cleanQuery) {
    return { status: 'not_configured', message: 'External research not fetched — no market topic generated.', findings: [] }
  }

  const validDepth = ['basic', 'advanced', 'fast'].includes(searchDepth) ? searchDepth : 'basic'
  const validTopic = ['news', 'general', 'finance'].includes(topic) ? topic : 'news'
  const validRange = ['day', 'week', 'month', 'year'].includes(timeRange) ? timeRange : null

  try {
    if (customSearchUrl) {
      const res = await axios.get(customSearchUrl, {
        params: { q: cleanQuery },
        timeout: 10000
      })
      const items = Array.isArray(res.data?.results) ? res.data.results : []
      return {
        status: items.length > 0 ? 'verified' : 'empty',
        provider: res.data?.provider || 'configured_gateway',
        queryUsed: cleanQuery,
        findings: items.slice(0, 6).map((item) => ({
          title: String(item.title || 'External Source'),
          url: String(item.url || ''),
          source: String(item.source || (item.url ? new URL(item.url).hostname : 'External Web')),
          publishedDate: item.publishedDate || item.published_date || item.date || 'Date not specified by source',
          summary: String(item.snippet || item.content || '').slice(0, 320),
          origin: 'verified_external_research'
        }))
      }
    }

    if (tavilyKey) {
      const tavilyBody = {
        query: cleanQuery,
        search_depth: validDepth,
        topic: validTopic,
        max_results: 6,
        include_answer: true
      }
      if (validRange) tavilyBody.time_range = validRange

      const res = await axios.post(
        'https://api.tavily.com/search',
        tavilyBody,
        {
          headers: {
            Authorization: `Bearer ${tavilyKey}`,
            'Content-Type': 'application/json'
          },
          timeout: 18000
        }
      )
      const items = Array.isArray(res.data?.results) ? res.data.results : []
      return {
        status: items.length > 0 ? 'verified' : 'empty',
        provider: `Tavily Search API (${validDepth} / ${validTopic})`,
        queryUsed: cleanQuery,
        answer: res.data?.answer ? String(res.data.answer).trim() : null,
        searchDepth: validDepth,
        topic: validTopic,
        timeRange: validRange,
        findings: items.map((r) => ({
          title: r.title,
          url: r.url,
          source: r.url ? new URL(r.url).hostname : 'Tavily',
          publishedDate: r.published_date || 'Date not provided by source',
          relevanceScore: typeof r.score === 'number' ? Number(r.score.toFixed(2)) : null,
          summary: String(r.content || '').slice(0, 360),
          origin: 'verified_external_research'
        }))
      }
    }

    if (serperKey) {
      const res = await axios.post(
        'https://google.serper.dev/news',
        { q: cleanQuery, num: 5 },
        { headers: { 'X-API-KEY': serperKey, 'Content-Type': 'application/json' }, timeout: 12000 }
      )
      const items = Array.isArray(res.data?.news) ? res.data.news : (res.data?.organic || [])
      return {
        status: items.length > 0 ? 'verified' : 'empty',
        provider: 'Serper Search API',
        queryUsed: cleanQuery,
        findings: items.slice(0, 5).map((r) => ({
          title: r.title,
          url: r.link,
          source: r.source || (r.link ? new URL(r.link).hostname : 'Web'),
          publishedDate: r.date || 'Date not provided by source',
          summary: String(r.snippet || '').slice(0, 320),
          origin: 'verified_external_research'
        }))
      }
    }

    if (braveKey) {
      const res = await axios.get('https://api.search.brave.com/res/v1/web/search', {
        params: { q: cleanQuery, count: 5 },
        headers: { 'X-Subscription-Token': braveKey, Accept: 'application/json' },
        timeout: 12000
      })
      const items = res.data?.web?.results || []
      return {
        status: items.length > 0 ? 'verified' : 'empty',
        provider: 'Brave Search API',
        queryUsed: cleanQuery,
        findings: items.map((r) => ({
          title: r.title,
          url: r.url,
          source: r.meta_url?.hostname || (r.url ? new URL(r.url).hostname : 'Web'),
          publishedDate: r.page_age || r.age || 'Date not provided by source',
          summary: String(r.description || '').slice(0, 320),
          origin: 'verified_external_research'
        }))
      }
    }
  } catch (err) {
    return {
      status: 'unavailable',
      message: `External research unavailable (${err.message}). Showing internal dataset findings only.`,
      queryUsed: cleanQuery,
      findings: []
    }
  }

  return {
    status: 'not_configured',
    message: 'External research not fetched — Connect search (configure TAVILY_API_KEY, SERPER_API_KEY, or BRAVE_API_KEY, or enter a session key).',
    queryUsed: cleanQuery,
    findings: []
  }
}

router.post('/trends/analyze', async (req, res) => {
  const { workspaceId, userId } = getActorScope(req)
  const {
    sourceId = null,
    sourceIds = [],
    connectionId = null,
    tableName = null,
    marketQuery = null,
    industryContext = null,
    searchDepth = 'basic',
    topic = 'news',
    timeRange = ''
  } = req.body || {}

  try {
    const resolvedSourceId = sourceId || (Array.isArray(sourceIds) && sourceIds[0]) || null
    let sourceMeta = null
    if (resolvedSourceId) {
      sourceMeta = await getBusinessSource(workspaceId, resolvedSourceId, userId, false)
    } else {
      const catalog = await listBusinessSources(workspaceId, userId)
      if (catalog.length > 0) sourceMeta = catalog[0]
    }

    const target = await resolveExecutionTarget({
      workspaceId,
      userId,
      sourceId: sourceMeta?.sourceId || resolvedSourceId,
      connectionId
    })

    const schemaResult = await target.adapter.getSchema(target.config, null)
    const tables = schemaResult?.tables || []

    if (tables.length === 0) {
      return res.json({
        success: true,
        emptyDatabase: true,
        internalFindings: [],
        externalResearch: {
          status: 'not_configured',
          message: 'External research not fetched — no active dataset tables loaded yet.',
          findings: []
        },
        hypotheses: [],
        recommendations: []
      })
    }

    // Pick primary analytical table (prefer Orders/Sales over Trend_Signals unless requested)
    let primaryTable = tableName ? tables.find((t) => t.name === tableName) : null
    if (!primaryTable) {
      primaryTable = [...tables]
        .filter((t) => !/trend_signals/i.test(t.name))
        .concat(tables.filter((t) => /trend_signals/i.test(t.name)))
        .sort((a, b) => {
          const sa = classifyColsFromSchema(a)
          const sb = classifyColsFromSchema(b)
          return sb.numericCols.length * 4 + sb.dateCols.length * 3 - (sa.numericCols.length * 4 + sa.dateCols.length * 3)
        })[0]
    }

    const { dateCols, numericCols, textCols } = classifyColsFromSchema(primaryTable)
    const internalFindings = []
    let derivedTopicWords = []

    const qTbl = quoteIdent(primaryTable.name, target.dialect)
    const primaryNum = numericCols[0]
    const primaryDate = dateCols[0]

    // 1. Time-Series Trend & MoM Growth Analysis from real DB
    if (primaryDate && primaryNum) {
      const qDate = quoteIdent(primaryDate, target.dialect)
      const qNum = quoteIdent(primaryNum, target.dialect)
      const monthExpr =
        target.dialect === 'MySQL'
          ? `SUBSTRING(CAST(${qDate} AS CHAR), 1, 7)`
          : target.dialect === 'SQLite'
          ? `substr(CAST(${qDate} AS TEXT), 1, 7)`
          : `SUBSTR(CAST(${qDate} AS VARCHAR), 1, 7)`

      const tsRows = await executeReadOnlyForTarget(
        target,
        `SELECT ${monthExpr} AS period, ROUND(SUM(${qNum}), 2) AS total_val, COUNT(*) AS cnt FROM ${qTbl} WHERE ${qDate} IS NOT NULL GROUP BY period ORDER BY period ASC LIMIT 36`,
        [],
        36
      )

      if (tsRows.length >= 2) {
        const first = tsRows[0]
        const prev = tsRows[tsRows.length - 2]
        const latest = tsRows[tsRows.length - 1]
        const prevVal = Number(prev.total_val || 0)
        const latestVal = Number(latest.total_val || 0)
        const momPct = prevVal !== 0 ? Number((((latestVal - prevVal) / Math.abs(prevVal)) * 100).toFixed(1)) : null
        const overallPct = Number(first.total_val || 0) !== 0
          ? Number((((latestVal - Number(first.total_val)) / Math.abs(Number(first.total_val))) * 100).toFixed(1))
          : null

        internalFindings.push({
          id: 'internal_timeseries_trajectory',
          origin: 'internal_dataset',
          verifiedExternal: false,
          table: primaryTable.name,
          severity: momPct !== null && momPct < -10 ? 'warning' : 'info',
          title: `${primaryNum} ${momPct !== null && momPct >= 0 ? 'Upward' : 'Downward'} Period Movement in ${primaryTable.name}`,
          description: `Across ${tsRows.length} observed months (${first.period} → ${latest.period}), ${primaryNum} moved from ${Number(first.total_val).toLocaleString()} to ${latestVal.toLocaleString()}${overallPct !== null ? ` (${overallPct >= 0 ? '+' : ''}${overallPct}% span change)` : ''}. Latest month (${latest.period}) vs prior (${prev.period}): ${momPct !== null ? `${momPct >= 0 ? '+' : ''}${momPct}%` : 'N/A'}.`,
          series: tsRows
        })

        // Detect outlier spike/drop months using mean & std dev
        const vals = tsRows.map((r) => Number(r.total_val || 0))
        const mean = vals.reduce((a, b) => a + b, 0) / vals.length
        const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length)
        if (std > 0) {
          for (const r of tsRows) {
            const z = (Number(r.total_val || 0) - mean) / std
            if (Math.abs(z) >= 1.5) {
              internalFindings.push({
                id: `internal_anomaly_${r.period}`,
                origin: 'internal_dataset',
                verifiedExternal: false,
                table: primaryTable.name,
                severity: z < 0 ? 'warning' : 'info',
                title: `${z > 0 ? 'Peak Spike' : 'Notable Dip'} Detected in ${r.period}`,
                description: `${primaryTable.name}.${primaryNum} hit ${Number(r.total_val).toLocaleString()} in ${r.period} (${Math.abs(z).toFixed(1)}σ ${z > 0 ? 'above' : 'below'} the monthly mean of ${mean.toLocaleString('en-US', { maximumFractionDigits: 1 })}).`
              })
            }
          }
        }
      }
    }

    // 2. Categorical Leadership Analysis from real DB
    if (textCols.length > 0 && primaryNum) {
      const catCol = textCols.find((c) => /category|region|segment|product|channel/i.test(c)) || textCols[0]
      const qCat = quoteIdent(catCol, target.dialect)
      const qNum = quoteIdent(primaryNum, target.dialect)
      const catRows = await executeReadOnlyForTarget(
        target,
        `SELECT ${sqlCastText(qCat, target.dialect)} AS segment, ROUND(SUM(${qNum}), 2) AS total_val, COUNT(*) AS cnt FROM ${qTbl} WHERE ${qCat} IS NOT NULL GROUP BY ${qCat} ORDER BY total_val DESC LIMIT 10`,
        [],
        10
      )
      if (catRows.length > 0) {
        const leader = catRows[0]
        const trailer = catRows[catRows.length - 1]
        derivedTopicWords = catRows.slice(0, 3).map((r) => r.segment).filter(Boolean)
        internalFindings.push({
          id: `internal_category_${catCol}`,
          origin: 'internal_dataset',
          verifiedExternal: false,
          table: primaryTable.name,
          severity: 'info',
          title: `Top & Bottom ${catCol} Segments by ${primaryNum}`,
          description: `'${leader.segment}' leads '${primaryTable.name}' with ${Number(leader.total_val).toLocaleString()} across ${leader.cnt} records, while '${trailer.segment}' trails at ${Number(trailer.total_val).toLocaleString()}.`,
          series: catRows
        })
      }
    }

    // 3. Flag internal/synthetic trend_signals table transparently if present
    const signalTable = tables.find((t) => /trend_signals/i.test(t.name))
    if (signalTable) {
      const sRows = await executeReadOnlyForTarget(
        target,
        `SELECT * FROM ${quoteIdent(signalTable.name, target.dialect)} LIMIT 15`,
        [],
        15
      )
      internalFindings.push({
        id: 'internal_trend_signals_table',
        origin: 'internal_dataset_signal',
        verifiedExternal: false,
        table: signalTable.name,
        severity: 'info',
        title: `Internal Trend Signals Table (${signalTable.records || sRows.length} internal records)`,
        description: `Found table '${signalTable.name}' in your internal dataset. Marked strictly as internal/synthetic dataset signals — NOT verified external market research.`,
        series: sRows.slice(0, 10)
      })
    }

    // 4. Verified External Market Research (only if provider is configured)
    const topicHint =
      marketQuery ||
      industryContext ||
      buildDomainMarketQuery({
        sourceName: sourceMeta?.sourceName || '',
        tableName: primaryTable.name,
        topicWords: derivedTopicWords
      })

    const externalResearch = await fetchExternalMarketResearch({
      query: topicHint,
      overrideKey: req.headers['x-market-search-key'] || null,
      overrideProvider: req.headers['x-market-search-provider'] || null,
      searchDepth,
      topic,
      timeRange
    })

    // 5. Generate clearly labeled Hypotheses & Recommendations
    let hypotheses = []
    let recommendations = []
    let llm = null
    try {
      llm = getLLMClient(req)
    } catch {
      llm = null
    }

    if (llm && internalFindings.length > 0) {
      try {
        const synthPrompt = `You are a Business Strategy Analyst.
Review the INTERNAL DATASET FINDINGS and VERIFIED EXTERNAL FINDINGS below.
Return ONLY valid JSON:
{
  "hypotheses": [
    { "title": "Short title", "statement": "Hypothesis linking observed internal metric with possible driver (state clearly it is a hypothesis to test)", "confidence": "Medium" }
  ],
  "recommendations": [
    { "title": "Action title", "action": "Concrete operational step tied to specific table/segment/KPI", "priority": "High" }
  ]
}
Strictly NEVER invent external statistics, publication dates, or URLs.`
        const resp = await llm.chat.completions.create({
          model: llm.modelName,
          temperature: 0.2,
          max_tokens: 550,
          messages: [
            { role: 'system', content: synthPrompt },
            {
              role: 'user',
              content: `INTERNAL FINDINGS:\n${JSON.stringify(internalFindings.map((f) => ({ title: f.title, description: f.description })))}\n\nEXTERNAL VERIFIED FINDINGS:\n${JSON.stringify(externalResearch.findings)}`
            }
          ]
        })
        const raw = String(resp.choices?.[0]?.message?.content || '').trim()
        const jsonMatch = raw.match(/\{[\s\S]*\}/)
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0])
          if (Array.isArray(parsed.hypotheses)) hypotheses = parsed.hypotheses.slice(0, 5)
          if (Array.isArray(parsed.recommendations)) recommendations = parsed.recommendations.slice(0, 5)
        }
      } catch {}
    }

    if (hypotheses.length === 0 && internalFindings.length > 0) {
      hypotheses.push({
        title: 'Hypothesis: Segment Concentration & Seasonal Demand Shifts',
        statement: `Observed concentration across top categories/periods in '${primaryTable.name}' suggests either seasonal promotions, stock-out constraints in trailing segments, or channel shift — validate via campaign/inventory logs before extrapolating externally.`,
        confidence: externalResearch.findings?.length > 0 ? 'Medium-High' : 'Medium (Internal Only)'
      })
    }
    if (recommendations.length === 0 && internalFindings.length > 0) {
      recommendations.push({
        title: `Audit Top & Trailing Segments in '${primaryTable.name}'`,
        action: `Filter Business Intelligence Dashboard by top/bottom categories and run MoM comparisons to quantify margin vs volume tradeoffs before adjusting pricing or inventory.`,
        priority: 'High'
      })
      if (externalResearch.status !== 'verified') {
        recommendations.push({
          title: 'Connect External Market Search for Macro Context',
          action: 'Configure Tavily, Serper, or Brave search API credentials to benchmark internal category movements against dated industry news.',
          priority: 'Medium'
        })
      }
    }

    return res.json({
      success: true,
      emptyDatabase: false,
      source: sourceMeta || { sourceName: primaryTable.name, sourceType: target.sourceType || target.kind },
      activeTable: primaryTable.name,
      internalFindings,
      externalResearch,
      hypotheses: hypotheses.map((h) => ({ ...h, label: 'Hypothesis (Unverified Analytical Explanation)' })),
      recommendations: recommendations.map((r) => ({ ...r, label: 'Recommended Business Action' }))
    })
  } catch (err) {
    console.error('Trend & Market Intelligence error:', err)
    return res.status(500).json({ error: err.message || 'Failed to compute trend and market intelligence.' })
  }
})

/**
 * Extract full cleaned evidence from verified external market URLs using Tavily Extract API.
 */
router.post('/trends/extract', async (req, res) => {
  try {
    const tavilyKey =
      req.headers['x-market-search-provider'] === 'tavily' && req.headers['x-market-search-key']
        ? String(req.headers['x-market-search-key']).trim()
        : process.env.TAVILY_API_KEY

    if (!tavilyKey) {
      return res.status(400).json({
        success: false,
        error: 'Tavily API key required for article extraction (configure TAVILY_API_KEY or pass a session Tavily key).'
      })
    }

    const rawUrls = Array.isArray(req.body?.urls)
      ? req.body.urls
      : req.body?.url
      ? [req.body.url]
      : []

    const safeUrls = rawUrls.filter(isPublicHttpUrl).slice(0, 5)
    if (safeUrls.length === 0) {
      return res.status(400).json({ success: false, error: 'At least one valid public http/https URL is required.' })
    }

    const extractDepth = req.body?.extractDepth === 'advanced' ? 'advanced' : 'basic'
    const focusQuery = String(req.body?.query || '').trim().slice(0, 240)

    const body = {
      urls: safeUrls,
      extract_depth: extractDepth,
      format: 'markdown'
    }
    if (focusQuery) {
      body.query = focusQuery
      body.chunks_per_source = 3
    }

    const response = await axios.post('https://api.tavily.com/extract', body, {
      headers: {
        Authorization: `Bearer ${tavilyKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 20000
    })

    const results = (response.data?.results || []).map((item) => ({
      url: item.url,
      rawContent: String(item.raw_content || '').slice(0, 6000)
    }))

    return res.json({
      success: true,
      provider: 'Tavily Extract API',
      extractDepth,
      results,
      failedResults: response.data?.failed_results || []
    })
  } catch (err) {
    console.error('Tavily Extract error:', err.response?.data || err.message)
    return res.status(err.response?.status || 500).json({
      success: false,
      error: err.response?.data?.detail?.error || err.message || 'Failed to extract article content.'
    })
  }
})

export default router
