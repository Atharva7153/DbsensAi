import React, { useState, useEffect, useCallback } from 'react'
import {
  Rocket,
  Target,
  Sliders,
  Lightbulb,
  CheckCircle2,
  Plus,
  Trash2,
  RefreshCw,
  Loader2,
  AlertTriangle
} from 'lucide-react'
import { apiGet, apiPost } from '../../../shared/lib/apiClient'
import { businessDelete } from '../utils/businessApi'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import { formatChartValue } from '../components/BusinessChartRenderer'

export default function BusinessStrategy() {
  const { activeSourceId, selectedSourceIds, activeConnectionId } = useBusinessFilters()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // What-If Simulator sliders
  const [levers, setLevers] = useState({
    priceChangePct: 0,
    volumeChangePct: 0,
    cogsChangePct: 0,
    opexChangePct: 0,
    refundReductionPct: 0
  })
  const [simResult, setSimResult] = useState(null)

  // New Goal Form
  const [goalTitle, setGoalTitle] = useState('')
  const [goalRole, setGoalRole] = useState('revenue')
  const [goalTarget, setGoalTarget] = useState('')
  const [savingGoal, setSavingGoal] = useState(false)

  const loadStrategy = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await apiPost('/api/business/strategy/prescriptive', {
        sourceId: activeSourceId || undefined,
        sourceIds: selectedSourceIds,
        connectionId: activeConnectionId || undefined
      })
      setData(res.data)
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to compute prescriptive strategy.')
    } finally {
      setLoading(false)
    }
  }, [activeSourceId, selectedSourceIds, activeConnectionId])

  useEffect(() => {
    loadStrategy()
  }, [loadStrategy])

  const runSimulation = useCallback(
    async (nextLevers) => {
      if (!data?.financialSummary) return
      try {
        const res = await apiPost('/api/business/strategy/what-if', {
          financialSummary: data.financialSummary,
          levers: nextLevers
        })
        setSimResult(res.data)
      } catch {}
    },
    [data?.financialSummary]
  )

  useEffect(() => {
    if (data?.financialSummary) {
      runSimulation(levers)
    }
  }, [data?.financialSummary, levers, runSimulation])

  const handleCreateGoal = async (e) => {
    e.preventDefault()
    if (!goalTitle.trim() || !goalTarget) return
    setSavingGoal(true)
    try {
      await apiPost('/api/business/goals', {
        title: goalTitle.trim(),
        metricRole: goalRole,
        targetValue: Number(goalTarget),
        unit: goalRole.includes('pct') || goalRole === 'health_score' ? 'percent' : 'currency'
      })
      setGoalTitle('')
      setGoalTarget('')
      await loadStrategy()
    } catch (err) {
      setError(err.response?.data?.error || err.message)
    } finally {
      setSavingGoal(false)
    }
  }

  const handleDeleteGoal = async (id) => {
    try {
      await businessDelete(`/api/business/goals/${id}`)
      await loadStrategy()
    } catch {}
  }

  const prescriptive = data?.prescriptive || {}
  const opps = data?.opportunities?.opportunities || []

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            Prescriptive Analytics, What-If &amp; Goals
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Growth &amp; Action Plan</h1>
          <p className="text-sm text-gray-400 mt-1">
            Prioritized recommendations with estimated dollar impact, missed-opportunity detection, profit simulation, and goal tracking.
          </p>
        </div>

        <button
          onClick={loadStrategy}
          disabled={loading}
          className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5 self-start md:self-auto"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Recompute Strategy
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card p-6 h-40 animate-pulse bg-dark-900/70 border border-white/10" />
          ))}
        </div>
      ) : (
        <>
          {/* Executive Strategic Brief */}
          <div className="card p-5 border border-primary/30 bg-primary/10 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                <Rocket className="w-4 h-4" /> Executive Action Summary
              </span>
              <span className="text-xs font-mono font-bold text-emerald-400">
                Total Est. Impact: {formatChartValue(prescriptive.totalEstimatedImpact || 0, 'currency')}
              </span>
            </div>
            <p className="text-sm text-white leading-relaxed">{prescriptive.executiveSummary}</p>
          </div>

          {/* Ranked Prescriptive Action Cards */}
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" /> What Should You Do Next? (Prioritized Actions)
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {(prescriptive.actions || []).map((act) => (
                <div key={act.id} className="card p-5 border border-white/10 bg-dark-900/70 space-y-2.5 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded border ${
                          act.priority === 'High'
                            ? 'bg-red-500/15 text-red-400 border-red-500/30'
                            : 'bg-sky-500/15 text-sky-400 border-sky-500/30'
                        }`}
                      >
                        {act.priority} • {act.area}
                      </span>
                      <span className="text-xs font-mono font-bold text-emerald-400">
                        +{formatChartValue(act.estimatedImpact, 'currency')} ({act.impactType})
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-white">{act.title}</h3>
                    <p className="text-xs text-gray-400">{act.problem}</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-dark-950/60 border border-white/5 text-xs text-gray-200">
                    <strong className="text-primary">Action:</strong> {act.action}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* What-If Profit Simulator & Missed Opportunities */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-primary" /> What-If Profit &amp; Margin Simulator
                </h2>
                <button
                  onClick={() => setLevers({ priceChangePct: 0, volumeChangePct: 0, cogsChangePct: 0, opexChangePct: 0, refundReductionPct: 0 })}
                  className="text-[11px] text-gray-400 hover:text-white underline"
                >
                  Reset Levers
                </button>
              </div>

              <div className="space-y-3 text-xs">
                {[
                  { key: 'priceChangePct', label: 'Price Adjustment (%)', min: -20, max: 30 },
                  { key: 'volumeChangePct', label: 'Sales Volume Change (%)', min: -30, max: 50 },
                  { key: 'cogsChangePct', label: 'Unit / Direct Cost Change (%)', min: -30, max: 30 },
                  { key: 'opexChangePct', label: 'Operating Expense Change (%)', min: -30, max: 30 },
                  { key: 'refundReductionPct', label: 'Refund Reduction (%)', min: 0, max: 100 }
                ].map((sl) => (
                  <div key={sl.key}>
                    <div className="flex justify-between text-gray-300 mb-1">
                      <span>{sl.label}</span>
                      <span className="font-mono font-bold text-white">{levers[sl.key] > 0 ? `+${levers[sl.key]}` : levers[sl.key]}%</span>
                    </div>
                    <input
                      type="range"
                      min={sl.min}
                      max={sl.max}
                      value={levers[sl.key]}
                      onChange={(e) => setLevers((prev) => ({ ...prev, [sl.key]: Number(e.target.value) }))}
                      className="w-full accent-red-600"
                    />
                  </div>
                ))}
              </div>

              {simResult && (
                <div className="grid grid-cols-3 gap-3 pt-2 border-t border-white/10 text-xs">
                  <div className="p-3 rounded-lg bg-dark-950/60">
                    <div className="text-gray-400">Projected Revenue</div>
                    <div className="text-base font-black text-white mt-0.5">
                      {formatChartValue(simResult.projected?.revenue, 'currency')}
                    </div>
                    <div className="text-[11px] text-sky-400">
                      {simResult.deltas?.revenueDelta >= 0 ? '+' : ''}{formatChartValue(simResult.deltas?.revenueDelta, 'currency')}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-dark-950/60">
                    <div className="text-gray-400">Projected Net Profit</div>
                    <div className={`text-base font-black mt-0.5 ${simResult.projected?.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {formatChartValue(simResult.projected?.profit, 'currency')}
                    </div>
                    <div className="text-[11px] text-emerald-400">
                      {simResult.deltas?.profitDelta >= 0 ? '+' : ''}{formatChartValue(simResult.deltas?.profitDelta, 'currency')}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-dark-950/60">
                    <div className="text-gray-400">Projected Margin</div>
                    <div className="text-base font-black text-white mt-0.5">{simResult.projected?.marginPct}%</div>
                    <div className="text-[11px] text-gray-400">Base: {simResult.baseline?.marginPct}%</div>
                  </div>
                </div>
              )}
            </div>

            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Lightbulb className="w-4 h-4 text-amber-400" /> Untapped Growth &amp; Margin Opportunities
                </h2>
                <span className="text-xs font-mono text-amber-400">
                  {formatChartValue(data?.opportunities?.totalEstimatedUpside || 0, 'currency')} upside
                </span>
              </div>

              {opps.length === 0 ? (
                <p className="text-xs text-gray-400 py-8 text-center">No hidden margin or bundle gaps detected yet.</p>
              ) : (
                <div className="space-y-2.5 max-h-96 overflow-y-auto">
                  {opps.map((o) => (
                    <div key={o.id} className="p-3.5 rounded-xl bg-dark-950/60 border border-white/10 space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase text-amber-400">{o.type}</span>
                        <span className="font-mono font-bold text-emerald-400">+{formatChartValue(o.estimatedMonthlyUpside, 'currency')}</span>
                      </div>
                      <div className="font-bold text-white">{o.title}</div>
                      <div className="text-gray-400">{o.evidence}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Business Goals / OKR Tracker */}
          <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Target className="w-4 h-4 text-primary" /> Business Goals &amp; Targets
            </h2>

            <form onSubmit={handleCreateGoal} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <input
                type="text"
                placeholder="Goal title (e.g. Reach $100K Revenue)"
                value={goalTitle}
                onChange={(e) => setGoalTitle(e.target.value)}
                className="bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
              />
              <select
                value={goalRole}
                onChange={(e) => setGoalRole(e.target.value)}
                className="bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
              >
                <option value="revenue">Net Revenue ($)</option>
                <option value="net_profit">Net Profit ($)</option>
                <option value="net_margin_pct">Net Margin (%)</option>
                <option value="expenses">Expense Cap ($ Max)</option>
                <option value="retention_pct">Customer Retention (%)</option>
                <option value="health_score">Financial Health Score</option>
              </select>
              <input
                type="number"
                step="any"
                placeholder="Target value"
                value={goalTarget}
                onChange={(e) => setGoalTarget(e.target.value)}
                className="bg-dark-800 border border-white/15 rounded-lg px-3 py-2 text-white"
              />
              <button
                type="submit"
                disabled={savingGoal}
                className="button-primary px-4 py-2 text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Add Goal
              </button>
            </form>

            {(prescriptive.goals || []).length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {prescriptive.goals.map((g) => (
                  <div key={g.id} className="p-4 rounded-xl bg-dark-950/60 border border-white/10 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">{g.title}</div>
                        <div className="text-[11px] text-gray-400">
                          Current: {g.unit === 'percent' ? `${g.currentValue}%` : formatChartValue(g.currentValue, 'currency')} / Target:{' '}
                          {g.unit === 'percent' ? `${g.targetValue}%` : formatChartValue(g.targetValue, 'currency')}
                        </div>
                      </div>
                      <button onClick={() => handleDeleteGoal(g.id)} className="text-gray-500 hover:text-red-400">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="h-2 bg-dark-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${g.onTrack ? 'bg-emerald-500' : 'bg-amber-500'}`}
                        style={{ width: `${Math.min(100, g.progressPct)}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-mono text-gray-300">{g.progressPct}% attained</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
