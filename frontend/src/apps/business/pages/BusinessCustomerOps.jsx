import React, { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import {
  Users,
  Settings2,
  AlertTriangle,
  RefreshCw,
  Loader2,
  ShoppingBag,
  Clock,
  Package
} from 'lucide-react'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip
} from 'recharts'
import { apiPost } from '../../../shared/lib/apiClient'
import { useBusinessFilters } from '../context/BusinessFilterContext'
import { formatChartValue } from '../components/BusinessChartRenderer'

export default function BusinessCustomerOps() {
  const { activeSourceId, selectedSourceIds, activeConnectionId } = useBusinessFilters()
  const [tab, setTab] = useState('customers') // customers | operations
  const [custData, setCustData] = useState(null)
  const [opsData, setOpsData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const loadData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const payload = {
        sourceId: activeSourceId || undefined,
        sourceIds: selectedSourceIds,
        connectionId: activeConnectionId || undefined
      }
      const [cRes, oRes] = await Promise.all([
        apiPost('/api/business/customers/intelligence', payload),
        apiPost('/api/business/operations/efficiency', payload)
      ])
      setCustData(cRes.data)
      setOpsData(oRes.data)
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to compute customer & operations analytics.')
    } finally {
      setLoading(false)
    }
  }, [activeSourceId, selectedSourceIds, activeConnectionId])

  useEffect(() => {
    loadData()
  }, [loadData])

  const cs = custData?.summary || {}

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            Retention, RFM, Cohorts &amp; Operations
          </span>
          <h1 className="text-3xl font-black text-white mt-1">Customers &amp; Operations Efficiency</h1>
          <p className="text-sm text-gray-400 mt-1">
            Identify your most valuable and at-risk customers, retention cohorts, cross-sell bundles, inventory risks, and workflow bottlenecks.
          </p>
        </div>

        <button
          onClick={loadData}
          disabled={loading}
          className="button-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5 self-start md:self-auto"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh Intelligence
        </button>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => setTab('customers')}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition-all ${
            tab === 'customers' ? 'bg-primary text-white border-primary' : 'bg-dark-900 border-white/10 text-gray-300 hover:text-white'
          }`}
        >
          <Users className="w-4 h-4" /> Customer Intelligence (RFM &amp; Cohorts)
        </button>
        <button
          onClick={() => setTab('operations')}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition-all ${
            tab === 'operations' ? 'bg-primary text-white border-primary' : 'bg-dark-900 border-white/10 text-gray-300 hover:text-white'
          }`}
        >
          <Settings2 className="w-4 h-4" /> Operations &amp; Efficiency
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card p-6 h-32 animate-pulse bg-dark-900/70 border border-white/10" />
          ))}
        </div>
      ) : tab === 'customers' ? (
        !custData?.supported ? (
          <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-3">
            <Users className="w-10 h-10 text-primary mx-auto opacity-80" />
            <h2 className="text-xl font-bold text-white">Customer Columns Not Detected</h2>
            <p className="text-sm text-gray-400">{custData?.reason}</p>
            <Link to="/financial-health" className="button-secondary inline-flex px-4 py-2 text-xs font-bold">
              Map Customer Column
            </Link>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Customer KPIs */}
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="card p-4 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Total Customers</div>
                <div className="text-2xl font-black text-white mt-1">{cs.totalCustomers?.toLocaleString()}</div>
              </div>
              <div className="card p-4 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Retention Rate</div>
                <div className="text-2xl font-black text-emerald-400 mt-1">{cs.retentionRatePct}%</div>
                <div className="text-[11px] text-gray-400">Repeat: {cs.repeatPurchaseRatePct}%</div>
              </div>
              <div className="card p-4 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Estimated Churn</div>
                <div className="text-2xl font-black text-amber-400 mt-1">{cs.churnRatePct}%</div>
              </div>
              <div className="card p-4 border border-white/10 bg-dark-900/70">
                <div className="text-xs text-gray-400">Avg Customer LTV</div>
                <div className="text-2xl font-black text-white mt-1">{formatChartValue(cs.avgClv, 'currency')}</div>
              </div>
              <div className="card p-4 border border-red-500/25 bg-red-500/5">
                <div className="text-xs text-red-300">At-Risk VIPs</div>
                <div className="text-2xl font-black text-red-400 mt-1">{cs.atRiskVipCount}</div>
              </div>
            </div>

            {/* RFM Segments */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">RFM Customer Segments (Revenue Share)</h2>
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={custData.rfmSegments}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey="segment" stroke="#9CA3AF" fontSize={10} />
                      <YAxis stroke="#9CA3AF" fontSize={11} tickFormatter={(v) => formatChartValue(v, 'currency')} />
                      <Tooltip formatter={(v) => formatChartValue(v, 'currency')} contentStyle={{ background: '#111827', border: '1px solid rgba(255,255,255,0.12)' }} />
                      <Bar dataKey="revenue" name="Revenue" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">Segment Summary</h2>
                <div className="overflow-auto max-h-72">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="text-gray-400 border-b border-white/10">
                      <tr>
                        <th className="py-2 pr-3">Segment</th>
                        <th className="py-2 pr-3">Customers</th>
                        <th className="py-2 pr-3">Revenue</th>
                        <th className="py-2">Avg Recency</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(custData.rfmSegments || []).map((s) => (
                        <tr key={s.segment}>
                          <td className="py-2 pr-3 font-semibold text-white">{s.segment}</td>
                          <td className="py-2 pr-3 text-gray-300">{s.customers} ({s.customerSharePct}%)</td>
                          <td className="py-2 pr-3 font-mono text-emerald-400">{formatChartValue(s.revenue, 'currency')}</td>
                          <td className="py-2 text-gray-400">{s.avgRecencyDays}d</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Cohort Retention Matrix */}
            {custData.cohorts?.length > 0 && (
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">Monthly Cohort Retention Matrix (% Active)</h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-center text-xs border-collapse">
                    <thead className="text-gray-400 border-b border-white/10">
                      <tr>
                        <th className="py-2 px-3 text-left">Cohort</th>
                        <th className="py-2 px-3">Size</th>
                        {[0, 1, 2, 3, 4, 5, 6].map((m) => (
                          <th key={m} className="py-2 px-2">M{m}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {custData.cohorts.map((ch) => (
                        <tr key={ch.cohort}>
                          <td className="py-2 px-3 text-left font-mono text-white">{ch.cohort}</td>
                          <td className="py-2 px-3 text-gray-300">{ch.customers}</td>
                          {ch.retentionPcts.map((pct, idx) => (
                            <td key={idx} className="py-1.5 px-2">
                              <span
                                className="inline-block w-full py-1 rounded font-mono text-[11px]"
                                style={{ backgroundColor: `rgba(16, 185, 129, ${Math.max(0.08, pct / 120)})`, color: '#fff' }}
                              >
                                {pct}%
                              </span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* At-Risk VIPs & Market Basket */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">Top Customers &amp; At-Risk VIP Watchlist</h2>
                <div className="overflow-auto max-h-72">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="text-gray-400 border-b border-white/10">
                      <tr>
                        <th className="py-2 pr-3">Customer</th>
                        <th className="py-2 pr-3">Segment</th>
                        <th className="py-2 pr-3">Orders</th>
                        <th className="py-2 pr-3">Last Seen</th>
                        <th className="py-2">Spend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(custData.atRiskVips?.length > 0 ? custData.atRiskVips : custData.topCustomers || []).map((c) => (
                        <tr key={c.customerId}>
                          <td className="py-2 pr-3 font-medium text-white">{c.customerName}</td>
                          <td className="py-2 pr-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${c.churnRisk ? 'bg-red-500/20 text-red-400' : 'bg-white/5 text-gray-300'}`}>
                              {c.segment}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-gray-300">{c.frequency}</td>
                          <td className="py-2 pr-3 text-gray-400">{c.recencyDays}d ago</td>
                          <td className="py-2 font-mono text-emerald-400">{formatChartValue(c.monetary, 'currency')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-primary" /> Product Affinity / Cross-Sell Bundles
                </h2>
                {custData.marketBasket?.length > 0 ? (
                  <div className="space-y-2.5 max-h-72 overflow-y-auto">
                    {custData.marketBasket.map((b, i) => (
                      <div key={i} className="p-3 rounded-lg bg-dark-950/60 border border-white/10 flex items-center justify-between text-xs">
                        <div>
                          <div className="font-bold text-white">{b.itemA} + {b.itemB}</div>
                          <div className="text-[11px] text-gray-400">{b.coOccurrences} shared orders ({b.supportPct}% support)</div>
                        </div>
                        <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-400 font-mono font-bold">
                          {b.lift}× Lift
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-gray-400 py-8 text-center">
                    No multi-item orders detected for product bundle affinity.
                  </p>
                )}
              </div>
            </div>
          </div>
        )
      ) : !opsData?.supported ? (
        <div className="card p-10 text-center border border-white/10 bg-dark-900/70 space-y-3">
          <Settings2 className="w-10 h-10 text-primary mx-auto opacity-80" />
          <h2 className="text-xl font-bold text-white">No Operational Metrics Detected</h2>
          <p className="text-sm text-gray-400">
            Upload tables containing stock/inventory levels, order statuses, fulfillment dates, lead times, defects, or staff/store performance to inspect operational bottlenecks.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Inventory Health */}
          {opsData.inventory?.available && (
            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Package className="w-4 h-4 text-primary" /> Inventory &amp; Supply Chain Health
                </h2>
                <span className="text-xs text-gray-400">
                  Stock Value: <strong className="text-white">{formatChartValue(opsData.inventory.summary.totalStockValue, 'currency')}</strong>
                </span>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div>
                  <h3 className="font-bold text-red-400 mb-2">Stockout / Low-Stock Risks ({opsData.inventory.summary.stockoutRiskCount})</h3>
                  {opsData.inventory.stockoutRisks.map((s, i) => (
                    <div key={i} className="p-2.5 mb-2 rounded-lg bg-red-500/10 border border-red-500/20 flex justify-between">
                      <span className="text-white font-medium">{s.item}</span>
                      <span className="font-mono text-red-300">On hand: {s.stockOnHand} (Reorder: {s.reorderLevel})</span>
                    </div>
                  ))}
                </div>
                <div>
                  <h3 className="font-bold text-amber-400 mb-2">Overstock / Tied Capital ({opsData.inventory.summary.overstockCount})</h3>
                  {opsData.inventory.overstockItems.map((s, i) => (
                    <div key={i} className="p-2.5 mb-2 rounded-lg bg-amber-500/10 border border-amber-500/20 flex justify-between">
                      <span className="text-white font-medium">{s.item}</span>
                      <span className="font-mono text-amber-300">{formatChartValue(s.tiedCapital, 'currency')} tied</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Process Bottlenecks & Cycle Times */}
          {opsData.bottlenecks?.available && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-primary" /> Cycle Time &amp; Process Bottlenecks
                </h2>
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-dark-950/60 border border-white/10">
                    <div className="text-gray-400">Avg Cycle Time</div>
                    <div className="text-lg font-black text-white mt-0.5">{opsData.bottlenecks.summary.avgCycleTimeDays ?? '—'}d</div>
                  </div>
                  <div className="p-3 rounded-lg bg-dark-950/60 border border-white/10">
                    <div className="text-gray-400">P90 Cycle Time</div>
                    <div className="text-lg font-black text-white mt-0.5">{opsData.bottlenecks.summary.p90CycleTimeDays ?? '—'}d</div>
                  </div>
                  <div className="p-3 rounded-lg bg-dark-950/60 border border-white/10">
                    <div className="text-gray-400">SLA Breaches (&gt;7d)</div>
                    <div className="text-lg font-black text-amber-400 mt-0.5">{opsData.bottlenecks.summary.slaBreachPct ?? 0}%</div>
                  </div>
                </div>
                {opsData.bottlenecks.statusBreakdown?.length > 0 && (
                  <div className="space-y-1.5 pt-2">
                    {opsData.bottlenecks.statusBreakdown.map((st) => (
                      <div key={st.status} className="flex items-center justify-between text-xs p-2 rounded bg-dark-950/40">
                        <span className="text-white">{st.status}</span>
                        <span className="font-mono text-gray-300">{st.count} ({st.sharePct}%)</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
                <h2 className="text-sm font-bold text-white">
                  {opsData.productivity?.available ? `Productivity by ${opsData.productivity.dimension}` : 'Supplier Lead-Time Performance'}
                </h2>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={opsData.productivity?.available ? opsData.productivity.leaderboard : opsData.bottlenecks.supplierPerformance}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey={opsData.productivity?.available ? 'entity' : 'supplier'} stroke="#9CA3AF" fontSize={11} />
                      <YAxis stroke="#9CA3AF" fontSize={11} />
                      <Tooltip contentStyle={{ background: '#111827', border: '1px solid rgba(255,255,255,0.12)' }} />
                      <Bar dataKey={opsData.productivity?.available ? 'output' : 'avgLeadTime'} fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}

          {/* Quality / Waste Efficiency */}
          {opsData.qualityEfficiency?.available && (
            <div className="card p-5 border border-white/10 bg-dark-900/70 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">Resource Waste, Defects &amp; Return Efficiency</h2>
                <span className="text-xs font-mono text-amber-400">Overall Rate: {opsData.qualityEfficiency.summary.ratePct}%</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                {opsData.qualityEfficiency.bySegment.slice(0, 6).map((seg) => (
                  <div key={seg.segment} className="p-3 rounded-lg bg-dark-950/60 border border-white/10 flex justify-between items-center">
                    <span className="text-white font-medium">{seg.segment}</span>
                    <span className="font-mono text-amber-400">{seg.ratePct}% ({seg.wasteOrDefects})</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
