/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * Handles async Redis/Celery jobs returned as 202 { job_id, stream_url, status_url }
 * via SSE streaming with automatic HTTP polling fallback.
 */
import { apiGet, buildApiHeaders, buildApiUrl } from './apiClient'

export async function awaitAsyncJob(initialData, { onProgress, pollIntervalMs = 1000, timeoutMs = 600000 } = {}) {
  if (!initialData?.async || !initialData?.job_id) {
    return { async: false, job: null, result: initialData }
  }

  const jobId = initialData.job_id
  const streamPath = initialData.stream_url || `/api/jobs/${encodeURIComponent(jobId)}/stream`
  const statusPath = initialData.status_url || `/api/jobs/${encodeURIComponent(jobId)}`
  const deadline = Date.now() + timeoutMs

  // 1) Try SSE live updates first (using fetch so workspace/auth headers pass cleanly)
  try {
    const streamRes = await fetch(buildApiUrl(streamPath), {
      method: 'GET',
      headers: buildApiHeaders(),
    })

    if (streamRes.ok && streamRes.body) {
      const reader = streamRes.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() || ''

        for (const chunk of parts) {
          const line = chunk.trim()
          if (!line.startsWith('data:')) continue
          let evt = null
          try {
            evt = JSON.parse(line.replace(/^data:\s*/, ''))
          } catch {
            continue
          }
          if (onProgress) onProgress(evt)
          if (evt.status === 'completed') {
            return { async: true, job: evt, result: evt.formatted || evt.result }
          }
          if (evt.status === 'failed') {
            throw new Error(evt.error || 'Background job failed')
          }
        }
      }
    }
  } catch (streamErr) {
    // Only rethrow genuine job failure errors; otherwise fall back to polling
    if (streamErr?.message && !/fetch|network|abort|stream/i.test(streamErr.message)) {
      throw streamErr
    }
  }

  // 2) Deterministic polling fallback if SSE closed early or proxy buffered stream
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollIntervalMs))
    const pollRes = await apiGet(statusPath, { timeout: 15000 })
    const job = pollRes.data || {}
    if (onProgress) onProgress(job)
    if (job.status === 'completed') {
      return { async: true, job, result: job.formatted || job.result }
    }
    if (job.status === 'failed') {
      throw new Error(job.error || 'Background job failed')
    }
  }

  throw new Error(`Background job '${jobId}' timed out while waiting for completion.`)
}
