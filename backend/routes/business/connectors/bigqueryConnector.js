import { BigQuery } from '@google-cloud/bigquery'
import { sanitizeAndValidateSelectSql } from '../../../lib/sqlSafety.js'

const DEFAULT_MAX_BYTES_BILLED = 100 * 1024 * 1024 // 100 MB cost safeguard

function createBigQueryClient(config) {
  const { projectId, serviceAccountJson, location, keyFilename } = config || {}
  if (!projectId) {
    throw new Error('Google Cloud projectId is required for BigQuery.')
  }

  const options = {
    projectId: String(projectId).trim(),
    location: location ? String(location).trim() : undefined
  }

  if (serviceAccountJson) {
    let creds = serviceAccountJson
    if (typeof creds === 'string') {
      try {
        creds = JSON.parse(creds)
      } catch {
        throw new Error('Invalid BigQuery service-account JSON.')
      }
    }
    if (!creds.client_email || !creds.private_key) {
      throw new Error('BigQuery service-account JSON must include client_email and private_key.')
    }
    options.credentials = {
      client_email: creds.client_email,
      private_key: String(creds.private_key).replace(/\\n/g, '\n')
    }
  } else if (keyFilename) {
    options.keyFilename = String(keyFilename).trim()
  }

  return new BigQuery(options)
}

function quoteBqIdent(datasetId, tableId) {
  const safeDs = String(datasetId || '').replace(/`/g, '')
  const safeTbl = String(tableId || '').replace(/`/g, '')
  return `\`${safeDs}.${safeTbl}\``
}

export const bigqueryConnector = {
  type: 'bigquery',

  async connect(config) {
    return this.testConnection(config)
  },

  async testConnection(config) {
    const start = Date.now()
    const client = createBigQueryClient(config)
    const [datasets] = await client.getDatasets({ maxResults: 10 })
    const latencyMs = Date.now() - start
    return {
      success: true,
      latencyMs,
      datasetsCount: datasets.length,
      message: `Connected to BigQuery project '${config.projectId}' (${datasets.length} datasets accessible, ${latencyMs} ms)`
    }
  },

  async discoverSchema(config) {
    const client = createBigQueryClient(config)
    const targetDataset = config.datasetId ? String(config.datasetId).trim() : null

    let datasets = []
    if (targetDataset) {
      datasets = [client.dataset(targetDataset)]
    } else {
      const [listed] = await client.getDatasets({ maxResults: 10 })
      datasets = listed
    }

    const tables = []
    for (const ds of datasets) {
      const [dsTables] = await ds.getTables({ maxResults: 20 })
      for (const tbl of dsTables) {
        if (tables.length >= 25) break
        const [meta] = await tbl.getMetadata()
        const fields = meta?.schema?.fields || []
        const columns = fields.map((f, idx) => ({
          name: f.name,
          type: f.type || 'STRING',
          pk: /_id$|^id$/i.test(f.name) && idx === 0,
          fk: false,
          nullable: f.mode !== 'REQUIRED'
        }))

        const numRows = Number(meta?.numRows || 0)
        let sampleRows = []
        try {
          const [rows] = await client.query({
            query: `SELECT * FROM ${quoteBqIdent(ds.id, tbl.id)} LIMIT 15`,
            maximumBytesBilled: String(config.maxBytesBilled || DEFAULT_MAX_BYTES_BILLED),
            useLegacySql: false
          })
          sampleRows = rows || []
        } catch {
          sampleRows = []
        }

        tables.push({
          name: `${ds.id}.${tbl.id}`,
          datasetId: ds.id,
          tableId: tbl.id,
          columns,
          records: numRows,
          sampleRows
        })
      }
    }

    return { tables, sourceLabel: `BigQuery (${config.projectId})` }
  },

  async discoverSchemas(config) {
    const client = createBigQueryClient(config)
    const [datasets] = await client.getDatasets({ maxResults: 25 })
    return datasets.map((d) => ({ name: d.id }))
  },

  async discoverTables(config, datasetName = null, allowedTableNames = null) {
    const client = createBigQueryClient(config)
    const targetDs = datasetName || config.datasetId
    const datasets = targetDs ? [client.dataset(String(targetDs).trim())] : (await client.getDatasets({ maxResults: 10 }))[0]
    const names = []
    for (const ds of datasets) {
      const [tbls] = await ds.getTables({ maxResults: 30 })
      for (const tbl of tbls) names.push(`${ds.id}.${tbl.id}`)
    }
    const allow = Array.isArray(allowedTableNames) && allowedTableNames.length > 0
      ? new Set(allowedTableNames.map(String))
      : null
    return names.filter((n) => !allow || allow.has(n))
  },

  async getSchema(config, tableNames = null) {
    const discovered = await this.discoverSchema(config)
    const allow = Array.isArray(tableNames) && tableNames.length > 0
      ? new Set(tableNames.map(String))
      : null
    return {
      ...discovered,
      tables: (discovered.tables || []).filter((t) => !allow || allow.has(t.name))
    }
  },

  async previewData(config, tableName, limit = 50) {
    const valid = await this.discoverTables(config)
    if (!valid.includes(tableName)) {
      throw new Error(`BigQuery table '${tableName}' not found.`)
    }
    const [dsId, tblId] = String(tableName).split('.')
    const safeLim = Math.max(1, Math.min(200, Number(limit) || 50))
    return await this.executeReadOnlyQuery(config, `SELECT * FROM ${quoteBqIdent(dsId, tblId)} LIMIT ${safeLim}`)
  },

  async getTableStatistics(config, tableName, columns = null) {
    const { tables } = await this.getSchema(config, [tableName])
    const tbl = tables?.[0]
    if (!tbl) throw new Error(`BigQuery table '${tableName}' not found for profiling.`)

    const fqTable = quoteBqIdent(tbl.datasetId, tbl.tableId)
    const cntRows = await this.executeReadOnlyQuery(config, `SELECT COUNT(*) AS cnt FROM ${fqTable}`, [], 1)
    const rowCount = Number(cntRows?.[0]?.cnt ?? tbl.records ?? 0)
    const targetCols = Array.isArray(columns) && columns.length > 0
      ? tbl.columns.filter((c) => columns.some((rc) => (rc.name || rc) === c.name))
      : tbl.columns

    const colProfiles = []
    for (const c of targetCols.slice(0, 15)) {
      const qc = `\`${String(c.name).replace(/`/g, '')}\``
      try {
        const sRows = await this.executeReadOnlyQuery(
          config,
          `SELECT COUNTIF(${qc} IS NULL) AS missing_cnt, COUNT(DISTINCT ${qc}) AS distinct_cnt FROM ${fqTable}`,
          [],
          1
        )
        const missingCount = Number(sRows?.[0]?.missing_cnt ?? 0)
        const distinctCount = Number(sRows?.[0]?.distinct_cnt ?? 0)
        colProfiles.push({
          name: c.name,
          rawType: c.type || 'STRING',
          semanticType: /INT|FLOAT|NUMERIC|BIGNUMERIC/i.test(c.type) ? 'number' : /DATE|TIME/i.test(c.type) ? 'date' : 'string',
          pk: Boolean(c.pk),
          missingCount,
          missingPct: rowCount > 0 ? Number(((missingCount / rowCount) * 100).toFixed(2)) : 0,
          distinctCount,
          stats: {},
          topValues: []
        })
      } catch {
        colProfiles.push({
          name: c.name,
          rawType: c.type || 'STRING',
          semanticType: 'string',
          pk: Boolean(c.pk),
          missingCount: 0,
          missingPct: 0,
          distinctCount: 0,
          stats: {},
          topValues: []
        })
      }
    }

    return {
      tableName,
      rowCount,
      columnCount: tbl.columns.length,
      duplicateCount: 0,
      columns: colProfiles
    }
  },

  async refreshMetadata(config) {
    return this.discoverSchema(config)
  },

  async disconnect() {
    return { success: true }
  },

  async executeReadOnlyQuery(config, rawSql, params = [], defaultLimit = 200) {
    const check = sanitizeAndValidateSelectSql(rawSql, defaultLimit)
    if (!check.valid) {
      throw new Error(check.error || 'Only read-only SELECT queries are permitted on BigQuery.')
    }
    const client = createBigQueryClient(config)
    const maxBytes = String(config.maxBytesBilled || DEFAULT_MAX_BYTES_BILLED)

    const options = {
      query: check.sql,
      useLegacySql: false,
      maximumBytesBilled: maxBytes,
      jobTimeoutMs: 30000
    }
    if (Array.isArray(params) && params.length > 0) {
      options.params = params
    } else if (params && typeof params === 'object' && Object.keys(params).length > 0) {
      options.params = params
    }

    const [rows] = await client.query(options)
    return rows || []
  }
}
