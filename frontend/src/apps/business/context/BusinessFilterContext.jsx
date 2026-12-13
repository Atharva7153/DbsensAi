import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import { apiGet, apiPost } from '../../../shared/lib/apiClient'

const DEFAULT_FILTERS = {
  tableName: null,
  dateColumn: null,
  preset: 'all',
  startDate: '',
  endDate: '',
  comparisonMode: 'auto',
  dimensions: {}
}

const CONNECTION_STORAGE_KEY = 'dbsense_business_active_connection_id'
const FILTER_STORAGE_KEY = 'dbsense_business_filters'
const SELECTED_SOURCES_KEY = 'dbsense_business_selected_sources'

const BusinessFilterContext = createContext(null)

export function BusinessFilterProvider({ children }) {
  const [filters, setFilters] = useState(() => {
    try {
      const saved = sessionStorage.getItem(FILTER_STORAGE_KEY)
      if (saved) return { ...DEFAULT_FILTERS, ...JSON.parse(saved) }
    } catch {}
    return { ...DEFAULT_FILTERS }
  })

  const [activeConnectionId, setActiveConnectionIdState] = useState(() => {
    try {
      return localStorage.getItem(CONNECTION_STORAGE_KEY) || null
    } catch {
      return null
    }
  })

  const [selectedSourceIds, setSelectedSourceIdsState] = useState(() => {
    try {
      const saved = sessionStorage.getItem(SELECTED_SOURCES_KEY)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (Array.isArray(parsed)) return parsed
      }
    } catch {}
    return []
  })

  const [catalogSources, setCatalogSources] = useState([])
  const [sourceCompatibility, setSourceCompatibility] = useState({ compatible: true, mode: 'single', sharedJoinKeys: [], warning: null })

  useEffect(() => {
    try {
      sessionStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(filters))
    } catch {}
  }, [filters])

  useEffect(() => {
    try {
      sessionStorage.setItem(SELECTED_SOURCES_KEY, JSON.stringify(selectedSourceIds))
    } catch {}
  }, [selectedSourceIds])

  const refreshCatalog = useCallback(async () => {
    try {
      const res = await apiGet('/api/business/catalog')
      const sources = res.data?.sources || []
      setCatalogSources(sources)

      // Auto-select latest active connected source if none valid selected yet
      const connectedIds = new Set(sources.filter((s) => s.connection_status === 'connected').map((s) => s.sourceId))
      setSelectedSourceIdsState((prev) => {
        const stillValid = prev.filter((id) => connectedIds.has(id))
        if (stillValid.length > 0) return stillValid
        const firstConnected = sources.find((s) => s.connection_status === 'connected')
        return firstConnected ? [firstConnected.sourceId] : []
      })
      return sources
    } catch {
      return []
    }
  }, [])

  // Validate compatibility whenever multiple sources are selected
  useEffect(() => {
    if (selectedSourceIds.length <= 1) {
      setSourceCompatibility({ compatible: true, mode: selectedSourceIds.length === 1 ? 'single' : 'none', sharedJoinKeys: [], warning: null })
      return
    }
    let cancelled = false
    apiPost('/api/business/catalog/compatibility', { sourceIds: selectedSourceIds })
      .then((res) => {
        if (!cancelled && res.data) {
          setSourceCompatibility(res.data)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [selectedSourceIds])

  // Load persisted filter preferences + source catalog on mount
  useEffect(() => {
    let cancelled = false
    refreshCatalog()
    apiGet('/api/business/dashboard/preferences')
      .then((res) => {
        if (cancelled) return
        const serverFilters = res.data?.filters
        if (serverFilters && typeof serverFilters === 'object') {
          setFilters((prev) => {
            const isDefault =
              prev.preset === 'all' &&
              !prev.startDate &&
              !prev.endDate &&
              Object.keys(prev.dimensions || {}).length === 0
            return isDefault ? { ...DEFAULT_FILTERS, ...serverFilters } : prev
          })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshCatalog])

  const setActiveConnectionId = useCallback((id) => {
    setActiveConnectionIdState(id || null)
    try {
      if (id) localStorage.setItem(CONNECTION_STORAGE_KEY, id)
      else localStorage.removeItem(CONNECTION_STORAGE_KEY)
    } catch {}
  }, [])

  const setSelectedSourceIds = useCallback((ids) => {
    setSelectedSourceIdsState(Array.isArray(ids) ? ids : [])
  }, [])

  const setSingleActiveSource = useCallback((sourceId) => {
    setSelectedSourceIdsState(sourceId ? [sourceId] : [])
    setFilters((prev) => ({ ...DEFAULT_FILTERS, preset: prev.preset || 'all' }))
  }, [])

  const toggleSelectedSource = useCallback((sourceId) => {
    setSelectedSourceIdsState((prev) =>
      prev.includes(sourceId) ? prev.filter((id) => id !== sourceId) : [...prev, sourceId]
    )
  }, [])

  const updateFilters = useCallback((patch) => {
    setFilters((prev) => ({
      ...prev,
      ...(typeof patch === 'function' ? patch(prev) : patch)
    }))
  }, [])

  const toggleDimensionValue = useCallback((column, value) => {
    setFilters((prev) => {
      const currentDims = { ...(prev.dimensions || {}) }
      const existing = Array.isArray(currentDims[column]) ? [...currentDims[column]] : []
      const idx = existing.indexOf(value)
      if (idx >= 0) existing.splice(idx, 1)
      else existing.push(value)

      if (existing.length === 0) delete currentDims[column]
      else currentDims[column] = existing

      return { ...prev, dimensions: currentDims }
    })
  }, [])

  const setDimensionValues = useCallback((column, values) => {
    setFilters((prev) => {
      const currentDims = { ...(prev.dimensions || {}) }
      if (!Array.isArray(values) || values.length === 0) {
        delete currentDims[column]
      } else {
        currentDims[column] = [...values]
      }
      return { ...prev, dimensions: currentDims }
    })
  }, [])

  const resetFilters = useCallback(() => {
    setFilters({ ...DEFAULT_FILTERS })
  }, [])

  const hasActiveFilters = useMemo(() => {
    const hasDims = Object.values(filters.dimensions || {}).some((arr) => Array.isArray(arr) && arr.length > 0)
    return (
      filters.preset !== 'all' ||
      Boolean(filters.startDate) ||
      Boolean(filters.endDate) ||
      hasDims
    )
  }, [filters])

  const activeSourceId = selectedSourceIds[0] || null

  const value = useMemo(
    () => ({
      filters,
      activeConnectionId,
      setActiveConnectionId,
      selectedSourceIds,
      activeSourceId,
      setSelectedSourceIds,
      setSingleActiveSource,
      toggleSelectedSource,
      catalogSources,
      refreshCatalog,
      sourceCompatibility,
      updateFilters,
      toggleDimensionValue,
      setDimensionValues,
      resetFilters,
      hasActiveFilters
    }),
    [
      filters,
      activeConnectionId,
      setActiveConnectionId,
      selectedSourceIds,
      activeSourceId,
      setSelectedSourceIds,
      setSingleActiveSource,
      toggleSelectedSource,
      catalogSources,
      refreshCatalog,
      sourceCompatibility,
      updateFilters,
      toggleDimensionValue,
      setDimensionValues,
      resetFilters,
      hasActiveFilters
    ]
  )

  return (
    <BusinessFilterContext.Provider value={value}>
      {children}
    </BusinessFilterContext.Provider>
  )
}

export function useBusinessFilters() {
  const ctx = useContext(BusinessFilterContext)
  if (!ctx) {
    throw new Error('useBusinessFilters must be used inside BusinessFilterProvider')
  }
  return ctx
}
