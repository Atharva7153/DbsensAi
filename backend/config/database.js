/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import sqlite3 from 'sqlite3'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { sanitizeWorkspaceId } from '../lib/security.js'
import { initPostgresControlPlane } from './postgres.js'

initPostgresControlPlane().catch(() => {})

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const workspacesRoot = path.resolve(__dirname, '../workspaces')
fs.mkdirSync(workspacesRoot, { recursive: true })

const dbConnections = new Map()

export function getWorkspaceDbPath(workspaceId = 'default') {
  const ws = sanitizeWorkspaceId(workspaceId)
  if (ws === 'default') {
    return path.join(__dirname, '../dbsense.db')
  }
  const dir = path.join(workspacesRoot, ws)
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, 'dbsense.db')
}

export function getWorkspaceDb(workspaceId = 'default') {
  const ws = sanitizeWorkspaceId(workspaceId)
  if (dbConnections.has(ws)) {
    return dbConnections.get(ws)
  }
  const dbPath = getWorkspaceDbPath(ws)
  const db = new sqlite3.Database(dbPath, (err) => {
    if (err) console.error(`Error connecting to SQLite (${ws}):`, err)
    else console.log(`✅ Connected to isolated SQLite workspace '${ws}' at ${dbPath}`)
  })
  dbConnections.set(ws, db)
  return db
}

// Initialize default connection for backward compatibility
getWorkspaceDb('default')

export const dbRun = (query, params = [], workspaceId = 'default') =>
  new Promise((resolve, reject) => {
    const db = getWorkspaceDb(workspaceId)
    db.run(query, params, function (err) {
      if (err) reject(err)
      else resolve(this)
    })
  })

export const dbAll = (query, params = [], workspaceId = 'default') =>
  new Promise((resolve, reject) => {
    const db = getWorkspaceDb(workspaceId)
    db.all(query, params, (err, rows) => {
      if (err) reject(err)
      else resolve(rows)
    })
  })

/** Close any cached SQLite handle for a workspace so the file can be safely replaced on disk. */
export const closeWorkspaceDb = (workspaceId = 'default') =>
  new Promise((resolve) => {
    const ws = sanitizeWorkspaceId(workspaceId)
    const db = dbConnections.get(ws)
    if (!db) return resolve()
    dbConnections.delete(ws)
    db.close(() => resolve())
  })

/** Drop all previous user tables in a workspace SQLite DB before ingesting a new upload. */
export async function clearWorkspaceTables(workspaceId = 'default') {
  const rows = await dbAll(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    [],
    workspaceId
  )
  for (const row of rows || []) {
    if (!row?.name) continue
    const safeName = String(row.name).replace(/"/g, '""')
    await dbRun(`DROP TABLE IF EXISTS "${safeName}"`, [], workspaceId)
  }
}
