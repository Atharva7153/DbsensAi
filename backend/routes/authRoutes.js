/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import express from 'express'
import crypto from 'crypto'
import {
  authDbGet,
  authDbRun,
  hashPassword,
  verifyPassword,
  signToken,
  requireAuth,
  requireRole
} from '../lib/security.js'

const router = express.Router()

router.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, role } = req.body || {}
    if (!email || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'Valid email and password (min 6 chars) required.' })
    }
    const normEmail = String(email).trim().toLowerCase()
    const existing = await authDbGet('SELECT id FROM users WHERE email = ?', [normEmail])
    if (existing) {
      return res.status(409).json({ error: 'Email already registered.' })
    }

    const userId = `usr_${crypto.randomBytes(6).toString('hex')}`
    const workspaceId = `ws_${crypto.randomBytes(8).toString('hex')}`
    const assignedRole = role === 'viewer' ? 'viewer' : 'analyst'
    const passwordHash = hashPassword(password)
    const createdAt = new Date().toISOString()

    await authDbRun(
      'INSERT INTO users (id, email, password_hash, role, workspace_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, normEmail, passwordHash, assignedRole, workspaceId, createdAt]
    )

    const token = signToken({ userId, email: normEmail, role: assignedRole, workspaceId })
    return res.status(201).json({
      success: true,
      token,
      user: { id: userId, email: normEmail, role: assignedRole, workspaceId }
    })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Registration failed' })
  }
})

router.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {}
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password required.' })
    }
    const normEmail = String(email).trim().toLowerCase()
    const user = await authDbGet('SELECT * FROM users WHERE email = ?', [normEmail])
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials.' })
    }

    const token = signToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      workspaceId: user.workspace_id
    })
    return res.json({
      success: true,
      token,
      user: { id: user.id, email: user.email, role: user.role, workspaceId: user.workspace_id }
    })
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Login failed' })
  }
})

router.get('/api/auth/me', requireAuth, (req, res) => {
  return res.json({ success: true, user: req.user })
})

router.get('/api/auth/admin-check', requireRole('admin'), (req, res) => {
  return res.json({ success: true, role: req.user.role })
})

export default router
