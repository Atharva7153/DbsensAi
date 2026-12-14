import axios from 'axios'
import { buildApiUrl, buildApiHeaders } from '../../../shared/lib/apiClient'

export async function businessPatch(endpoint, body = {}) {
  return axios.patch(buildApiUrl(endpoint), body, { headers: buildApiHeaders() })
}

export async function businessDelete(endpoint) {
  return axios.delete(buildApiUrl(endpoint), { headers: buildApiHeaders() })
}
