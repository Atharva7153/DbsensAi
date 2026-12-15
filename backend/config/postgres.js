/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import pg from 'pg'

const { Pool } = pg

let pool = null
let schemaInitialized = false

function getPostgresConnectionString() {
  const url = (process.env.POSTGRES_URL || process.env.DATABASE_URL || '').trim()
  return /^postgres(ql)?:\/\//i.test(url) ? url : ''
}

export function isPostgresConfigured() {
  return Boolean(getPostgresConnectionString() || process.env.POSTGRES_HOST)
}

export function getPostgresPool() {
  if (!isPostgresConfigured()) return null
  if (pool) return pool

  const connectionString = getPostgresConnectionString()
  pool = connectionString
    ? new Pool({
        connectionString,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
      })
    : new Pool({
        host: process.env.POSTGRES_HOST || 'postgres',
        port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
        user: process.env.POSTGRES_USER || 'dbsense',
        password: process.env.POSTGRES_PASSWORD || 'dbsense_secret',
        database: process.env.POSTGRES_DB || 'dbsense_meta',
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
      })

  pool.on('error', (err) => {
    console.error('[postgres] Unexpected pool error:', err.message)
  })

  return pool
}

export async function initPostgresControlPlane() {
  const p = getPostgresPool()
  if (!p || schemaInitialized) return false
  try {
    await p.query(`
      CREATE TABLE IF NOT EXISTS dbsense_async_jobs (
        job_id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        status TEXT NOT NULL DEFAULT 'queued',
        backend TEXT,
        meta JSONB DEFAULT '{}'::jsonb,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `)
    schemaInitialized = true
    console.log('✅ Postgres control-plane metadata schema ready')
    return true
  } catch (err) {
    console.warn('⚠️ Postgres control-plane init skipped/deferred:', err.message)
    return false
  }
}

export async function checkPostgresHealth() {
  if (!isPostgresConfigured()) return 'disabled'
  const p = getPostgresPool()
  if (!p) return 'disabled'
  try {
    await p.query('SELECT 1')
    return 'online'
  } catch (err) {
    console.warn('[postgres] Health check failed:', err.message)
    return 'offline'
  }
}

export async function recordJobAudit({ jobId, jobType, workspaceId = 'default', status = 'queued', backend = '', meta = {}, error = null }) {
  const p = getPostgresPool()
  if (!p) return
  try {
    if (!schemaInitialized) await initPostgresControlPlane()
    await p.query(
      `INSERT INTO dbsense_async_jobs (job_id, job_type, workspace_id, status, backend, meta, error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
       ON CONFLICT (job_id) DO UPDATE SET
         status = EXCLUDED.status,
         backend = COALESCE(NULLIF(EXCLUDED.backend, ''), dbsense_async_jobs.backend),
         error = EXCLUDED.error,
         updated_at = NOW()`,
      [jobId, jobType, workspaceId, status, backend, JSON.stringify(meta || {}), error]
    )
  } catch (err) {
    // Non-fatal: control-plane audit must never fail user requests
    console.warn('[postgres] recordJobAudit warning:', err.message)
  }
}
