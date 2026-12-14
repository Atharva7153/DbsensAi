import { getLLMClient } from '../../services/llmService.js'

function round2(v) {
  return Number((Number(v) || 0).toFixed(2))
}

/**
 * Generate ranked, quantified prescriptive actions from deterministic business analytics,
 * evaluate active Business Goals against live telemetry, and support What-If simulation.
 */
export async function generatePrescriptivePlan({
  req = null,
  financial,
  rootCause,
  anomalies,
  customerIntel,
  operations,
  opportunities,
  goals = []
}) {
  const actions = []

  // 1. Loss & Margin Remediation
  if (financial?.supported) {
    const lossItems = financial.lossDetection?.lossMakingItems || []
    if (lossItems.length > 0) {
      const totalLoss = lossItems.reduce((acc, it) => acc + Math.abs(Math.min(0, it.profit)), 0)
      const topLoser = lossItems[0]
      actions.push({
        id: 'act_fix_loss_items',
        priority: 'High',
        area: 'Profitability',
        title: `Eliminate Losses on ${lossItems.length} Negative-Margin Product/Service(s)`,
        problem: `${lossItems.length} item(s) lost $${round2(totalLoss).toLocaleString()} total; worst performer is '${topLoser.name}' (${topLoser.marginPct}% margin, $${topLoser.profit.toLocaleString()} profit).`,
        action: `Reprice '${topLoser.name}' above unit cost, renegotiate supplier/delivery costs, or discontinue unprofitable variants.`,
        estimatedImpact: round2(totalLoss),
        impactType: 'Profit Recovery'
      })
    }

    const highRef = financial.lossDetection?.highRefundItems || []
    if (highRef.length > 0) {
      const refLoss = highRef.reduce((acc, it) => acc + it.refunds, 0)
      actions.push({
        id: 'act_cut_refunds',
        priority: 'High',
        area: 'Quality & Leakage',
        title: `Audit High Refund Rate on "${highRef[0].name}" (${highRef[0].refundRatePct}%)`,
        problem: `${highRef.length} item(s) show refund rates >=10%, eroding $${round2(refLoss).toLocaleString()} in revenue.`,
        action: `Inspect fulfillment quality, sizing/specs accuracy, or channel return causes for '${highRef[0].name}' to cut refunds by 50%.`,
        estimatedImpact: round2(refLoss * 0.5),
        impactType: 'Leakage Savings'
      })
    }

    if (
      financial.summary?.expenseGrowthPct !== null &&
      financial.summary?.revenueGrowthPct !== null &&
      financial.summary.expenseGrowthPct > financial.summary.revenueGrowthPct + 3
    ) {
      const topExp = financial.biggestExpenses?.[0]
      actions.push({
        id: 'act_opex_control',
        priority: 'High',
        area: 'Cost Control',
        title: `Rebalance Expense Growth (+${financial.summary.expenseGrowthPct}% vs Revenue ${financial.summary.revenueGrowthPct >= 0 ? '+' : ''}${financial.summary.revenueGrowthPct}%)`,
        problem: `Costs are outpacing revenue by ${(financial.summary.expenseGrowthPct - financial.summary.revenueGrowthPct).toFixed(1)} pts; largest cost center is '${topExp?.category || 'Operating Expenses'}' ($${(topExp?.amount || 0).toLocaleString()}).`,
        action: `Audit '${topExp?.category || 'top expense categories'}' and target a 10% spend reduction in non-core overhead.`,
        estimatedImpact: round2((topExp?.amount || financial.summary.totalExpenses * 0.2) * 0.1),
        impactType: 'Cost Savings'
      })
    }
  }

  // 2. Root-Cause Recovery Action
  if (rootCause?.supported && rootCause.delta < 0 && rootCause.topNegativeDrivers?.length > 0) {
    const worst = rootCause.topNegativeDrivers[0]
    actions.push({
      id: 'act_rca_recovery',
      priority: 'High',
      area: 'Revenue Recovery',
      title: `Reverse Drop in ${worst.dimension}: "${worst.segment}"`,
      problem: `${rootCause.metricAnalyzed} dropped by $${Math.abs(rootCause.delta).toLocaleString()} (${rootCause.baselinePeriod} -> ${rootCause.currentPeriod}); '${worst.segment}' alone contributed $${worst.delta.toLocaleString()}.`,
      action: `Focus recovery review on '${worst.segment}' (pricing, stock availability, or campaign spend) to recover 50% of the period drop.`,
      estimatedImpact: round2(Math.abs(worst.delta) * 0.5),
      impactType: 'Revenue / Profit Recovery'
    })
  }

  // 3. Customer Retention Action
  if (customerIntel?.supported && (customerIntel.atRiskVips?.length || 0) > 0) {
    const vipVal = customerIntel.atRiskVips.reduce((acc, c) => acc + c.monetary, 0)
    actions.push({
      id: 'act_vip_retention',
      priority: 'High',
      area: 'Customer Retention',
      title: `Launch Retention Outreach for ${customerIntel.atRiskVips.length} At-Risk VIP(s)`,
      problem: `VIP accounts worth $${round2(vipVal).toLocaleString()} in cumulative spend have exceeded 2× their normal reorder interval.`,
      action: `Send personalized loyalty/reorder offers to '${customerIntel.atRiskVips.slice(0, 3).map((c) => c.customerName).join(', ')}' within 7 days.`,
      estimatedImpact: round2(vipVal * 0.15),
      impactType: 'Retained Revenue'
    })
  }

  // 4. Operations / Inventory Action
  if (operations?.inventory?.available && operations.inventory.stockoutRisks?.length > 0) {
    actions.push({
      id: 'act_restock',
      priority: 'Medium',
      area: 'Operations & Inventory',
      title: `Replenish ${operations.inventory.stockoutRisks.length} Low/Out-of-Stock SKU(s)`,
      problem: `Items including '${operations.inventory.stockoutRisks.slice(0, 3).map((s) => s.item).join(', ')}' are at or below reorder thresholds.`,
      action: `Issue purchase orders immediately for out-of-stock SKUs to prevent lost sales.`,
      estimatedImpact: round2((financial?.summary?.netRevenue || 10000) * 0.03),
      impactType: 'Protected Sales'
    })
  }

  if (operations?.bottlenecks?.available && (operations.bottlenecks.summary?.slaBreachPct || 0) > 15) {
    actions.push({
      id: 'act_bottleneck',
      priority: 'Medium',
      area: 'Process Efficiency',
      title: `Reduce Cycle-Time Bottlenecks (${operations.bottlenecks.summary.slaBreachPct}% > 7 Days)`,
      problem: `Average cycle time is ${operations.bottlenecks.summary.avgCycleTimeDays} days (P90: ${operations.bottlenecks.summary.p90CycleTimeDays} days).`,
      action: `Review slowest vendor/stage (${operations.bottlenecks.supplierPerformance?.[0]?.supplier || 'fulfillment queue'}) to bring P90 below 7 days.`,
      estimatedImpact: round2((financial?.summary?.netRevenue || 10000) * 0.02),
      impactType: 'Efficiency Gain'
    })
  }

  // 5. Top Growth Opportunities
  for (const opp of (opportunities?.opportunities || []).slice(0, 2)) {
    actions.push({
      id: `act_${opp.id}`,
      priority: 'Medium',
      area: opp.type,
      title: opp.title,
      problem: opp.evidence,
      action: opp.recommendedMove,
      estimatedImpact: opp.estimatedMonthlyUpside || 0,
      impactType: 'Growth Upside'
    })
  }

  actions.sort((a, b) => {
    const pDiff = (a.priority === 'High' ? 0 : 1) - (b.priority === 'High' ? 0 : 1)
    return pDiff !== 0 ? pDiff : (b.estimatedImpact || 0) - (a.estimatedImpact || 0)
  })

  // Evaluate Goal Progress against live metrics
  const metricValues = {
    revenue: financial?.summary?.netRevenue ?? 0,
    net_profit: financial?.summary?.netProfit ?? 0,
    net_margin_pct: financial?.summary?.netMarginPct ?? 0,
    expenses: financial?.summary?.totalExpenses ?? 0,
    retention_pct: customerIntel?.summary?.retentionRatePct ?? 0,
    health_score: financial?.financialHealthScore ?? 0
  }

  const evaluatedGoals = (goals || []).map((g) => {
    const currentValue = round2(metricValues[g.metricRole] ?? 0)
    const isUpperBound = g.metricRole === 'expenses'
    const progressPct = isUpperBound
      ? g.targetValue > 0
        ? Number(Math.max(0, Math.min(150, (g.targetValue / Math.max(1, currentValue)) * 100)).toFixed(1))
        : 100
      : g.targetValue > 0
      ? Number(Math.max(0, Math.min(150, (currentValue / g.targetValue) * 100)).toFixed(1))
      : 0

    return {
      ...g,
      currentValue,
      progressPct,
      onTrack: isUpperBound ? currentValue <= g.targetValue : currentValue >= g.targetValue * 0.85
    }
  })

  // Optional grounded executive brief via LLM (never changes numbers)
  let executiveSummary = ''
  const totalEstimatedImpact = round2(actions.reduce((acc, a) => acc + (a.estimatedImpact || 0), 0))
  try {
    const llm = req ? getLLMClient(req) : null
    if (llm && actions.length > 0) {
      const resp = await llm.chat.completions.create({
        model: llm.modelName,
        temperature: 0.2,
        max_tokens: 260,
        messages: [
          {
            role: 'system',
            content: 'You are a pragmatic Chief Operating Advisor for a business owner. Summarize the top 3 concrete priorities in 3 concise sentences using ONLY the exact numbers provided.'
          },
          {
            role: 'user',
            content: `Health Score: ${financial?.financialHealthScore ?? 'N/A'}/100. Net Profit: $${financial?.summary?.netProfit ?? 0}. Top Actions: ${JSON.stringify(actions.slice(0, 4).map((a) => ({ title: a.title, impact: a.estimatedImpact, problem: a.problem })))}`
          }
        ]
      })
      executiveSummary = resp.choices?.[0]?.message?.content?.trim() || ''
    }
  } catch {}

  if (!executiveSummary) {
    executiveSummary = actions.length > 0
      ? `Identified ${actions.length} prioritized actions with an estimated combined impact of $${totalEstimatedImpact.toLocaleString()}. Top priority: ${actions[0].title} (${actions[0].problem}).`
      : 'Business metrics are stable with no critical loss or operational bottlenecks detected in the current dataset.'
  }

  return {
    executiveSummary,
    totalEstimatedImpact,
    openAnomaliesCount: anomalies?.summary?.total || 0,
    actions: actions.slice(0, 10),
    goals: evaluatedGoals
  }
}

/**
 * Deterministic What-If Profit & Revenue Simulator.
 */
export function runWhatIfSimulation({ financialSummary = {}, levers = {} }) {
  const baseRevenue = Number(financialSummary.netRevenue || 0)
  const baseCogs = Number(financialSummary.totalCogs || 0)
  const baseOpex = Number(financialSummary.totalOperatingExpenses || 0)
  const baseRefunds = Number(financialSummary.totalRefunds || 0)
  const baseProfit = Number(financialSummary.netProfit ?? baseRevenue - baseCogs - baseOpex)

  const priceDeltaPct = Number(levers.priceChangePct || 0)
  const volumeDeltaPct = Number(levers.volumeChangePct || 0)
  const cogsDeltaPct = Number(levers.cogsChangePct || 0)
  const opexDeltaPct = Number(levers.opexChangePct || 0)
  const refundReductionPct = Number(levers.refundReductionPct || 0)

  const recoveredRefunds = baseRefunds * (Math.max(0, Math.min(100, refundReductionPct)) / 100)
  const projectedRevenue = baseRevenue * (1 + priceDeltaPct / 100) * (1 + volumeDeltaPct / 100) + recoveredRefunds
  const projectedCogs = baseCogs * (1 + volumeDeltaPct / 100) * (1 + cogsDeltaPct / 100)
  const projectedOpex = baseOpex * (1 + opexDeltaPct / 100)
  const projectedProfit = projectedRevenue - projectedCogs - projectedOpex
  const projectedMarginPct = projectedRevenue > 0 ? (projectedProfit / projectedRevenue) * 100 : 0

  return {
    baseline: {
      revenue: round2(baseRevenue),
      cogs: round2(baseCogs),
      opex: round2(baseOpex),
      profit: round2(baseProfit),
      marginPct: baseRevenue > 0 ? Number(((baseProfit / baseRevenue) * 100).toFixed(1)) : 0
    },
    projected: {
      revenue: round2(projectedRevenue),
      cogs: round2(projectedCogs),
      opex: round2(projectedOpex),
      profit: round2(projectedProfit),
      marginPct: Number(projectedMarginPct.toFixed(1))
    },
    deltas: {
      revenueDelta: round2(projectedRevenue - baseRevenue),
      profitDelta: round2(projectedProfit - baseProfit),
      profitDeltaPct: Math.abs(baseProfit) > 1e-9 ? Number((((projectedProfit - baseProfit) / Math.abs(baseProfit)) * 100).toFixed(1)) : null
    }
  }
}
