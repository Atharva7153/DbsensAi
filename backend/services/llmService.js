/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import Groq from 'groq-sdk'
import OpenAI from 'openai'
import { getWorkspaceId, isSafeGatewayUrl } from '../lib/security.js'

const PREFERRED_GROQ_MODELS = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'llama-3.1-8b-instant'
]

let cachedGroqModel = null

async function discoverAvailableGroqModel(groqClient, excludeSet = new Set()) {
  if (cachedGroqModel && !excludeSet.has(cachedGroqModel)) {
    return cachedGroqModel
  }
  try {
    const list = await groqClient.models.list()
    const ids = (list?.data || []).map(m => m.id).filter(Boolean)
    const chatIds = ids.filter(id =>
      !/whisper|guard|orpheus|tts|embed/i.test(id) && !excludeSet.has(id)
    )
    for (const pref of PREFERRED_GROQ_MODELS) {
      if (chatIds.includes(pref)) {
        cachedGroqModel = pref
        return pref
      }
    }
    if (chatIds.length > 0) {
      cachedGroqModel = chatIds[0]
      return chatIds[0]
    }
  } catch (err) {
    console.warn('Groq model discovery failed:', err.message)
  }
  return PREFERRED_GROQ_MODELS.find(m => !excludeSet.has(m)) || 'openai/gpt-oss-20b'
}

export const getAiForwardHeaders = (req) => {
  const headers = {}
  const candidateUrl = req?.headers?.['x-ai-gateway-url']
  if (candidateUrl && isSafeGatewayUrl(candidateUrl)) {
    headers['x-ai-gateway-url'] = candidateUrl
  }
  headers['x-workspace-id'] = getWorkspaceId(req)
  if (Object.keys(headers).length > 0) {
    return { headers }
  }
  return {}
}

const getGroqApiKey = (req) => {
  return (
    req?.headers?.['x-groq-api-key'] ||
    process.env.GROQ_API_KEY ||
    ''
  )
}

export const getLLMClient = (req) => {
  if (process.env.USE_LOCAL_LLM === 'true') {
    const defaultGatewayUrl = process.env.CUSTOM_AI_API_URL || 'http://127.0.0.1:11434/v1'
    let gatewayUrl = defaultGatewayUrl
    let apiKey = process.env.CUSTOM_AI_API_KEY || 'ollama'

    const userUrl = req?.headers?.['x-ai-gateway-url']
    if (userUrl && isSafeGatewayUrl(userUrl)) {
      gatewayUrl = userUrl.trim()
      if (gatewayUrl.replace(/\/$/, '') !== defaultGatewayUrl.replace(/\/$/, '')) {
        apiKey = 'external-gateway'
      }
    }

    const openai = new OpenAI({ baseURL: gatewayUrl, apiKey })
    const localModel = process.env.LOCAL_LLM_MODEL || 'qwen3:8b'

    return {
      provider: 'OLLAMA',
      modelName: localModel,
      chat: {
        completions: {
          create: async (params) => {
            const start = Date.now()
            const newParams = { ...params, model: localModel }
            try {
              const result = await openai.chat.completions.create(newParams)
              if (result?.choices?.[0]?.message?.content) {
                result.choices[0].message.content = result.choices[0].message.content.replace(/<think>[\s\S]*?<\/think>\s*/g, '')
              }
              const latency = Date.now() - start
              console.log(`\n[AI PROVIDER] OLLAMA\n[MODEL] ${localModel}\n[STATUS] SUCCESS\n[LATENCY] ${latency} ms\n`)
              return result
            } catch (e) {
              const latency = Date.now() - start
              console.log(`\n[AI PROVIDER] OLLAMA\n[STATUS] ERROR (${e.message})\n[LATENCY] ${latency} ms\n`)
              throw e
            }
          }
        }
      }
    }
  }

  const apiKey = getGroqApiKey(req)
  const groq = new Groq({ apiKey })

  return {
    provider: 'GROQ',
    modelName: process.env.GROQ_MODEL || cachedGroqModel || 'llama-3.3-70b-versatile',
    chat: {
      completions: {
        create: async (params) => {
          const start = Date.now()
          const tried = new Set()
          let targetModel = process.env.GROQ_MODEL || cachedGroqModel || params.model || 'llama-3.3-70b-versatile'

          for (let attempt = 0; attempt < 3; attempt++) {
            tried.add(targetModel)
            const safeParams = {
              ...params,
              model: targetModel,
              max_tokens: Math.min(params.max_tokens || 1200, 1200)
            }

            try {
              const result = await groq.chat.completions.create(safeParams)
              if (result?.choices?.[0]?.message?.content) {
                result.choices[0].message.content = result.choices[0].message.content.replace(/<think>[\s\S]*?<\/think>\s*/g, '')
              }
              cachedGroqModel = targetModel
              const latency = Date.now() - start
              console.log(`\n[AI PROVIDER] GROQ\n[MODEL] ${targetModel}\n[STATUS] SUCCESS\n[LATENCY] ${latency} ms\n`)
              return result
            } catch (e) {
              const msg = e.message || ''
              const isModelMissing = e.status === 404 || msg.includes('model_not_found') || msg.includes('404')
              const isRateLimit = e.status === 429 || msg.includes('429')
              if (isModelMissing || isRateLimit) {
                if (cachedGroqModel === targetModel) cachedGroqModel = null
                targetModel = await discoverAvailableGroqModel(groq, tried)
                if (!tried.has(targetModel)) continue
              }
              const latency = Date.now() - start
              console.log(`\n[AI PROVIDER] GROQ\n[MODEL] ${safeParams.model}\n[STATUS] ERROR (${msg})\n[LATENCY] ${latency} ms\n`)
              throw e
            }
          }
        }
      }
    }
  }
}
