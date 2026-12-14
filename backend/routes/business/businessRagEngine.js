import crypto from 'crypto'
import { replaceBusinessRagChunks, listBusinessRagChunks } from './businessDb.js'

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'by', 'with',
  'from', 'what', 'show', 'give', 'me', 'how', 'many', 'much', 'are', 'was', 'were', 'it', 'that', 'this'
])

function tokenize(text) {
  const rawTokens = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))

  const expanded = []
  for (const tok of rawTokens) {
    expanded.push(tok)
    if (tok.includes('_')) {
      for (const sub of tok.split('_')) {
        if (sub.length > 1 && !STOPWORDS.has(sub)) expanded.push(sub)
      }
    }
  }
  return expanded
}

/**
 * Infer a human-readable Business Domain tag from table name & columns.
 */
export function inferTableDomainTag(tableName, columns = []) {
  const haystack = `${tableName} ${columns.map((c) => c.name).join(' ')}`.toLowerCase()
  if (/(order|sale|invoice|revenue|transaction|payment|checkout|gmv)/.test(haystack)) {
    return 'Sales & Revenue'
  }
  if (/(customer|client|buyer|account|segment|crm|member)/.test(haystack)) {
    return 'Customer & CRM'
  }
  if (/(product|sku|catalog|item|inventory|category|brand)/.test(haystack)) {
    return 'Product & Catalog'
  }
  if (/(trend|signal|forecast|campaign|marketing|click|impression)/.test(haystack)) {
    return 'Trends & Signals'
  }
  if (/(cost|expense|budget|profit|ledger|tax|margin)/.test(haystack)) {
    return 'Finance & Margin'
  }
  return 'Business Operations'
}

/**
 * Generate CREATE TABLE DDL documentation for a discovered table.
 */
export function generateTableDdl(table) {
  const cols = table?.columns || []
  if (cols.length === 0) return ''
  const colLines = cols.map((c) => {
    const nullTag = c.nullable === false ? ' NOT NULL' : ''
    const pkTag = c.pk ? ' PRIMARY KEY' : ''
    return `  "${c.name}" ${c.type || 'TEXT'}${pkTag}${nullTag}`
  })
  return `CREATE TABLE "${table.name}" (\n${colLines.join(',\n')}\n);`
}

/**
 * Build Mermaid v11 erDiagram string for a list of tables & relationships.
 */
export function buildMermaidErDiagram(tables = [], relationships = []) {
  if (!Array.isArray(tables) || tables.length === 0) return ''
  const sanitizeId = (raw) => {
    const clean = String(raw || 'tbl').replace(/[^a-zA-Z0-9_]/g, '_')
    return /^\d/.test(clean) ? `t_${clean}` : clean
  }

  const lines = ['erDiagram']
  const tableSet = new Set(tables.map((t) => sanitizeId(t.name)))

  for (const t of tables.slice(0, 14)) {
    const id = sanitizeId(t.name)
    lines.push(`  ${id} {`)
    for (const c of (t.columns || []).slice(0, 12)) {
      const cType = String(c.type || 'TEXT').replace(/[^a-zA-Z0-9_]/g, '_') || 'TEXT'
      const cName = sanitizeId(c.name)
      const keyTag = c.pk ? ' PK' : c.fk ? ' FK' : ''
      lines.push(`    ${cType} ${cName}${keyTag}`)
    }
    lines.push('  }')
  }

  for (const rel of relationships.slice(0, 25)) {
    const fromId = sanitizeId(rel.from_table)
    const toId = sanitizeId(rel.to_table)
    if (tableSet.has(fromId) && tableSet.has(toId) && fromId !== toId) {
      const label = `${rel.from_column} -> ${rel.to_column}`.replace(/"/g, "'")
      lines.push(`  ${fromId} }o--|| ${toId} : "${label}"`)
    }
  }

  return lines.join('\n')
}

/**
 * Index rich Business chunks (SCHEMA, PROFILING, QUALITY, RELATIONSHIP, SAMPLE_DATA) per source.
 * Never overwrites other sources inside the same workspace.
 */
export async function indexBusinessSourceChunks({
  workspaceId,
  sourceId,
  sourceName,
  sourceType,
  tables = [],
  profilingSummary = null,
  qualityReport = null,
  relationships = []
}) {
  const chunks = []
  const mkId = (suffix) => `${sourceId}_${suffix}_${crypto.createHash('sha1').update(`${sourceId}:${suffix}`).digest('hex').slice(0, 8)}`

  // 1. Dataset Overview Chunk
  chunks.push({
    chunkId: mkId('overview'),
    chunkType: 'SCHEMA',
    title: `Source Overview: ${sourceName} (${sourceType})`,
    content: `Source '${sourceName}' (type: ${sourceType}) contains ${tables.length} table(s): ${tables
      .map((t) => `${t.name} [${t.domainTag || inferTableDomainTag(t.name, t.columns)}] (${t.records ?? 0} rows)`)
      .join(', ')}. Quality score: ${qualityReport?.overallScore ?? 'N/A'}%.`,
    metadata: { sourceName, sourceType, tableCount: tables.length }
  })

  // 2. Per-table Schema + DDL + Profiling Chunks
  for (const t of tables.slice(0, 25)) {
    const domain = t.domainTag || inferTableDomainTag(t.name, t.columns)
    const colList = (t.columns || [])
      .map((c) => `${c.name} (${c.type || 'TEXT'}${c.pk ? ', PK' : ''}${c.fk ? ', FK' : ''})`)
      .join(', ')

    chunks.push({
      chunkId: mkId(`schema_${t.name}`),
      chunkType: 'SCHEMA',
      title: `Schema: ${t.name} [${domain}]`,
      content: `Table '${t.name}' (${t.records ?? 0} rows, domain: ${domain}) in '${sourceName}'. Columns: ${colList}.`,
      metadata: { table: t.name, domain, rowCount: t.records ?? 0 }
    })

    const prof = (profilingSummary?.tables || []).find((p) => p.tableName === t.name)
    if (prof) {
      const colStatsText = (prof.columns || [])
        .map((c) => {
          const statBits = []
          if (c.missingPct > 0) statBits.push(`${c.missingPct}% missing`)
          statBits.push(`${c.distinctCount} distinct`)
          if (c.stats?.min !== undefined && c.stats?.min !== null) {
            statBits.push(`range [${c.stats.min}..${c.stats.max}], avg ${c.stats.avg}`)
          } else if (c.stats?.minDate) {
            statBits.push(`dates ${c.stats.minDate}..${c.stats.maxDate}`)
          } else if (c.topValues?.length > 0) {
            statBits.push(`top: ${c.topValues.slice(0, 3).map((v) => `${v.value}(${v.count})`).join(', ')}`)
          }
          return `${c.name}: ${statBits.join('; ')}`
        })
        .join(' | ')

      chunks.push({
        chunkId: mkId(`profile_${t.name}`),
        chunkType: 'PROFILING',
        title: `Data Profile: ${t.name}`,
        content: `Table '${t.name}' profile: ${prof.rowCount} rows, ${prof.columnCount} columns, ${prof.duplicateCount || 0} duplicate keys. Metrics: ${colStatsText}`,
        metadata: { table: t.name, rowCount: prof.rowCount, duplicateCount: prof.duplicateCount || 0 }
      })
    }

    if (Array.isArray(t.sampleRows) && t.sampleRows.length > 0) {
      chunks.push({
        chunkId: mkId(`sample_${t.name}`),
        chunkType: 'DATA',
        title: `Sample Records: ${t.name}`,
        content: `Sample rows from '${t.name}': ${JSON.stringify(t.sampleRows.slice(0, 4)).slice(0, 900)}`,
        metadata: { table: t.name }
      })
    }
  }

  // 3. Relationship Chunks
  if (relationships.length > 0) {
    chunks.push({
      chunkId: mkId('relationships'),
      chunkType: 'RELATIONSHIP',
      title: `Relationships in ${sourceName} (${relationships.length})`,
      content: relationships
        .map((r) => `${r.from_table}.${r.from_column} -> ${r.to_table}.${r.to_column} (${r.cardinality || 'many-to-one'}, confidence ${Math.round((r.confidence || 0.85) * 100)}%)`)
        .join(' ; '),
      metadata: { count: relationships.length }
    })
  }

  // 4. Quality Breakdown Chunk
  if (qualityReport) {
    const issueSummary = (qualityReport.issues || [])
      .slice(0, 10)
      .map((i) => `[${i.severity}] ${i.message}`)
      .join(' | ')
    chunks.push({
      chunkId: mkId('quality'),
      chunkType: 'QUALITY',
      title: `Data Quality Report: ${sourceName} (${qualityReport.overallScore}%)`,
      content: `Overall quality ${qualityReport.overallScore}% (${qualityReport.formula}). Breakdown: completeness=${qualityReport.breakdown?.completeness}%, uniqueness=${qualityReport.breakdown?.uniqueness}%, consistency=${qualityReport.breakdown?.consistency}%, validity=${qualityReport.breakdown?.validity}%. ${issueSummary || 'No critical anomalies detected.'}`,
      metadata: { score: qualityReport.overallScore }
    })
  }

  await replaceBusinessRagChunks(workspaceId, sourceId, chunks)
  return chunks.length
}

/**
 * Retrieve relevant Business RAG chunks via TF-IDF cosine + keyword boosting.
 */
export async function retrieveBusinessRagChunks({ workspaceId, query, sourceIds = null, topK = 6 }) {
  const start = Date.now()
  const allChunks = await listBusinessRagChunks(workspaceId, sourceIds)
  if (allChunks.length === 0) {
    return { chunks: [], totalChunks: 0, latencyMs: Date.now() - start }
  }

  const qTokens = tokenize(query)
  const docCount = allChunks.length
  const df = new Map()
  const chunkTokensList = allChunks.map((ch) => {
    const toks = tokenize(`${ch.title} ${ch.content}`)
    const unique = new Set(toks)
    for (const u of unique) df.set(u, (df.get(u) || 0) + 1)
    return toks
  })

  const scored = allChunks.map((ch, idx) => {
    const toks = chunkTokensList[idx]
    const tf = new Map()
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1)

    let rawScore = 0
    for (const qt of qTokens) {
      const f = tf.get(qt) || 0
      if (f > 0) {
        const idf = Math.log(1 + docCount / (df.get(qt) || 1))
        rawScore += (1 + Math.log(f)) * idf
      }
      // Exact title boost for table/column names
      if (ch.title.toLowerCase().includes(qt)) rawScore += 1.4
    }

    // Schema overview/relationship baseline boost so SQL planner always sees table context
    if (ch.chunkType === 'SCHEMA') rawScore += 0.35
    if (ch.chunkType === 'RELATIONSHIP' && /\bjoin|across|customer|product|between|by\b/i.test(query)) {
      rawScore += 0.65
    }

    return {
      ...ch,
      score: Number(Math.min(0.99, rawScore / Math.max(1, qTokens.length * 1.8)).toFixed(3))
    }
  })

  scored.sort((a, b) => b.score - a.score)

  // Ensure diverse context (don't let many SCHEMA chunks crowd out DATA/PROFILING/QUALITY chunks)
  const selected = []
  const pickedIds = new Set()
  const perTypeCap = { SCHEMA: Math.max(2, Math.ceil(topK / 2)), PROFILING: 2, DATA: 2, RELATIONSHIP: 1, QUALITY: 1 }
  const typeCounts = {}

  for (const ch of scored) {
    if (selected.length >= topK) break
    const cap = perTypeCap[ch.chunkType] ?? 2
    if ((typeCounts[ch.chunkType] || 0) < cap) {
      selected.push(ch)
      pickedIds.add(ch.chunkId)
      typeCounts[ch.chunkType] = (typeCounts[ch.chunkType] || 0) + 1
    }
  }
  for (const ch of scored) {
    if (selected.length >= topK) break
    if (!pickedIds.has(ch.chunkId)) {
      selected.push(ch)
      pickedIds.add(ch.chunkId)
    }
  }

  return {
    chunks: selected,
    totalChunks: allChunks.length,
    latencyMs: Math.max(1, Date.now() - start)
  }
}

export async function getBusinessRagIndexStats({ workspaceId, sourceIds = null }) {
  const chunks = await listBusinessRagChunks(workspaceId, sourceIds)
  const byType = {}
  for (const ch of chunks) {
    byType[ch.chunkType] = (byType[ch.chunkType] || 0) + 1
  }
  return {
    totalChunks: chunks.length,
    byType,
    chunks: chunks.slice(0, 60)
  }
}
