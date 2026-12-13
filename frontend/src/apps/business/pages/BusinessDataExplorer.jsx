import React from 'react'
import { Link } from 'react-router-dom'
import { BarChart3, TrendingUp } from 'lucide-react'
import UnifiedDataExplorer from '../../../shared/components/UnifiedDataExplorer'
import { useBusinessFilters } from '../context/BusinessFilterContext'

export default function BusinessDataExplorer() {
  const { activeSourceId } = useBusinessFilters()

  const headerSlot = (
    <>
      <Link
        to="/business-intel"
        className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
      >
        <BarChart3 className="w-3.5 h-3.5 text-primary" /> Executive Dashboard
      </Link>
      <Link
        to="/analytics"
        className="button-secondary px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
      >
        <TrendingUp className="w-3.5 h-3.5 text-primary" /> Forecasting &amp; EDA
      </Link>
    </>
  )

  return (
    <UnifiedDataExplorer
      mode="business"
      initialSourceId={activeSourceId || ''}
      headerSlot={headerSlot}
    />
  )
}
