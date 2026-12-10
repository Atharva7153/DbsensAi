/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import crypto from 'crypto'
import net from 'net'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import sqlite3 from 'sqlite3'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex')

function getJwtSecret() {
  return process.env.JWT_SECRET || EPHEMERAL_SECRET
}

function getEncryptionKey() {
  const raw = process.env.ENCRYPTION_KEY || getJwtSecret()
  return crypto.createHash('sha256').update(String(raw)).digest()
}

// ─── Workspace Isolation ─────────────────────────────────────────────────────
export function sanitizeWorkspaceId(raw) {
  if (!raw || typeof raw !== 'string') return 'default'
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '')
  if (cleaned.length < 3 || cleaned.length > 64) return 'default'
  return cleaned
}

export function getWorkspaceId(req) {
  if (req?.user?.workspaceId) {
    return sanitizeWorkspaceId(req.user.workspaceId)
  }
  const headerId = req?.headers?.['x-workspace-id']
  return sanitizeWorkspaceId(headerId)
}

// ─── AES-256-GCM Credential Encryption ───────────────────────────────────────
export function encryptText(plainText) {
  if (!plainText) return ''
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv)
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptText(payload) {
  if (!payload || typeof payload !== 'string' || !payload.includes(':')) return ''
  try {
    const [ivHex, tagHex, dataHex] = payload.split(':')
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getEncryptionKey(),
      Buffer.from(ivHex, 'hex')
    )
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final()
    ])
    return decrypted.toString('utf8')
  } catch {
    return ''
  }
}

// Encrypted workspace DB connection store (so passwords aren't stored in browser localStorage)
const connectionStore = new Map()

export function saveWorkspaceConnection(workspaceId, dbConfig) {
  const ws = sanitizeWorkspaceId(workspaceId)
  const connectionId = `conn_${crypto.randomBytes(8).toString('hex')}`
  const safeCopy = { ...dbConfig }
  const encryptedPassword = safeCopy.password ? encryptText(safeCopy.password) : ''
  delete safeCopy.password
  connectionStore.set(`${ws}:${connectionId}`, {
    ...safeCopy,
    encryptedPassword,
    workspaceId: ws,
    createdAt: Date.now()
  })
  return connectionId
}

export function resolveWorkspaceConnection(workspaceId, bodyConfig = {}) {
  const ws = sanitizeWorkspaceId(workspaceId)
  if (bodyConfig?.connectionId) {
    const stored = connectionStore.get(`${ws}:${bodyConfig.connectionId}`)
    if (stored) {
      return {
        ...stored,
        password: stored.encryptedPassword ? decryptText(stored.encryptedPassword) : ''
      }
    }
  }
  return bodyConfig
}

// ─── Lightweight JWT (HMAC-SHA256) & Auth Store ──────────────────────────────
function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function base64UrlDecode(input) {
  const pad = 4 - (input.length % 4 || 4)
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad === 4 ? 0 : pad)
  return Buffer.from(b64, 'base64').toString('utf8')
}

export function signToken(payload, expiresInSeconds = 86400 * 7) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds
  const body = base64UrlEncode(JSON.stringify({ ...payload, exp }))
  const sig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${header}.${body}.${sig}`
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [header, body, sig] = parts
  const expected = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
    const decoded = JSON.parse(base64UrlDecode(body))
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) return null
    return decoded
  } catch {
    return null
  }
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex')
  return `${salt}:${derived}`
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false
  const [salt, keyHex] = storedHash.split(':')
  const derived = crypto.scryptSync(String(password), salt, 64)
  const storedBuf = Buffer.from(keyHex, 'hex')
  if (derived.length !== storedBuf.length) return false
  return crypto.timingSafeEqual(derived, storedBuf)
}

// Optional Auth Middleware: attaches req.user if Bearer token present; enforces RBAC on protected admin routes
export function attachAuthContext(req, _res, next) {
  const authHeader = req.headers?.authorization || ''
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim()
    const user = verifyToken(token)
    if (user) req.user = user
  }
  next()
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' })
  }
  next()
}

export function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' })
    if (req.user.role !== role && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Insufficient permissions' })
    }
    next()
  }
}

// SQLite auth store
const workspacesDir = path.resolve(__dirname, '../workspaces')
fs.mkdirSync(workspacesDir, { recursive: true })
const authDb = new sqlite3.Database(path.join(workspacesDir, 'auth.db'))
authDb.run(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'analyst',
    workspace_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )
`)

export function authDbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    authDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
  })
}

export function authDbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    authDb.run(sql, params, function (err) {
      if (err) reject(err)
      else resolve(this)
    })
  })
}

// ─── SSRF Protection for Gateway URLs ────────────────────────────────────────
function isPrivateOrLoopbackHost(hostname) {
  const lower = (hostname || '').toLowerCase()
  if (!lower) return true
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true
  }

  const ipType = net.isIP(lower.replace(/^\[|\]$/g, ''))
  if (ipType === 4) {
    const parts = lower.split('.').map(Number)
    if (parts[0] === 10) return true
    if (parts[0] === 127) return true
    if (parts[0] === 0) return true
    if (parts[0] === 169 && parts[1] === 254) return true
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
    if (parts[0] === 192 && parts[1] === 168) return true
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true
  } else if (ipType === 6) {
    const norm = lower.replace(/^\[|\]$/g, '')
    if (norm === '::1' || norm === '::' || norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) {
      return true
    }
  }
  return false
}

export function isSafeGatewayUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl.trim())
    const configured = process.env.CUSTOM_AI_API_URL
    if (configured && rawUrl.trim().replace(/\/$/, '') === configured.trim().replace(/\/$/, '')) {
      return true
    }
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (isPrivateOrLoopbackHost(parsed.hostname)) return false
    return true
  } catch {
    return false
  }
}
