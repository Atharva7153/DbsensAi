import React, { useEffect, useState } from 'react'
import {
  ShoppingBag,
  Store,
  Repeat,
  Stethoscope,
  PieChart,
  Utensils,
  Factory,
  Briefcase,
  Truck,
  SlidersHorizontal,
  Check,
  Loader2,
  RotateCcw,
  Sparkles,
  ChevronDown,
  ChevronUp
} from 'lucide-react'
import { apiGet, apiPost } from '../../../shared/lib/apiClient'

const PACK_ICONS = {
  ecommerce: ShoppingBag,
  retail_pos: Store,
  saas: Repeat,
  clinic: Stethoscope,
  general_pnl: PieChart,
  restaurant: Utensils,
  manufacturing: Factory,
  service_agency: Briefcase,
  wholesale: Truck
}

const FALLBACK_PACKS = [
  {
    id: 'ecommerce',
    name: 'E-Commerce',
    tagline: 'Orders, revenue, AOV & customer mix',
    description: 'Track total sales revenue, order volume, average order value, unique buyers, and category trends.',
    badge: 'Online Store',
    roles: []
  },
  {
    id: 'retail_pos',
    name: 'Retail POS',
    tagline: 'Store sales, units moved, basket & margin',
    description: 'Monitor register sales, unit volume, average basket size, store performance, and top products.',
    badge: 'Storefront & POS',
    roles: []
  },
  {
    id: 'saas',
    name: 'SaaS',
    tagline: 'MRR, ARR, accounts, plans & retention',
    description: 'Analyze recurring revenue (MRR/ARR), active customer accounts, ARPA, and tier breakdown.',
    badge: 'Subscription',
    roles: []
  },
  {
    id: 'clinic',
    name: 'Clinic',
    tagline: 'Visits, patient volume, billing & departments',
    description: 'Review clinic billing, patient appointments, average fee per visit, and department workload.',
    badge: 'Healthcare',
    roles: []
  }
]

export default function KpiPackSelector({
  tableName,
  columns = [],
  sampleRows = [],
  sourceId = null,
  connectionId = null,
  dbConfig = null,
  appliedPack = null,
  onApplyPack,
  onClearPack
}) {
  const [packs, setPacks] = useState(FALLBACK_PACKS)
  const [applyingId, setApplyingId] = useState(null)
  const [showMappings, setShowMappings] = useState(false)
  const [draftMappings, setDraftMappings] = useState({})
  const [error, setError] = useState(null)

  useEffect(() => {
    let mounted = true
    apiGet('/api/business/kpi-packs')
      .then((res) => {
        if (mounted && Array.isArray(res.data?.packs) && res.data.packs.length > 0) {
          setPacks(res.data.packs)
        }
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (appliedPack?.mappings) {
      setDraftMappings(appliedPack.mappings)
    }
  }, [appliedPack])

  const handleApply = async (packId, overrideMappings = null) => {
    if (applyingId) return
    setApplyingId(packId)
    setError(null)
    try {
      const res = await apiPost(
        '/api/business/apply-kpi-pack',
        {
          packId,
          tableName: tableName || undefined,
          columns,
          sampleRows,
          customMappings: overrideMappings || {},
          sourceId: sourceId || undefined,
          connectionId: connectionId || undefined,
          dbConfig: dbConfig || undefined
        },
        { timeout: 30000 }
      )
      if (!res.data?.success) {
        throw new Error(res.data?.error || 'Could not apply dashboard pack.')
      }
      setDraftMappings(res.data.mappings || {})
      onApplyPack?.(res.data)
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Unable to apply KPI pack.')
    } finally {
      setApplyingId(null)
    }
  }

  const activePackId = appliedPack?.pack?.id || null
  const activeRoles = appliedPack?.pack?.roles || packs.find((p) => p.id === activePackId)?.roles || []
  const availableColumns =
    appliedPack?.availableColumns?.length > 0
      ? appliedPack.availableColumns
      : columns.map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean)

  return (
    <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary" /> Quick-Start Business KPI Packs
          </h2>
          <p className="text-xs text-gray-400 mt-0.5">
            Click a template tailored to your business to auto-match your data columns and populate executive KPIs plus 4 ready-to-use charts.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {activePackId && (
            <>
              <button
                type="button"
                onClick={() => setShowMappings((v) => !v)}
                className="button-secondary px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-primary" />
                Adjust Column Mappings
                {showMappings ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMappings(false)
                  onClearPack?.()
                }}
                className="px-3 py-1.5 rounded-lg bg-dark-800 hover:bg-dark-700 border border-white/10 text-xs text-gray-300 flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset Pack
              </button>
            </>
          )}
        </div>
      </div>

      {/* 4 Selectable SMB Template Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {packs.map((pack) => {
          const Icon = PACK_ICONS[pack.id] || ShoppingBag
          const isActive = activePackId === pack.id
          const isBusy = applyingId === pack.id

          return (
            <button
              key={pack.id}
              type="button"
              onClick={() => handleApply(pack.id)}
              disabled={Boolean(applyingId)}
              className={`text-left p-4 rounded-xl border transition-all flex flex-col justify-between gap-2.5 ${
                isActive
                  ? 'bg-primary/15 border-primary shadow-[0_0_20px_rgb(var(--color-primary)/0.15)]'
                  : 'bg-dark-800/50 border-white/10 hover:border-primary/50 hover:bg-dark-800'
              }`}
            >
              <div className="flex items-start justify-between gap-2 w-full">
                <div className="w-8 h-8 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                  {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />}
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    isActive
                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1'
                      : 'bg-white/5 text-gray-400 border border-white/10'
                  }`}
                >
                  {isActive ? (
                    <>
                      <Check className="w-3 h-3" /> Active
                    </>
                  ) : (
                    pack.badge
                  )}
                </span>
              </div>

              <div>
                <div className="text-sm font-bold text-white">{pack.name}</div>
                <div className="text-[11px] font-medium text-primary mt-0.5">{pack.tagline}</div>
                <p className="text-[11px] text-gray-400 mt-1 line-clamp-2">{pack.description}</p>
              </div>
            </button>
          )
        })}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-400">
          {error}
        </div>
      )}

      {/* Editable Column Mappings Panel */}
      {activePackId && showMappings && activeRoles.length > 0 && (
        <div className="p-4 rounded-xl bg-dark-800/60 border border-white/10 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-white">
                Column Mapping for {appliedPack?.pack?.name} ({appliedPack?.tableName})
              </h3>
              <p className="text-[11px] text-gray-400">
                Fine-tune which data field feeds each business metric, then apply updates.
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleApply(activePackId, draftMappings)}
              disabled={Boolean(applyingId)}
              className="button-primary px-3.5 py-1.5 text-xs font-bold flex items-center gap-1.5"
            >
              {applyingId === activePackId && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Apply Updated Mappings
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {activeRoles.map((role) => (
              <div key={role.key}>
                <label className="block text-[11px] font-semibold text-gray-300 mb-1">{role.label}</label>
                <select
                  value={draftMappings[role.key] || ''}
                  onChange={(e) =>
                    setDraftMappings((prev) => ({
                      ...prev,
                      [role.key]: e.target.value
                    }))
                  }
                  className="w-full bg-dark-900 border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
                >
                  <option value="">(Not Mapped)</option>
                  {availableColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
