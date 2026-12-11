/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import axios from 'axios'

const WORKSPACE_KEY = 'dbsense.workspaceId'
const AUTH_TOKEN_KEY = 'dbsense.authToken'

export function getWorkspaceId() {
  try {
    let id = localStorage.getItem(WORKSPACE_KEY)
    if (!id) {
      id = `ws_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`
      localStorage.setItem(WORKSPACE_KEY, id)
    }
    return id
  } catch {
    return 'default'
  }
}

/** Generate a fresh workspace ID before uploading a new dataset so old state never leaks. */
export function rotateWorkspaceId() {
  try {
    const id = `ws_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`
    localStorage.setItem(WORKSPACE_KEY, id)
    return id
  } catch {
    return 'default'
  }
}

export function setAuthToken(token) {
  try {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token)
    else localStorage.removeItem(AUTH_TOKEN_KEY)
  } catch {}
}

export function getAuthToken() {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY) || null
  } catch {
    return null
  }
}

const getCustomAiGatewayUrl = () => {
  try {
    return localStorage.getItem('aiGatewayUrl') || null
  } catch {
    return null
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

export function buildApiUrl(endpoint) {
  return API_BASE_URL ? `${API_BASE_URL}${endpoint}` : endpoint
}

export function buildApiHeaders(extraHeaders = {}) {
  const headers = {
    'x-workspace-id': getWorkspaceId(),
    ...extraHeaders
  }
  const token = getAuthToken()
  if (token) headers['Authorization'] = `Bearer ${token}`
  const customAiUrl = getCustomAiGatewayUrl()
  if (customAiUrl) headers['x-ai-gateway-url'] = customAiUrl
  return headers
}

function isValidApiResponse(response) {
  if (!response) return false
  if (
    response.status >= 400 &&
    typeof response.data === 'string' &&
    response.data.trim().toLowerCase().startsWith('<html')
  ) {
    return false
  }
  if (
    response.status >= 500 &&
    response.headers &&
    response.headers['content-type'] &&
    response.headers['content-type'].includes('application/json')
  ) {
    return true
  }
  return response.status < 500
}

export async function apiPost(endpoint, body, config = {}) {
  const mergedConfig = {
    ...config,
    headers: buildApiHeaders(config.headers || {})
  }

  let lastError = null
  const primaryUrl = buildApiUrl(endpoint)
  try {
    const response = await axios.post(primaryUrl, body, mergedConfig)
    if (isValidApiResponse(response)) return response
  } catch (err) {
    lastError = err
    if (isValidApiResponse(err.response)) return err.response
  }

  // Single local backend fallback on port 5001 when running frontend standalone without proxy
  if (!API_BASE_URL && window.location.port !== '5001') {
    try {
      const response = await axios.post(`http://localhost:5001${endpoint}`, body, mergedConfig)
      if (isValidApiResponse(response)) return response
    } catch (err) {
      lastError = err
      if (isValidApiResponse(err.response)) return err.response
    }
  }

  throw lastError || new Error('Failed to connect to DBSense backend server.')
}

export async function apiGet(endpoint, config = {}) {
  const mergedConfig = {
    ...config,
    headers: buildApiHeaders(config.headers || {})
  }

  let lastError = null
  const primaryUrl = buildApiUrl(endpoint)
  try {
    const response = await axios.get(primaryUrl, mergedConfig)
    if (isValidApiResponse(response)) return response
  } catch (err) {
    lastError = err
    if (isValidApiResponse(err.response)) return err.response
  }

  if (!API_BASE_URL && window.location.port !== '5001') {
    try {
      const response = await axios.get(`http://localhost:5001${endpoint}`, mergedConfig)
      if (isValidApiResponse(response)) return response
    } catch (err) {
      lastError = err
      if (isValidApiResponse(err.response)) return err.response
    }
  }

  throw lastError || new Error('Failed to connect to DBSense backend server.')
}
