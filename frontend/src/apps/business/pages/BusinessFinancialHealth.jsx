import React, { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  SlidersHorizontal,
  Database,
  Loader2,
  Check,
  X
} from 'lucide-react'
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend
} from 'recharts'
import { apiGet, apiPost } from '../../../shared/lib/apiClient'
import { businessPatch } from '../utils/businessApi'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import { formatChartValue } from '../components/BusinessChartRenderer'

export default function BusinessFinancialHealth() {
  const { activeSourceId, selectedSourceIds, activeConnectionId, catalogSources } = useBusinessFilters()

  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Semantic Column Mapper state
  const [showSemantic, setShowSemantic] = useState(false)
  const [semanticData, setSemanticData] = useState(null)
  const [rolesCatalog, setRolesCatalog] = useState([])
  const [draftOverrides, setDraftOverrides] = useState({})
  const [savingSemantic, setSavingSemantic] = useState(false)

  const loadFinancialHealth = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await apiPost('/api/business/financial/health', {
        sourceId: activeSourceId || undefined,
        sourceIds: selectedSourceIds,
        connectionId: activeConnectionId || undefined
      })
      setReport(res.data)
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to compute financial health.')
    } finally {
      setLoading(false)
    }
  }, [activeSourceId, selectedSourceIds, activeConnectionId])

  const loadSemanticModel = useCallback(async () => {
    try {
      const [rolesRes, modelRes] = await Promise.all([
        apiGet('/api/business/semantic-model/roles'),
        apiPost('/api/business/semantic-model', {
          sourceId: activeSourceId || undefined,
          sourceIds: selectedSourceIds,
          connectionId: activeConnectionId || undefined
        })
      ])
      setRolesCatalog(rolesRes.data?.roles || [])
      setSemanticData(modelRes.data?.semanticModel || null)
      setDraftOverrides({})
    } catch {}
  }, [activeSourceId, selectedSourceIds, activeConnectionId])

  useEffect(() => {
    loadFinancialHealth()
  }, [loadFinancialHealth])

  const handleOpenSemantic = () => {
    setShowSemantic((prev) => {
      if (!prev && !semanticData) loadSemanticModel()
      return !prev
    })
  }

  const handleSaveSemantic = async () => {
    if (!semanticData) return
    setSavingSemantic(true)
    try {
      await businessPatch('/api/business/semantic-model', {
        sourceId: semanticData.sourceId || activeSourceId || 'workspace_default',
        sourceIds: selectedSourceIds,
        connectionId: activeConnectionId || undefined,
        tableOverrides: draftOverrides
      })
      setShowSemantic(false)
      await loadFinancialHealth()
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to save semantic mapping.')
    } finally {
      setSavingSemantic(false)
    }
  }

  const activeSourceObj = catalogSources.find((s) => s.sourceId === activeSourceId)
  const s = report?.summary || {}
  const gradeTone =
    report?.financialHealthScore >= 80
      ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/15'
      : report?.financialHealthScore >= 60
      ? 'text-sky-400 border-sky-500/30 bg-sky-500/15'
      : report?.financialHealthScore >= 40
      ? 'text-amber-400 border-amber-500/30 bg-amber-500/15'
      : 'text-red-400 border-red-500/30 bg-red-500/15'

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            P&amp;L, Expenses &amp; Loss Detection
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Financial Health &amp; Profitability</h1>
          <p className="text-sm text-gray-400 mt-1">
            Unified profit-and-loss breakdown, cost drivers, and margin/refund loss detection across connected sheets and tables.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeSourceObj && (
            <span className="text-xs px-3 py-1.5 rounded-lg bg-dark-900 border border-white/10 text-gray-300 flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-primary" />
              {activeSourceObj.sourceName}
            </span>
          )}
          <button
            type="button"
            onClick={handleOpenSemantic}
            className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-primary" /> Map Revenue / Cost Columns
          </button>
          <button
            type="button"
            onClick={loadFinancialHealth}
            disabled={loading}
            className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh P&amp;L
          </button>
        </div>
      </div>

      {/* Semantic Column Mapper Drawer */}
      {showSemantic && semanticData && (
        <div className="card p-5 border border-primary/30 bg-dark-900/80 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-white">Semantic Financial &amp; Entity Column Mapping</h2>
              <p className="text-xs text-gray-400">
                Adjust how DBSense maps your columns (Revenue, COGS, Expenses, Profit, Customer, Product) across tables.
              </p>
            </div>
            <button onClick={() => setShowSemantic(false)} className="text-gray-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-4 max-h-96 overflow-y-auto pr-1">
            {Object.values(semanticData.tables || {}).map((tbl) => (
              <div key={tbl.tableName} className="p-3.5 rounded-xl bg-dark-950/60 border border-white/10 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">{tbl.tableName}</span>
                  <span className="px-2 py-0.5 rounded bg-white/5 text-gray-300 uppercase text-[10px]">
                    Domain: {tbl.domain} ({tbl.rowCount} rows)
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                  {rolesCatalog.slice(0, 12).map((role) => {
                    const currentVal =
                      draftOverrides[tbl.tableName]?.roles?.[role.key] !== undefined
                        ? draftOverrides[tbl.tableName].roles[role.key]
                        : tbl.roles?.[role.key] || ''
                    return (
                      <div key={role.key}>
                        <label className="block text-[10px] text-gray-400 mb-1">{role.label}</label>
                        <select
                          value={currentVal}
                          onChange={(e) => {
                            const val = e.target.value
                            setDraftOverrides((prev) => ({
                              ...prev,
                              [tbl.tableName]: {
                                ...(prev[tbl.tableName] || {}),
                                roles: { ...((prev[tbl.tableName] || {}).roles || {}), [role.key]: val }
                              }
                            }))
                          }}
                          className="w-full bg-dark-900 border border-white/15 rounded-lg px-2 py-1.5 text-xs text-white"
                        >
                          <option value="">(Unmapped)</option>
                          {(tbl.columns || []).map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <button onClick={() => setShowSemantic(false)} className="button-secondary px-3 py-1.5 text-xs">Cancel</button>
            <button
              onClick={handleSaveSemantic}
              disabled={savingSemantic}
              className="button-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1.5"
            >
              {savingSemantic ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Save &amp; Recalculate
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="card p-6 h-32 animate-pulse bg-dark-900/70 border border-white/10" />
          ))}
        </div>
      ) : !report?.supported ? (
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-3">
          <DollarSign className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-xl font-bold text-white">No Financial Data Detected</h2>
          <p className="text-sm text-gray-400">{report?.reason || 'Connect a spreadsheet or database with sales/revenue or expense records.'}</p>
          <Link to="/" className="button-primary inline-flex px-5 py-2 text-xs font-bold">Manage Data Sources</Link>
        </div>
      ) : (
        <>
          {/* Health Score + Core P&L Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
            <div className="card p-5 border border-white/10 bg-dark-900/75 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-primary" /> Financial Health
                </span>
                <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${gradeTone}`}>
                  {report.healthGrade}
                </span>
              </div>
              <div className="text-4xl font-black text-white">
                {report.financialHealthScore}
                <span className="text-sm font-normal text-gray-400"> / 100</span>
              </div>
              <div className="space-y-1.5 text-[11px] text-gray-300 pt-1">
                {Object.entries(report.scoreBreakdown || {}).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-2">
                    <span className="capitalize text-gray-400">{k.replace(/([A-Z])/g, ' $1')}</span>
                    <span className="font-mono font-semibold">{v}%</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-3 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="card p-5 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Net Revenue</div>
                <div className="text-2xl font-black text-white mt-1">{formatChartValue(s.netRevenue, 'currency')}</div>
                <div className="text-xs mt-2 flex items-center gap-1">
                  {s.revenueGrowthPct !== null ? (
                    <span className={s.revenueGrowthPct >= 0 ? 'text-emerald-400 flex items-center gap-1' : 'text-red-400 flex items-center gap-1'}>
                      {s.revenueGrowthPct >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                      {s.revenueGrowthPct >= 0 ? '+' : ''}{s.revenueGrowthPct}% MoM
                    </span>
                  ) : (
                    <span className="text-gray-500">Gross: {formatChartValue(s.grossRevenue, 'currency')}</span>
                  )}
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Total Costs &amp; Expenses</div>
                <div className="text-2xl font-black text-white mt-1">{formatChartValue(s.totalExpenses, 'currency')}</div>
                <div className="text-xs mt-2 text-gray-400">
                  {s.expenseRatioPct}% of revenue
                  {s.expenseGrowthPct !== null && (
                    <span className={`ml-2 ${s.expenseGrowthPct > (s.revenueGrowthPct ?? 0) ? 'text-amber-400' : 'text-emerald-400'}`}>
                      ({s.expenseGrowthPct >= 0 ? '+' : ''}{s.expenseGrowthPct}% MoM)
                    </span>
                  )}
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Actual Net Profit</div>
                <div className={`text-2xl font-black mt-1 ${s.netProfit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {formatChartValue(s.netProfit, 'currency')}
                </div>
                <div className="text-xs mt-2 text-gray-300">
                  Net Margin: <span className="font-bold">{s.netMarginPct}%</span>
                  <span className="text-gray-500 ml-2">• Gross: {s.grossMarginPct}%</span>
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Discounts Given</div>
                <div className="text-xl font-black text-white mt-1">{formatChartValue(s.totalDiscounts, 'currency')}</div>
                <div className="text-[11px] text-gray-400 mt-1">Promotional markdowns</div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Refunds &amp; Returns</div>
                <div className="text-xl font-black text-amber-400 mt-1">{formatChartValue(s.totalRefunds, 'currency')}</div>
                <div className="text-[11px] text-gray-400 mt-1">Direct revenue leakage</div>
              </div>

              <div className="card p-5 border border-red-500/20 bg-red-500/5">
                <div className="text-xs text-red-300">Total Loss Exposure</div>
                <div className="text-xl font-black text-red-400 mt-1">
                  {formatChartValue(report.lossDetection?.totalLossExposure || 0, 'currency')}
                </div>
                <div className="text-[11px] text-gray-400 mt-1">
                  {report.lossDetection?.lossMakingItems?.length || 0} negative-margin item(s)
                </div>
              </div>
            </div>
          </div>

          {/* P&L Trend & Biggest Expenses */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
              <h2 className="text-sm font-bold text-white">Monthly P&amp;L Trajectory (Revenue, Costs &amp; Net Profit)</h2>
              {report.pnlTimeline?.length > 0 ? (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={report.pnlTimeline}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey="period" stroke="#9CA3AF" fontSize={11} />
                      <YAxis stroke="#9CA3AF" fontSize={11} tickFormatter={(v) => formatChartValue(v, 'currency')} />
                      <Tooltip formatter={(v) => formatChartValue(v, 'currency')} contentStyle={{ background: '#111827', border: '1px solid rgba(255,255,255,0.12)' }} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Bar dataKey="revenue" name="Net Revenue" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="totalCosts" name="Total Costs" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                      <Line type="monotone" dataKey="netProfit" name="Net Profit" stroke="#10b981" strokeWidth={2.5} dot={{ r: 3 }} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-xs text-gray-400 py-10 text-center">No chronological date column found for monthly P&amp;L chart.</p>
              )}
            </div>

            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
              <h2 className="text-sm font-bold text-white">Where Money Is Going (Biggest Expenses)</h2>
              {report.biggestExpenses?.length > 0 ? (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={report.biggestExpenses.slice(0, 8)} layout="vertical" margin={{ left: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis type="number" stroke="#9CA3AF" fontSize={11} tickFormatter={(v) => formatChartValue(v, 'currency')} />
                      <YAxis type="category" dataKey="category" stroke="#9CA3AF" fontSize={11} width={110} />
                      <Tooltip formatter={(v) => formatChartValue(v, 'currency')} contentStyle={{ background: '#111827', border: '1px solid rgba(255,255,255,0.12)' }} />
                      <Bar dataKey="amount" name="Expense / Cost" fill="#E50914" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-xs text-gray-400 py-10 text-center">No separate cost/expense categories detected. Map an expense/COGS column above to view breakdown.</p>
              )}
            </div>
          </div>

          {/* Most Profitable vs Loss Detection */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
              <h2 className="text-sm font-bold text-white">Most Profitable Products / Services</h2>
              <div className="overflow-auto max-h-72">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="text-gray-400 border-b border-white/10">
                    <tr>
                      <th className="py-2 pr-3">Item</th>
                      <th className="py-2 pr-3">Revenue</th>
                      <th className="py-2 pr-3">Profit</th>
                      <th className="py-2">Margin %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {(report.mostProfitable || []).map((it) => (
                      <tr key={it.name}>
                        <td className="py-2 pr-3 text-white font-medium">{it.name}</td>
                        <td className="py-2 pr-3 font-mono text-gray-300">{formatChartValue(it.revenue, 'currency')}</td>
                        <td className={`py-2 pr-3 font-mono font-semibold ${it.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {formatChartValue(it.profit, 'currency')}
                        </td>
                        <td className="py-2 font-mono text-gray-300">{it.marginPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card p-5 border border-red-500/20 bg-dark-900/70 space-y-3">
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-400" /> Loss &amp; Leakage Detection
              </h2>
              {(report.lossDetection?.lossMakingItems?.length || 0) === 0 &&
              (report.lossDetection?.highRefundItems?.length || 0) === 0 &&
              (report.lossDetection?.duplicateExpenseAlerts?.length || 0) === 0 ? (
                <p className="text-xs text-emerald-400 py-6">
                  No negative-margin items, extreme refund clusters (&ge;10%), or duplicate vendor bills detected.
                </p>
              ) : (
                <div className="space-y-2.5 max-h-72 overflow-y-auto text-xs">
                  {(report.lossDetection?.lossMakingItems || []).map((it) => (
                    <div key={`loss_${it.name}`} className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">Negative Margin: {it.name}</div>
                        <div className="text-[11px] text-gray-300">Revenue {formatChartValue(it.revenue, 'currency')} vs Cost {formatChartValue(it.cost, 'currency')}</div>
                      </div>
                      <span className="font-mono font-bold text-red-400">{formatChartValue(it.profit, 'currency')}</span>
                    </div>
                  ))}
                  {(report.lossDetection?.highRefundItems || []).map((it) => (
                    <div key={`ref_${it.name}`} className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">High Refund Rate: {it.name}</div>
                        <div className="text-[11px] text-gray-300">{it.refundRatePct}% refund rate eroding sales</div>
                      </div>
                      <span className="font-mono font-bold text-amber-400">-{formatChartValue(it.refunds, 'currency')}</span>
                    </div>
                  ))}
                  {(report.lossDetection?.duplicateExpenseAlerts || []).map((d, idx) => (
                    <div key={`dup_${idx}`} className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">{d.type}: {d.entity}</div>
                        <div className="text-[11px] text-gray-300">Date: {d.period}</div>
                      </div>
                      <span className="font-mono font-bold text-red-400">{formatChartValue(d.lossAmount, 'currency')}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
