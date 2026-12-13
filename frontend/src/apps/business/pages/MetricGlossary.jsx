import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  PlusCircle,
  CheckCircle2,
  Clock,
  Search,
  Pencil,
  Trash2,
  X,
  Check,
  ShieldCheck,
  Building2,
  Copy,
  Sparkles,
  Loader2
} from 'lucide-react'
import { apiGet, apiPost, buildApiHeaders, buildApiUrl } from '../../../shared/lib/apiClient'

const DEPARTMENTS = ['Executive', 'Finance', 'Sales', 'Marketing', 'Operations', 'Product', 'Customer Success']

const STARTER_DEFINITIONS = [
  {
    metric_name: 'Total Revenue',
    sql_expression: 'SUM(revenue)',
    owner_department: 'Finance',
    description: 'Total gross recognized sales revenue across completed transactions.',
    verified_flag: true
  },
  {
    metric_name: 'Average Order Value (AOV)',
    sql_expression: 'SUM(revenue) / NULLIF(COUNT(DISTINCT order_id), 0)',
    owner_department: 'Sales',
    description: 'Mean revenue generated per distinct customer order.',
    verified_flag: true
  },
  {
    metric_name: 'Gross Margin %',
    sql_expression: '(SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) * 100',
    owner_department: 'Finance',
    description: 'Percentage of revenue retained after direct product cost of goods sold.',
    verified_flag: true
  }
]

const EMPTY_FORM = {
  metric_name: '',
  sql_expression: '',
  owner_department: 'Finance',
  description: '',
  verified_flag: true
}

export default function MetricGlossary() {
  const [metrics, setMetrics] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [statusMsg, setStatusMsg] = useState(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [deptFilter, setDeptFilter] = useState('ALL')
  const [verifiedFilter, setVerifiedFilter] = useState('all') // 'all' | 'verified' | 'draft'

  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [copiedId, setCopiedId] = useState(null)

  const loadMetrics = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await apiGet('/api/business/glossary')
      setMetrics(Array.isArray(res.data?.metrics) ? res.data.metrics : [])
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Unable to load glossary definitions.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadMetrics()
  }, [loadMetrics])

  const openCreate = () => {
    setEditingId(null)
    setForm(EMPTY_FORM)
    setShowForm(true)
    setError(null)
  }

  const openEdit = (m) => {
    setEditingId(m.id)
    setForm({
      metric_name: m.metric_name || '',
      sql_expression: m.sql_expression || '',
      owner_department: m.owner_department || 'Executive',
      description: m.description || '',
      verified_flag: Boolean(m.verified_flag)
    })
    setShowForm(true)
    setError(null)
  }

  const handleSaveMetric = async (e) => {
    e.preventDefault()
    if (!form.metric_name.trim() || !form.sql_expression.trim()) {
      setError('Both Metric Name and Formula Expression are required.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (editingId) {
        const resp = await fetch(buildApiUrl(`/api/business/glossary/${editingId}`), {
          method: 'PATCH',
          headers: buildApiHeaders(),
          body: JSON.stringify(form)
        })
        const data = await resp.json()
        if (!resp.ok) throw new Error(data?.error || 'Update failed')
        setStatusMsg(`Updated "${form.metric_name}"`)
      } else {
        const res = await apiPost('/api/business/glossary', form)
        if (!res.data?.success) throw new Error(res.data?.error || 'Save failed')
        setStatusMsg(`Added "${form.metric_name}" to workspace glossary`)
      }
      setShowForm(false)
      setEditingId(null)
      setForm(EMPTY_FORM)
      await loadMetrics()
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to save metric definition.')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleVerify = async (m) => {
    try {
      const resp = await fetch(buildApiUrl(`/api/business/glossary/${m.id}`), {
        method: 'PATCH',
        headers: buildApiHeaders(),
        body: JSON.stringify({ verified_flag: !m.verified_flag })
      })
      if (!resp.ok) throw new Error('Failed to update verification status')
      await loadMetrics()
    } catch (err) {
      setError(err.message)
    }
  }

  const handleDelete = async (id, name) => {
    try {
      const resp = await fetch(buildApiUrl(`/api/business/glossary/${id}`), {
        method: 'DELETE',
        headers: buildApiHeaders()
      })
      if (!resp.ok) throw new Error('Delete failed')
      setStatusMsg(`Removed "${name}"`)
      await loadMetrics()
    } catch (err) {
      setError(err.message)
    }
  }

  const handleAddStarters = async () => {
    setSaving(true)
    setError(null)
    try {
      const existingNames = new Set(metrics.map((m) => m.metric_name.toLowerCase()))
      for (const item of STARTER_DEFINITIONS) {
        if (!existingNames.has(item.metric_name.toLowerCase())) {
          await apiPost('/api/business/glossary', item)
        }
      }
      setStatusMsg('Added starter canonical KPI formulas.')
      await loadMetrics()
    } catch (err) {
      setError(err.response?.data?.error || err.message)
    } finally {
      setSaving(false)
    }
  }

  const handleCopyExpr = async (id, expr) => {
    try {
      await navigator.clipboard.writeText(expr)
      setCopiedId(id)
      setTimeout(() => setCopiedId(null), 1500)
    } catch {}
  }

  const filteredMetrics = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return metrics.filter((m) => {
      if (deptFilter !== 'ALL' && m.owner_department !== deptFilter) return false
      if (verifiedFilter === 'verified' && !m.verified_flag) return false
      if (verifiedFilter === 'draft' && m.verified_flag) return false
      if (q) {
        const hay = `${m.metric_name} ${m.sql_expression} ${m.description} ${m.owner_department}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [metrics, searchQuery, deptFilter, verifiedFilter])

  const verifiedCount = metrics.filter((m) => m.verified_flag).length
  const deptCount = new Set(metrics.map((m) => m.owner_department || 'Executive')).size

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            Canonical Business KPI Governance
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Metric Glossary</h1>
          <p className="text-sm text-gray-400 mt-1">
            Define official KPI formulas, department owners, and verified definitions so the AI Data Assistant always uses your exact company calculations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {metrics.length === 0 && (
            <button
              type="button"
              onClick={handleAddStarters}
              disabled={saving}
              className="button-secondary px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-primary" /> Load Starter KPIs
            </button>
          )}
          <button
            type="button"
            onClick={openCreate}
            className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
          >
            <PlusCircle className="w-4 h-4" /> New Metric Definition
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card p-4 border border-white/10 bg-dark-900/70">
          <div className="text-[11px] uppercase text-gray-400 font-semibold flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 text-primary" /> Defined Metrics
          </div>
          <div className="text-2xl font-black text-white mt-1">{metrics.length}</div>
        </div>
        <div className="card p-4 border border-emerald-500/30 bg-dark-900/70">
          <div className="text-[11px] uppercase text-gray-400 font-semibold flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" /> Verified Official Formulas
          </div>
          <div className="text-2xl font-black text-emerald-400 mt-1">{verifiedCount}</div>
        </div>
        <div className="card p-4 border border-white/10 bg-dark-900/70">
          <div className="text-[11px] uppercase text-gray-400 font-semibold flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 text-sky-400" /> Owning Departments
          </div>
          <div className="text-2xl font-black text-white mt-1">{deptCount}</div>
        </div>
      </div>

      {statusMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs flex items-center justify-between">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Create / Edit Form */}
      {showForm && (
        <form onSubmit={handleSaveMetric} className="card p-5 border border-primary/40 bg-dark-900/80 space-y-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <h2 className="text-sm font-bold text-white">
              {editingId ? 'Edit Metric Definition' : 'Add Canonical Metric Definition'}
            </h2>
            <button type="button" onClick={() => setShowForm(false)} className="text-gray-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block text-[11px] font-semibold text-gray-300 mb-1">Metric Name *</label>
              <input
                type="text"
                value={form.metric_name}
                onChange={(e) => setForm((p) => ({ ...p, metric_name: e.target.value }))}
                placeholder="e.g. Net Profit Margin"
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-gray-300 mb-1">Owner Department</label>
              <select
                value={form.owner_department}
                onChange={(e) => setForm((p) => ({ ...p, owner_department: e.target.value }))}
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-[11px] font-semibold text-gray-300 mb-1">
                Canonical Calculation Formula *
              </label>
              <input
                type="text"
                value={form.sql_expression}
                onChange={(e) => setForm((p) => ({ ...p, sql_expression: e.target.value }))}
                placeholder="e.g. (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) * 100"
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-[11px] font-semibold text-gray-300 mb-1">Business Description</label>
              <textarea
                rows={2}
                value={form.description}
                onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Explain what this metric measures and when teams should use it."
                className="w-full bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-gray-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.verified_flag}
                onChange={(e) => setForm((p) => ({ ...p, verified_flag: e.target.checked }))}
                className="rounded border-white/20"
              />
              <span>Mark as Verified Official Formula (prioritized by AI Data Assistant)</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-3.5 py-2 rounded-lg bg-dark-800 border border-white/10 text-xs text-gray-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {editingId ? 'Save Changes' : 'Save Metric'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Filter Controls */}
      <div className="card p-4 border border-white/10 bg-dark-900/70 flex flex-wrap items-center gap-3 text-xs">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search metrics, formulas, or descriptions..."
            className="w-full bg-dark-800 border border-white/15 rounded-lg pl-8 pr-3 py-2 text-white"
          />
        </div>

        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
        >
          <option value="ALL">All Departments</option>
          {DEPARTMENTS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>

        <select
          value={verifiedFilter}
          onChange={(e) => setVerifiedFilter(e.target.value)}
          className="bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
        >
          <option value="all">All Statuses</option>
          <option value="verified">Verified Only</option>
          <option value="draft">Draft / Pending</option>
        </select>
      </div>

      {/* Metrics List */}
      {loading ? (
        <div className="card p-8 text-center text-xs text-gray-400 border border-white/10 bg-dark-900/70">
          Loading workspace glossary...
        </div>
      ) : filteredMetrics.length === 0 ? (
        <div className="card p-10 text-center border border-dashed border-white/15 bg-dark-900/60 space-y-3">
          <BookOpen className="w-8 h-8 text-primary mx-auto opacity-80" />
          <div className="text-sm font-bold text-white">No Metric Definitions Yet</div>
          <p className="text-xs text-gray-400 max-w-md mx-auto">
            Add your company&apos;s standard formulas or load starter KPIs so AI answers stay consistent across every department.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredMetrics.map((m) => (
            <div
              key={m.id}
              className={`card p-5 border bg-dark-900/70 space-y-3 ${
                m.verified_flag ? 'border-emerald-500/30' : 'border-white/10'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-white">{m.metric_name}</h3>
                    <span className="px-2 py-0.5 rounded-full bg-dark-800 border border-white/10 text-[10px] font-semibold text-gray-300">
                      {m.owner_department}
                    </span>
                  </div>
                  <p className="text-xs text-gray-400 mt-1">{m.description || 'No description provided.'}</p>
                </div>

                <button
                  type="button"
                  onClick={() => handleToggleVerify(m)}
                  className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase flex items-center gap-1 shrink-0 border ${
                    m.verified_flag
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                  }`}
                >
                  {m.verified_flag ? (
                    <>
                      <CheckCircle2 className="w-3 h-3" /> Verified
                    </>
                  ) : (
                    <>
                      <Clock className="w-3 h-3" /> Draft
                    </>
                  )}
                </button>
              </div>

              <div className="p-2.5 rounded-lg bg-dark-800/70 border border-white/10 flex items-center justify-between gap-2">
                <code className="text-xs font-mono text-emerald-400 break-all">{m.sql_expression}</code>
                <button
                  type="button"
                  onClick={() => handleCopyExpr(m.id, m.sql_expression)}
                  title="Copy formula"
                  className="p-1 text-gray-400 hover:text-white shrink-0"
                >
                  {copiedId === m.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1 border-t border-white/5">
                <button
                  type="button"
                  onClick={() => openEdit(m)}
                  className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-xs text-gray-300 flex items-center gap-1"
                >
                  <Pencil className="w-3 h-3" /> Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(m.id, m.metric_name)}
                  className="px-2.5 py-1 rounded bg-white/5 hover:bg-red-500/15 text-xs text-gray-400 hover:text-red-400 flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" /> Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
