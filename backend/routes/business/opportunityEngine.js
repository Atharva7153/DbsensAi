function round2(v) {
  return Number((Number(v) || 0).toFixed(2))
}

function median(arr) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid]
}

/**
 * Detect concrete growth, margin, cross-sell, and pricing opportunities
 * from Financial Health, Customer Intelligence, and Operations outputs.
 */
export function detectBusinessOpportunities({ financial, customerIntel, operations }) {
  const opportunities = []

  // 1. High-Margin / Low-Penetration Expansion Candidates
  if (financial?.supported && Array.isArray(financial.mostProfitable) && financial.mostProfitable.length >= 3) {
    const items = financial.mostProfitable.filter((it) => it.revenue > 0 && it.marginPct > 0)
    if (items.length >= 3) {
      const medMargin = median(items.map((i) => i.marginPct))
      const medRev = median(items.map((i) => i.revenue))
      const hiddenStars = items.filter((i) => i.marginPct > medMargin && i.revenue < medRev).slice(0, 4)

      for (const star of hiddenStars) {
        const upside = round2((medRev - star.revenue) * (star.marginPct / 100) * 0.4)
        opportunities.push({
          id: `opp_expand_${star.name}`,
          type: 'Expansion Candidate',
          title: `Scale High-Margin Offering: ${star.name}`,
          evidence: `'${star.name}' achieves ${star.marginPct}% margin (above median ${medMargin.toFixed(1)}%) but generates only $${star.revenue.toLocaleString()} in revenue.`,
          recommendedMove: `Promote '${star.name}' across top channels and bundle with high-traffic items to capture ~40% of the median volume gap.`,
          estimatedMonthlyUpside: Math.max(100, upside),
          confidence: 'High'
        })
      }
    }
  }

  // 2. Cross-Sell / Bundle Opportunities from Market Basket
  if (customerIntel?.supported && Array.isArray(customerIntel.marketBasket) && customerIntel.marketBasket.length > 0) {
    for (const pair of customerIntel.marketBasket.slice(0, 3)) {
      if (pair.lift >= 1.1) {
        opportunities.push({
          id: `opp_bundle_${pair.itemA}_${pair.itemB}`,
          type: 'Cross-Sell Bundle',
          title: `Bundle "${pair.itemA}" + "${pair.itemB}"`,
          evidence: `Co-purchased in ${pair.coOccurrences} orders (${pair.supportPct}% support, ${pair.lift}× affinity lift).`,
          recommendedMove: `Create a bundled offer or checkout upsell pairing '${pair.itemA}' with '${pair.itemB}' to lift Average Order Value.`,
          estimatedMonthlyUpside: round2((customerIntel.summary?.avgClv || 200) * 0.1 * pair.coOccurrences),
          confidence: 'High'
        })
      }
    }
  }

  // 3. Discount Recovery Opportunities
  if (financial?.supported && Array.isArray(financial.lossDetection?.highDiscountItems)) {
    for (const discItem of financial.lossDetection.highDiscountItems.slice(0, 2)) {
      const recoverable = round2(discItem.discounts * 0.25)
      if (recoverable > 0) {
        opportunities.push({
          id: `opp_pricing_${discItem.name}`,
          type: 'Pricing Optimization',
          title: `Tighten Discounting on "${discItem.name}"`,
          evidence: `'${discItem.name}' absorbed $${discItem.discounts.toLocaleString()} in discounts while generating $${discItem.revenue.toLocaleString()} net revenue.`,
          recommendedMove: `Cap promo discounts on '${discItem.name}' by 25% or gate behind minimum order thresholds.`,
          estimatedMonthlyUpside: recoverable,
          confidence: 'Medium'
        })
      }
    }
  }

  // 4. VIP Reactivation Opportunity
  if (customerIntel?.supported && (customerIntel.atRiskVips?.length || 0) > 0) {
    const atRiskRev = customerIntel.atRiskVips.reduce((acc, c) => acc + c.monetary, 0)
    opportunities.push({
      id: 'opp_vip_winback',
      type: 'Retention Upside',
      title: `Win Back ${customerIntel.atRiskVips.length} At-Risk VIP Account(s)`,
      evidence: `Top repeat buyers representing $${round2(atRiskRev).toLocaleString()} in historical spend are overdue for a reorder.`,
      recommendedMove: `Trigger targeted win-back outreach to top At-Risk VIPs (${customerIntel.atRiskVips.slice(0, 3).map((c) => c.customerName).join(', ')}).`,
      estimatedMonthlyUpside: round2(atRiskRev * 0.12),
      confidence: 'High'
    })
  }

  // 5. Working Capital Release from Overstock
  if (operations?.inventory?.available && operations.inventory.overstockItems?.length > 0) {
    const tiedCap = operations.inventory.overstockItems.reduce((acc, i) => acc + (i.tiedCapital || 0), 0)
    if (tiedCap > 0) {
      opportunities.push({
        id: 'opp_inventory_cash',
        type: 'Working Capital',
        title: `Unlock Cash Tied in ${operations.inventory.overstockItems.length} Overstocked SKU(s)`,
        evidence: `$${round2(tiedCap).toLocaleString()} is tied up in inventory >5× reorder thresholds.`,
        recommendedMove: `Run clearance promotions on overstocked SKUs and pause automatic replenishment until stock normalizes.`,
        estimatedMonthlyUpside: round2(tiedCap * 0.2),
        confidence: 'Medium'
      })
    }
  }

  opportunities.sort((a, b) => (b.estimatedMonthlyUpside || 0) - (a.estimatedMonthlyUpside || 0))
  return {
    totalOpportunities: opportunities.length,
    totalEstimatedUpside: round2(opportunities.reduce((acc, o) => acc + (o.estimatedMonthlyUpside || 0), 0)),
    opportunities
  }
}
