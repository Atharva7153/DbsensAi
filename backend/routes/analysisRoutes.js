/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import express from 'express'
import axios from 'axios'
import { dbAll, getWorkspaceDbPath } from '../config/database.js'
import { getAiForwardHeaders, getLLMClient } from '../services/llmService.js'
import { executeDynamicQuery } from '../lib/dbConnector.js'
import { getWorkspaceId, resolveWorkspaceConnection } from '../lib/security.js'
import { sanitizeAndValidateSelectSql } from '../lib/sqlSafety.js'
import { formatAnalysisPayload } from '../lib/analysisFormatter.js'
import { recordJobAudit } from '../config/postgres.js'

const router = express.Router()

const jobMetaCache = new Map()
function rememberJobMeta(jobId, meta) {
  if (!jobId) return
  if (jobMetaCache.size >= 500) {
    const oldestKey = jobMetaCache.keys().next().value
    if (oldestKey) jobMetaCache.delete(oldestKey)
  }
  jobMetaCache.set(jobId, meta)
}

// Helper to safely parse formatted currency or comma-separated numbers (e.g. "$52,400.00" -> 52400)
function parseCleanNumber(val) {
  if (val === null || val === undefined) return NaN
  if (typeof val === 'number') return val
  const str = String(val).replace(/[^0-9.-]/g, '')
  const num = parseFloat(str)
  return isNaN(num) ? NaN : num
}



// Analyze existing workspace DB Endpoint (enqueues async Celery/worker job by default)
router.post('/api/analyze', async (req, res) => {
  try {
    const workspaceId = getWorkspaceId(req)
    const resolvedConfig = resolveWorkspaceConnection(workspaceId, req.body || {})
    const dbType = resolvedConfig.dbType || 'sqlite'
    const payload = {
      ...resolvedConfig,
      dbType,
      filename: dbType.toLowerCase().includes('sqlite')
        ? (resolvedConfig.filename && resolvedConfig.filename !== '../backend/dbsense.db'
            ? resolvedConfig.filename
            : getWorkspaceDbPath(workspaceId))
        : (resolvedConfig.filename || ''),
      workspaceId
    }

    const syncFlag = req.query?.sync === 'true' || req.body?.sync === true
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(`${aiLayerUrl}/api/analyze`, payload, {
      ...(syncFlag ? { params: { sync: 'true' } } : {}),
      ...getAiForwardHeaders(req),
      timeout: syncFlag ? 300000 : 20000
    })

    const meta = {
      name: `${req.body?.filename || req.body?.dbName || 'Uploaded Database'}`,
      filename: req.body?.filename,
      dbName: req.body?.dbName,
      workspaceId
    }

    if (response.status === 202 || response.data?.async) {
      const jobId = response.data.job_id
      rememberJobMeta(jobId, meta)
      recordJobAudit({
        jobId,
        jobType: 'analyze',
        workspaceId,
        status: response.data.status || 'queued',
        backend: response.data.backend || '',
        meta
      })
      return res.status(202).json({
        ...response.data,
        status_url: `/api/jobs/${jobId}`,
        stream_url: `/api/jobs/${jobId}/stream`
      })
    }

    return res.json(formatAnalysisPayload(response.data, meta))
  } catch (err) {
    console.error('AI Analysis error:', err.message || err)
    return res.status(500).json({ error: err.response?.data?.detail || err.message || 'Failed to run AI analysis' })
  }
})


// Async Job Status Polling Endpoint (used by /api/analyze & /api/ml/compare-algorithms)
router.get('/api/jobs/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.get(`${aiLayerUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      timeout: 15000,
      ...getAiForwardHeaders(req)
    })
    const job = response.data || {}
    if (job.status === 'completed' && job.job_type === 'analyze' && job.result) {
      const cachedMeta = jobMetaCache.get(jobId) || { workspaceId: job.workspace_id || getWorkspaceId(req) }
      job.formatted = formatAnalysisPayload(job.result, cachedMeta)
    }
    if (job.status === 'completed' || job.status === 'failed') {
      recordJobAudit({
        jobId,
        jobType: job.job_type || 'unknown',
        workspaceId: job.workspace_id || getWorkspaceId(req),
        status: job.status,
        error: job.error || null
      })
    }
    return res.json(job)
  } catch (err) {
    const statusCode = err.response?.status || 500
    return res.status(statusCode).json({ error: err.response?.data?.detail || err.message || 'Failed to fetch job status' })
  }
})


// Async Job SSE Streaming Proxy Endpoint
router.get('/api/jobs/:jobId/stream', async (req, res) => {
  const { jobId } = req.params
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  try {
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.get(`${aiLayerUrl}/api/jobs/${encodeURIComponent(jobId)}/stream`, {
      responseType: 'stream',
      timeout: 0,
      ...getAiForwardHeaders(req)
    })

    let sseBuffer = ''
    response.data.on('data', (chunk) => {
      sseBuffer += chunk.toString('utf8')
      const blocks = sseBuffer.split('\n\n')
      sseBuffer = blocks.pop() || ''

      for (const block of blocks) {
        const trimmed = block.trim()
        if (!trimmed.startsWith('data:')) {
          res.write(`${block}\n\n`)
          continue
        }
        const rawJson = trimmed.replace(/^data:\s*/, '')
        try {
          const evt = JSON.parse(rawJson)
          if (evt.status === 'completed' && evt.job_type === 'analyze' && evt.result) {
            const cachedMeta = jobMetaCache.get(jobId) || { workspaceId: evt.workspace_id || getWorkspaceId(req) }
            evt.formatted = formatAnalysisPayload(evt.result, cachedMeta)
          }
          if (evt.status === 'completed' || evt.status === 'failed') {
            recordJobAudit({
              jobId,
              jobType: evt.job_type || 'unknown',
              workspaceId: evt.workspace_id || getWorkspaceId(req),
              status: evt.status,
              error: evt.error || null
            })
          }
          res.write(`data: ${JSON.stringify(evt)}\n\n`)
        } catch {
          res.write(`${block}\n\n`)
        }
        if (res.flush) res.flush()
      }
    })

    response.data.on('end', () => {
      if (sseBuffer.trim()) {
        res.write(`${sseBuffer}\n\n`)
      }
      res.end()
    })

    response.data.on('error', (err) => {
      console.error('Job stream proxy error:', err.message)
      res.write(`data: ${JSON.stringify({ job_id: jobId, status: 'failed', error: err.message })}\n\n`)
      res.end()
    })

    req.on('close', () => {
      response.data.destroy?.()
    })
  } catch (err) {
    res.write(`data: ${JSON.stringify({ job_id: jobId, status: 'failed', error: err.response?.data?.detail || err.message || 'Job stream failed' })}\n\n`)
    res.end()
  }
})


// SSE Streaming endpoint for dynamic real-time progress
router.post('/api/analyze-stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders();

  try {
    const workspaceId = getWorkspaceId(req)
    const resolvedConfig = resolveWorkspaceConnection(workspaceId, req.body || {})
    const dbType = resolvedConfig.dbType || 'sqlite'
    const payload = {
      ...resolvedConfig,
      dbType,
      filename: dbType.toLowerCase().includes('sqlite')
        ? (resolvedConfig.filename && resolvedConfig.filename !== '../backend/dbsense.db'
            ? resolvedConfig.filename
            : getWorkspaceDbPath(workspaceId))
        : (resolvedConfig.filename || ''),
      workspaceId
    }

    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(`${aiLayerUrl}/api/analyze-stream`, payload, {
      responseType: 'stream',
      timeout: 300000,
      ...getAiForwardHeaders(req)
    })

    response.data.on('data', chunk => {
      res.write(chunk);
      if (res.flush) res.flush();
    });

    response.data.on('end', () => res.end());
    
    response.data.on('error', err => {
      console.error("AI layer stream transmission error:", err.message);
      res.end();
    });
  } catch (err) {
    console.error("AI layer stream error:", err.message)
    res.write(`data: ${JSON.stringify({ type: 'error', error: err.response?.data?.detail || err.message || "Failed to run AI streaming analysis" })}\n\n`)
    res.end()
  }
})


// Hybrid Schema-RAG + Text-to-SQL Query Endpoint
router.post('/api/rag-query', async (req, res) => {
  try {
    const useLocal = process.env.USE_LOCAL_LLM === 'true'
    if (!useLocal && !process.env.GROQ_API_KEY && !req.headers?.['x-groq-api-key']) {
      throw new Error("GROQ_API_KEY is missing")
    }
    
    const workspaceId = getWorkspaceId(req)
    const { query, chatHistory, schemaContext, dbConfig } = req.body
    const resolvedDbConfig = dbConfig ? resolveWorkspaceConnection(workspaceId, dbConfig) : null
    
    let dialect = 'SQLite'
    if (resolvedDbConfig && resolvedDbConfig.dbType) {
      if (resolvedDbConfig.dbType.toLowerCase().includes('postgres') || resolvedDbConfig.dbType.toLowerCase().includes('pg')) dialect = 'PostgreSQL'
      else if (resolvedDbConfig.dbType.toLowerCase().includes('mysql') || resolvedDbConfig.dbType.toLowerCase().includes('mariadb')) dialect = 'MySQL'
      else if (resolvedDbConfig.dbType.toLowerCase().includes('mongo')) dialect = 'MongoDB'
    }

    // Step 0: Retrieve relevant schema/quality chunks from ChromaDB (AI Layer)
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    let retrievedChunks = []
    let retrievalLatencyMs = null
    let totalIndexedChunks = null
    let retrievalSource = 'request-context'

    try {
      const ragRes = await axios.post(
        `${aiLayerUrl}/api/rag-retrieve`,
        { query: query || 'database schema', workspaceId, top_k: 6 },
        { timeout: 8000, ...getAiForwardHeaders(req) }
      )
      if (Array.isArray(ragRes.data?.chunks) && ragRes.data.chunks.length > 0) {
        retrievedChunks = ragRes.data.chunks
        retrievalLatencyMs = ragRes.data.latency_ms ?? null
        totalIndexedChunks = ragRes.data.total_chunks ?? retrievedChunks.length
        retrievalSource = 'chromadb'
      }
    } catch (ragErr) {
      console.warn('ChromaDB retrieval unavailable, falling back to request schemaContext:', ragErr.message)
    }

    if (retrievedChunks.length === 0 && schemaContext?.tables?.length > 0) {
      retrievedChunks = schemaContext.tables.slice(0, 8)
    }

    let schemaStr = "No schema provided."
    if (retrievedChunks.length > 0) {
      schemaStr = retrievedChunks
        .map(t => `${t.title || 'Chunk'}: ${t.content || ''}`)
        .join('\n\n')
    }

    // Step 1: SQL Generation Agent (with Self-Correction Loop)
    let sqlQuery = "";
    let dbResult = null;
    let executionError = null;
    let retries = 0;
    const maxRetries = 2;

    let chatContextStr = "No previous chat history.";
    if (Array.isArray(chatHistory) && chatHistory.length > 0) {
      chatContextStr = chatHistory.slice(-3).map(msg => `${msg.role === 'user' ? 'User' : 'Assistant'}: ${typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)}`).join('\n');
    }

    let currentSqlPrompt = `You are a ${dialect} database expert. Given the following database schema:
${schemaStr}

Write a valid read-only ${dialect === 'MongoDB' ? 'SQL SELECT (which will be translated to MongoDB)' : dialect} query to answer the user's question. 
Rules:
- Return ONLY the raw SQL query string (SELECT or WITH ... SELECT).
- If the user's input is a general greeting (like "hi", "hello") or a question that does NOT require querying the database, return EXACTLY the string "NO_SQL".
- Do NOT wrap it in markdown code blocks.
- Do NOT provide any explanations.
- Ensure the table and column names exactly match the schema.
- Always use LIKE '%keyword%' (or ILIKE if PostgreSQL) instead of strict equality for text comparisons.

Recent Chat History for Context:
${chatContextStr}

User Question: ${query}`;

    const llmClient = getLLMClient(req)

    while (retries <= maxRetries) {
      try {
        const sqlCompletion = await llmClient.chat.completions.create({
          messages: [{ role: 'user', content: currentSqlPrompt }],
          model: "llama-3.3-70b-versatile",
          temperature: 0.1,
          max_tokens: 500
        });
        const rawSql = sqlCompletion.choices[0]?.message?.content?.trim() || "";
        const check = sanitizeAndValidateSelectSql(rawSql, 200)

        if (check.noSql) {
          executionError = "No database query required.";
          sqlQuery = "";
          break;
        }

        if (!check.valid) {
          sqlQuery = rawSql;
          executionError = check.error;
        } else {
          sqlQuery = check.sql;
          executionError = null;
          try {
            if (resolvedDbConfig && resolvedDbConfig.dbType) {
              dbResult = await executeDynamicQuery(resolvedDbConfig, sqlQuery);
            } else {
              dbResult = await dbAll(sqlQuery, [], workspaceId);
            }
            break;
          } catch (e) {
            executionError = e.message;
          }
        }

        retries++;
        if (retries <= maxRetries) {
          currentSqlPrompt = `You are a ${dialect} database expert. Given the following database schema:
${schemaStr}

You previously generated this query:
${sqlQuery}

However, it resulted in this error:
${executionError}

Fix the SQL query and return ONLY a valid read-only SELECT (or WITH ... SELECT) query, or NO_SQL if no query is needed.

Recent Chat History:
${chatContextStr}

User Question: ${query}`;
        }
      } catch (e) {
        console.warn(`SQL Generation failed on attempt ${retries + 1}:`, e.message || e);
        if (e.status === 429 || (e.message && e.message.includes('429'))) {
          executionError = "Groq API Rate Limit Exceeded (429) during SQL generation.";
          break;
        }
        retries++;
      }
    }

    // Step 3: Synthesis Agent
    const sysPrompt = `You are an expert Data Analyst assistant.
Use the provided Context to accurately answer the user's questions about their data.
Be concise, professional, and do not hallucinate.

Context (${retrievalSource}):
${schemaStr}

${sqlQuery ? `Executed SQL Query: ${sqlQuery}` : ''}
${dbResult ? `Query Execution Results (JSON): ${JSON.stringify(dbResult).slice(0, 2500)}` : ''}
${executionError ? `Query Note: ${executionError}` : ''}

If query results are provided, formulate an accurate natural language answer based strictly on them.`

    const messages = [{ role: 'system', content: sysPrompt }]
    if (Array.isArray(chatHistory)) {
      chatHistory.forEach(msg => {
        if (msg.role === 'user' || msg.role === 'assistant') {
          messages.push({ role: msg.role, content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content) })
        }
      })
    }
    messages.push({ role: 'user', content: query || "Hello" })

    let answer = "No response generated.";
    try {
      const chatCompletion = await llmClient.chat.completions.create({
        messages,
        model: "llama-3.3-70b-versatile",
        temperature: 0.2,
        max_tokens: 1200
      });
      answer = chatCompletion.choices[0]?.message?.content || answer;
    } catch (e) {
      console.error("Synthesis Agent Error:", e.message || e);
      if (e.status === 429 || (e.message && e.message.includes('429'))) {
        answer = "API rate limit reached (429). Please wait a moment and try again.";
      } else {
        answer = "Encountered an error while synthesizing the response.";
      }
    }

    return res.json({
      success: true,
      answer,
      sqlQuery: sqlQuery || null,
      confidence: dbResult ? 98 : 88,
      provider: `${llmClient.provider} (${llmClient.modelName})`,
      model: llmClient.modelName,
      contextSource: retrievalSource,
      retrievalLatencyMs,
      totalChunks: totalIndexedChunks,
      retrievedChunks: retrievedChunks.slice(0, 5)
    })

  } catch (err) {
    console.error('RAG query error:', err.message || err)
    try {
      const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
      const workspaceId = getWorkspaceId(req)
      const response = await axios.post(
        `${aiLayerUrl}/api/rag-query`,
        { ...req.body, workspaceId },
        getAiForwardHeaders(req)
      )
      return res.json(response.data)
    } catch (aiErr) {
      return res.status(500).json({ error: aiErr.response?.data?.detail || err.message || 'Failed to process data query' })
    }
  }
})


// Groq LLM Chat Endpoint (Phase 2 LLM Integration)
router.post('/api/chat', async (req, res) => {
  try {
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(`${aiLayerUrl}/api/chat`, req.body, getAiForwardHeaders(req))
    return res.json(response.data)
  } catch (error) {
    console.error('AI Layer Chat Error:', error)
    res.status(500).json({ error: error.response?.data?.detail || 'Failed to process request with AI Layer' })
  }
})


// EDA Profile Endpoints (Dataset Info Page)
router.post('/api/eda/:action', async (req, res) => {
  try {
    const { action } = req.params
    const workspaceId = getWorkspaceId(req)
    const body = req.body || {}
    const resolvedDb = body.db_config
      ? resolveWorkspaceConnection(workspaceId, body.db_config)
      : { dbType: 'sqlite', filename: getWorkspaceDbPath(workspaceId) }

    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(
      `${aiLayerUrl}/api/eda/${action}`,
      { ...body, workspace_id: workspaceId, db_config: resolvedDb },
      { timeout: 60000, ...getAiForwardHeaders(req) }
    )
    return res.json(response.data)
  } catch (error) {
    const detail = error.response?.data?.detail || error.message || 'Failed to run EDA request'
    console.error(`EDA Error (${req.params.action}):`, detail)
    res.status(error.response?.status || 500).json({ error: detail })
  }
})


// Machine Learning Endpoints (Clustering + Supervised Benchmark Lab)
router.post('/api/ml/:action', async (req, res) => {
  try {
    const { action } = req.params
    const workspaceId = getWorkspaceId(req)
    const body = req.body || {}
    const resolvedDb = body.db_config
      ? resolveWorkspaceConnection(workspaceId, body.db_config)
      : { dbType: 'sqlite', filename: getWorkspaceDbPath(workspaceId) }

    const syncFlag = req.query?.sync === 'true' || body.sync === true
    const aiLayerUrl = process.env.AI_LAYER_URL || 'http://127.0.0.1:8000'
    const response = await axios.post(
      `${aiLayerUrl}/api/ml/${action}`,
      { ...body, workspace_id: workspaceId, db_config: resolvedDb },
      {
        ...(syncFlag ? { params: { sync: 'true' } } : {}),
        timeout: action === 'compare-algorithms' && !syncFlag ? 20000 : 120000,
        ...getAiForwardHeaders(req)
      }
    )

    if (response.status === 202 || response.data?.async) {
      const jobId = response.data.job_id
      recordJobAudit({
        jobId,
        jobType: `ml:${action}`,
        workspaceId,
        status: response.data.status || 'queued',
        backend: response.data.backend || '',
        meta: { target_column: body.target_column, table_name: body.table_name }
      })
      return res.status(202).json({
        ...response.data,
        status_url: `/api/jobs/${jobId}`,
        stream_url: `/api/jobs/${jobId}/stream`
      })
    }

    return res.json(response.data)
  } catch (error) {
    const detail = error.response?.data?.detail || error.message || 'Failed to process ML request with AI Layer'
    console.error(`ML Layer Error (${req.params.action}):`, detail, error.code, error.cause)
    res.status(error.response?.status || 500).json({ error: detail })
  }
})



// Interactive Custom AI Chart Generation Endpoint
router.post('/api/generate-chart', async (req, res) => {
  try {
    const { prompt, xAxis, yAxis, aggregation, chartType, data, columns, isSynthetic } = req.body

    const cleanData = Array.isArray(data) ? data.filter(Boolean) : []

    // Parse column names from schema descriptor strings sent by frontend ("col_name (TYPE)")
    // Strictly exclude ID columns
    const colNames = Array.isArray(columns)
      ? columns.map(c => typeof c === 'string' ? c.replace(/\s*\(.*\)$/, '').trim() : (c.name || String(c))).filter(c => !/(^id$|_id$)/i.test(c))
      : []

    if (cleanData.length === 0 && colNames.length > 0) {
      // Schema-aware synthetic rows: use actual column names from the SQL schema
      const xCol = xAxis || colNames.find(c => !c.toLowerCase().endsWith('_id') && !['id'].includes(c.toLowerCase())) || colNames[0] || 'name'
      const yCol = yAxis || colNames.find(c => c !== xCol && !c.toLowerCase().endsWith('_id') && !['id', 'name'].includes(c.toLowerCase())) || null
      ;[1, 2, 3, 4, 5].forEach(i => {
        const row = { [xCol]: `${xCol}_${i}` }
        if (yCol) row[yCol] = i * 10
        cleanData.push(row)
      })
    } else if (cleanData.length === 0) {
      // Absolute last resort — only hits if no columns and no data
      cleanData.push(
        { name: 'Category A', value: 40 },
        { name: 'Category B', value: 30 },
        { name: 'Category C', value: 20 },
        { name: 'Category D', value: 10 }
      )
    }


    let config = {
      title: prompt || `${yAxis || 'Count'} by ${xAxis || 'Category'}`,
      type: chartType && chartType !== 'auto' ? chartType : 'auto',
      xAxis: xAxis,
      yAxis: yAxis,
      aggregation: aggregation && aggregation !== 'auto' ? aggregation : 'sum'
    }

    // If natural language prompt is given and LLM key/local LLM exists, use LLM to infer chart config
    if (prompt && (process.env.GROQ_API_KEY || req.headers?.['x-groq-api-key'] || process.env.USE_LOCAL_LLM === 'true')) {
      const filteredKeys = Object.keys(cleanData[0] || {}).filter(c => !/(^id$|_id$)/i.test(c))
      const columnsInfo = colNames.length > 0 ? colNames.join(', ') : filteredKeys.join(', ')
      const sample = isSynthetic ? '(schema-only upload, no INSERT INTO rows in SQL dump)' : JSON.stringify(cleanData.slice(0, 3))
      
      const systemPrompt = `You are an expert Data Analyst. The user wants a custom chart based on this request: "${prompt}".
      Schema columns: ${columnsInfo}
      Sample data: ${sample}

      Select the best matching columns, chart type, and aggregation for this request.
      Rules for choosing "type":
      - Use "line" if the query or column involves dates, timestamps, release years, or trends over time.
      - Use "pie" if the query involves categorical distribution with few items (< 7 categories like genre, status).
      - Use "bar" if comparing discrete categories or rankings.
      - Use "area" for cumulative volume or growth.
      - NEVER use surrogate keys, primary keys, foreign keys, or any column ending in "id" or "_id" for xAxis or yAxis. These are meaningless in business charts.

      Return ONLY a strict JSON object:
      {
        "title": "Descriptive Chart Title",
        "type": "bar" | "line" | "pie" | "area",
        "xAxis": "exact_column_name_from_schema",
        "yAxis": "exact_numeric_column_name_or_null",
        "aggregation": "sum" | "count" | "avg"
      }`

      try {
        const chatCompletion = await getLLMClient(req).chat.completions.create({
          messages: [{ role: 'user', content: systemPrompt }],
          model: 'llama-3.3-70b-versatile',
          temperature: 0.1,
          response_format: { type: "json_object" }
        })
        const inferred = JSON.parse(chatCompletion.choices[0].message.content)
        
        // Post-filter to block any hallucinated ID charts
        if (inferred.xAxis && !/(^id$|_id$)/i.test(inferred.xAxis) && !/(^id$|_id$)/i.test(String(inferred.yAxis || ''))) {
          config = { ...config, ...inferred }
        }
      } catch (e) {
        console.error("Groq chart inference error:", e.message || e)
      }
    }

    // Fuzzy Column Matcher for Prompts
    function findBestColumnMatches(promptText, cols) {
      const promptWords = promptText.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(w => w.length > 1)
      const scored = cols.map(colName => {
        const colLower = colName.toLowerCase()
        const colTokens = colLower.split(/[^a-z0-9]/).filter(Boolean)
        let score = 0
        if (promptWords.includes(colLower)) score += 100
        promptWords.forEach(pw => {
          if (colLower.includes(pw) && pw.length > 2) score += 50
          if (pw.includes(colLower) && colLower.length > 2) score += 40
          colTokens.forEach(ct => {
            if (pw === ct) score += 80
            else if (pw.includes(ct) && ct.length > 2) score += 30
            else if (ct.includes(pw) && pw.length > 2) score += 30
          })
        })
        return { colName, score }
      })
      scored.sort((a, b) => b.score - a.score)
      return scored.filter(c => c.score > 0).map(c => c.colName)
    }

    const availableCols = (columns && columns.length > 0) 
      ? columns.map(c => typeof c === 'string' ? c : c.name) 
      : Object.keys(cleanData[0] || {})

    // Smart Column Resolution if prompt is given
    if (prompt) {
      const matched = findBestColumnMatches(prompt, availableCols)
      const lowerP = prompt.toLowerCase()

      // Find any numeric metric column (e.g. total_amount, revenue, sales, budget, price, amount)
      const numericMetricCol = availableCols.find(c => {
        const cl = c.toLowerCase()
        return (cl.includes('revenue') || cl.includes('amount') || cl.includes('sales') || cl.includes('total') || cl.includes('budget') || cl.includes('price') || cl.includes('value') || cl.includes('cost')) && !cl.includes('id')
      }) || availableCols.find(c => {
        const sampleVal = cleanData[0]?.[c]
        return sampleVal !== undefined && !isNaN(parseCleanNumber(sampleVal)) && !c.toLowerCase().includes('id') && !c.toLowerCase().includes('year')
      })

      if (matched.length >= 2) {
        const dateMatch = matched.find(c => c.toLowerCase().includes('year') || c.toLowerCase().includes('date') || c.toLowerCase().includes('time'))
        const numMatch = matched.find(c => c === numericMetricCol || c.toLowerCase().includes('revenue') || c.toLowerCase().includes('amount') || c.toLowerCase().includes('sales'))
        
        if (dateMatch) {
          config.xAxis = dateMatch
          config.yAxis = numMatch || matched.find(c => c !== dateMatch) || numericMetricCol
        } else {
          config.xAxis = matched[0]
          config.yAxis = matched[1]
        }
      } else if (matched.length === 1) {
        const singleMatch = matched[0]
        const singleLower = singleMatch.toLowerCase()

        if (singleLower.includes('revenue') || singleLower.includes('amount') || singleLower.includes('sales') || singleLower.includes('budget')) {
          config.yAxis = singleMatch
          config.xAxis = availableCols.find(c => c !== singleMatch && !c.toLowerCase().includes('id')) || availableCols[0]
        } else {
          config.xAxis = singleMatch
          if (numericMetricCol && numericMetricCol !== singleMatch) {
            config.yAxis = numericMetricCol
          }
        }
      } else {
        // Fallback: prompt didn't match column names directly (e.g. "country wise revenue" when col is "region")
        if (lowerP.includes('country') || lowerP.includes('region') || lowerP.includes('location')) {
          config.xAxis = availableCols.find(c => c.toLowerCase().includes('country') || c.toLowerCase().includes('region') || c.toLowerCase().includes('location') || c.toLowerCase().includes('state')) || availableCols[0]
        }
        if (lowerP.includes('revenue') || lowerP.includes('sales') || lowerP.includes('amount') || lowerP.includes('budget')) {
          if (numericMetricCol) config.yAxis = numericMetricCol
        }
      }

      // Format clean title
      if (config.xAxis && config.yAxis && config.yAxis !== config.xAxis) {
        config.title = `${config.yAxis.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())} by ${config.xAxis.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}`
      } else if (config.xAxis) {
        config.title = `${prompt.replace(/\b\w/g, l => l.toUpperCase())}`
      }
    }

    // Heuristic Fallback if xAxis is still not specified or invalid
    if (!config.xAxis || !availableCols.includes(config.xAxis)) {
      config.xAxis = availableCols[0] || 'category'
    }

    // Smart Automatic Chart Type Decision Engine
    if (prompt || !req.body.chartType || req.body.chartType === 'auto') {
      const lowerX = String(config.xAxis || '').toLowerCase()
      const lowerY = String(config.yAxis || '').toLowerCase()
      const lowerP = String(prompt || '').toLowerCase()
      const uniqueXCount = new Set(cleanData.map(r => String(r?.[config.xAxis] || ''))).size

      if (lowerX.includes('year') || lowerX.includes('date') || lowerX.includes('time') || lowerY.includes('year') || lowerY.includes('date') || lowerP.includes('year') || lowerP.includes('trend')) {
        config.type = 'line'
      } else if (lowerP.includes('share') || lowerP.includes('pie') || lowerP.includes('distribution') || lowerP.includes('percentage') || (uniqueXCount >= 2 && uniqueXCount <= 6)) {
        config.type = 'pie'
      } else if (lowerP.includes('growth') || lowerP.includes('volume') || lowerP.includes('cumulative') || lowerP.includes('area')) {
        config.type = 'area'
      } else {
        config.type = 'bar'
      }
    }

    // Execute Math Aggregation
    const map = {}
    const xAxisKey = String(config.xAxis || '')
    const yAxisKey = String(config.yAxis || '')

    cleanData.forEach(row => {
      if (!row) return
      let xVal = row[xAxisKey] !== undefined && row[xAxisKey] !== null && String(row[xAxisKey]).trim() !== '' ? String(row[xAxisKey]).trim() : 'Unknown'
      
      // Preserve 4-digit release years (e.g. "2022") as "2022" instead of converting to "Jan '22"
      if (xAxisKey && (xAxisKey.toLowerCase().includes('date') || xAxisKey.toLowerCase().includes('time') || xAxisKey.toLowerCase().includes('year'))) {
        if (!/^\d{4}$/.test(xVal)) {
          const d = new Date(xVal)
          if (!isNaN(d.getTime()) && xVal.length > 4) {
            xVal = d.toLocaleString('default', { month: 'short' }) + " '" + String(d.getFullYear()).slice(-2)
          }
        }
      }

      let yVal = 1
      if (config.aggregation !== 'count' && yAxisKey && yAxisKey !== 'count' && yAxisKey !== 'none' && yAxisKey !== '') {
        const parsed = parseCleanNumber(row[yAxisKey])
        if (!isNaN(parsed)) {
          yVal = parsed
        }
      }

      if (!map[xVal]) map[xVal] = { y: 0, count: 0 }

      if (config.aggregation === 'sum') map[xVal].y += yVal
      else if (config.aggregation === 'count') map[xVal].y += 1
      else if (config.aggregation === 'avg') {
        map[xVal].y += yVal
        map[xVal].count += 1
      }
    })

    let chartData = Object.keys(map).map(k => {
      const val = config.aggregation === 'avg' ? (map[k].y / map[k].count) : map[k].y
      return { 
        name: String(k || 'Unknown').trim().slice(0, 30), 
        value: Math.max(0, Math.round(val * 100) / 100) 
      }
    }).filter(item => item.value > 0)

    chartData.sort((a, b) => b.value - a.value)

    if (config.type === 'pie' && chartData.length > 6) {
      const topSlices = chartData.slice(0, 5)
      const otherValue = chartData.slice(5).reduce((sum, item) => sum + item.value, 0)
      chartData = [...topSlices, { name: 'Other', value: Math.round(otherValue * 100) / 100 }]
    } else {
      chartData = chartData.slice(0, 12)
    }

    const newChart = {
      id: `custom-${Date.now()}`,
      title: config.title || `${config.yAxis || 'Count'} by ${config.xAxis}`,
      type: config.type || 'bar',
      xAxis: config.xAxis,
      yAxis: config.yAxis,
      aggregation: config.aggregation,
      isCustomPin: true,
      data: chartData.length > 0 ? chartData : [{ name: 'N/A', value: 1 }]
    }

    return res.json({ success: true, chart: newChart })
  } catch (err) {
    console.error('Custom chart generation error:', err)
    return res.status(500).json({ error: 'Failed to generate custom chart' })
  }
})


export default router;
