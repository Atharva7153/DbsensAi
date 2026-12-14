import React from 'react'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend
} from 'recharts'
import { BarChart3 } from 'lucide-react'

const SERIES_COLORS = ['#E50914', '#38bdf8', '#34d399', '#f59e0b', '#a855f7', '#fb7185', '#22d3ee']

export function formatChartValue(value, valueFormat = 'number', currencySymbol = '$') {
  const num = Number(value)
  if (!Number.isFinite(num)) return String(value ?? '—')
  if (valueFormat === 'currency') {
    const sym = currencySymbol || '$'
    if (Math.abs(num) >= 1_000_000) return `${sym}${(num / 1_000_000).toFixed(2)}M`
    if (Math.abs(num) >= 1_000) return `${sym}${num.toLocaleString('en-US', { maximumFractionDigits: 1 })}`
    return `${sym}${num.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
  }
  if (valueFormat === 'percent') {
    return `${num.toFixed(1)}%`
  }
  if (Math.abs(num) >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`
  return num.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function formatXAxisTick(val) {
  const s = String(val ?? '')
  return s.length > 18 ? `${s.slice(0, 16)}…` : s
}

function CustomTooltip({ active, payload, label, valueFormat, series = [], currencySymbol = '$' }) {
  if (!active || !payload || !payload.length) return null
  return (
    <div className="bg-dark-900 border border-white/15 rounded-lg px-3.5 py-2.5 shadow-xl text-xs">
      <div className="font-bold text-white mb-1.5 border-b border-white/10 pb-1">{String(label ?? '')}</div>
      <div className="space-y-1">
        {payload.map((entry, idx) => {
          const matchedSeries = series.find((s) => s.dataKey === entry.dataKey)
          const itemFormat = matchedSeries?.valueFormat || valueFormat
          return (
            <div key={idx} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-gray-300">
                <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: entry.color }} />
                {entry.name || entry.dataKey}
              </span>
              <span className="font-mono font-semibold text-white">
                {formatChartValue(entry.value, itemFormat, currencySymbol)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function BusinessChartRenderer({
  chart,
  height = 280,
  loading = false,
  error = null
}) {
  if (loading) {
    return (
      <div className="animate-pulse flex flex-col justify-center gap-3 p-4" style={{ height }}>
        <div className="h-4 bg-white/10 rounded w-1/3" />
        <div className="flex-1 bg-white/5 rounded-lg border border-white/5" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-center text-center text-xs text-red-400 p-4 border border-red-500/20 rounded-lg bg-red-500/5" style={{ height }}>
        {error}
      </div>
    )
  }

  const data = Array.isArray(chart?.data) ? chart.data : []
  if (data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center text-center text-gray-500 p-4 border border-white/10 rounded-lg bg-dark-950/40" style={{ height }}>
        <BarChart3 className="w-6 h-6 mb-2 opacity-40" />
        <p className="text-xs">No matching rows for the selected filters or query.</p>
      </div>
    )
  }

  const chartType = String(chart?.type || chart?.chartType || 'bar').toLowerCase()
  const valueFormat = chart?.valueFormat || 'number'
  const currencySymbol = chart?.currencySymbol || '$'

  // Render structured table when visualization type is 'table'
  if (chartType === 'table') {
    const cols = Array.isArray(chart.columns) && chart.columns.length > 0
      ? chart.columns
      : Object.keys(data[0] || {})
    return (
      <div className="overflow-auto max-h-72 border border-white/10 rounded-lg bg-dark-950/30">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="bg-white/5 sticky top-0 text-gray-300 uppercase">
            <tr>
              {cols.map((col) => (
                <th key={col} className="px-3 py-2 border-b border-white/10 font-semibold whitespace-nowrap">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {data.slice(0, 50).map((row, idx) => (
              <tr key={idx} className="hover:bg-white/[0.03]">
                {cols.map((col) => (
                  <td key={col} className="px-3 py-2 text-gray-300 font-mono whitespace-nowrap">
                    {row?.[col] === null || row?.[col] === undefined ? '—' : String(row[col])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  const firstRowKeys = Object.keys(data[0] || {})
  const xKey = chart?.xKey || chart?.xAxis || firstRowKeys[0]
  const rawSeries = Array.isArray(chart?.series) && chart.series.length > 0
    ? chart.series
    : [
        {
          dataKey: chart?.yKey || chart?.yAxis || firstRowKeys.find((k) => k !== xKey) || firstRowKeys[0],
          label: chart?.yAxis || 'Value'
        }
      ]
  const series = rawSeries.filter((s) => s?.dataKey)

  if (chartType === 'pie' || chartType === 'donut') {
    const metricKey = series[0]?.dataKey
    const pieData = data.slice(0, 10).map((row) => ({
      name: String(row?.[xKey] ?? 'Unknown'),
      value: Math.max(0, Number(row?.[metricKey]) || 0)
    }))

    return (
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={pieData}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius={52}
              outerRadius={Math.max(78, Math.floor(height * 0.34))}
              paddingAngle={3}
            >
              {pieData.map((_, idx) => (
                <Cell key={idx} fill={SERIES_COLORS[idx % SERIES_COLORS.length]} />
              ))}
            </Pie>
            <Tooltip content={<CustomTooltip valueFormat={valueFormat} series={series} currencySymbol={currencySymbol} />} />
            <Legend wrapperStyle={{ fontSize: '11px', color: '#D1D5DB' }} />
          </PieChart>
        </ResponsiveContainer>
      </div>
    )
  }

  if (chartType === 'line') {
    return (
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 14, left: 4, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
            <XAxis dataKey={xKey} stroke="#9CA3AF" fontSize={11} tickLine={false} tickFormatter={formatXAxisTick} />
            <YAxis
              stroke="#9CA3AF"
              fontSize={11}
              tickLine={false}
              tickFormatter={(v) => formatChartValue(v, valueFormat, currencySymbol)}
            />
            <Tooltip content={<CustomTooltip valueFormat={valueFormat} series={series} currencySymbol={currencySymbol} />} />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
            {series.map((s, idx) => (
              <Line
                key={s.dataKey}
                type="monotone"
                dataKey={s.dataKey}
                name={s.label || s.dataKey}
                stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                strokeWidth={2.5}
                dot={{ r: 3 }}
                activeDot={{ r: 5 }}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    )
  }

  if (chartType === 'area') {
    return (
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 14, left: 4, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
            <XAxis dataKey={xKey} stroke="#9CA3AF" fontSize={11} tickLine={false} tickFormatter={formatXAxisTick} />
            <YAxis
              stroke="#9CA3AF"
              fontSize={11}
              tickLine={false}
              tickFormatter={(v) => formatChartValue(v, valueFormat, currencySymbol)}
            />
            <Tooltip content={<CustomTooltip valueFormat={valueFormat} series={series} currencySymbol={currencySymbol} />} />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
            {series.map((s, idx) => {
              const color = SERIES_COLORS[idx % SERIES_COLORS.length]
              return (
                <Area
                  key={s.dataKey}
                  type="monotone"
                  dataKey={s.dataKey}
                  name={s.label || s.dataKey}
                  stroke={color}
                  fill={color}
                  fillOpacity={0.22}
                />
              )
            })}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    )
  }

  // Default: BarChart (single or grouped multi-series)
  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 14, left: 4, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
          <XAxis dataKey={xKey} stroke="#9CA3AF" fontSize={11} tickLine={false} tickFormatter={formatXAxisTick} />
          <YAxis
            stroke="#9CA3AF"
            fontSize={11}
            tickLine={false}
            tickFormatter={(v) => formatChartValue(v, valueFormat, currencySymbol)}
          />
          <Tooltip content={<CustomTooltip valueFormat={valueFormat} series={series} currencySymbol={currencySymbol} />} />
          {series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
          {series.map((s, idx) => (
            <Bar
              key={s.dataKey}
              dataKey={s.dataKey}
              name={s.label || s.dataKey}
              fill={SERIES_COLORS[idx % SERIES_COLORS.length]}
              radius={[4, 4, 0, 0]}
              maxBarSize={48}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
