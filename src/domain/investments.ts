import { splitDate, todayISO } from './dates'
import type { InvestmentGoal, InvestmentHolding } from './types'

export function isExpectedEntry(holding: InvestmentHolding) {
  return holding.kind === 'external' && holding.expectedEntry === true
}

export function investmentInHandTotal(holdings: InvestmentHolding[]) {
  return holdings.reduce((sum, item) => (isExpectedEntry(item) ? sum : sum + item.amountCents), 0)
}

export function investmentProjectedTotal(holdings: InvestmentHolding[]) {
  return holdings.reduce((sum, item) => sum + item.amountCents, 0)
}

/** @deprecated use investmentProjectedTotal — kept as alias for total including forecasts */
export function investmentTotal(holdings: InvestmentHolding[]) {
  return investmentProjectedTotal(holdings)
}

/** Whole months from `from` to `to`, at least 1 when the target is today or in the past. */
export function monthsUntilTarget(fromIso: string, toIso: string) {
  if (toIso <= fromIso) return 1
  const from = splitDate(fromIso)
  const to = splitDate(toIso)
  let months = (to.year - from.year) * 12 + (to.month - from.month)
  if (to.day < from.day) months -= 1
  return Math.max(1, months)
}

function percentOf(part: number, total: number) {
  if (total <= 0) return 0
  return Math.min(100, Math.round((part / total) * 1000) / 10)
}

export interface InvestmentGoalProgress {
  currentCents: number
  projectedCents: number
  targetCents: number
  remainingCents: number
  percent: number
  projectedPercent: number
  monthsLeft: number
  monthlyContributionCents: number
  targetDate: string
  reached: boolean
}

export function investmentGoalProgress(
  holdings: InvestmentHolding[],
  goal: InvestmentGoal | null | undefined,
  today = todayISO(),
): InvestmentGoalProgress | null {
  if (!goal || goal.targetCents <= 0 || !goal.targetDate) return null
  const currentCents = investmentInHandTotal(holdings)
  const projectedCents = investmentProjectedTotal(holdings)
  const remainingCents = Math.max(0, goal.targetCents - currentCents)
  const projectedRemainingCents = Math.max(0, goal.targetCents - projectedCents)
  const percent = percentOf(currentCents, goal.targetCents)
  const projectedPercent = percentOf(projectedCents, goal.targetCents)
  const monthsLeft = monthsUntilTarget(today, goal.targetDate)
  const monthlyContributionCents = projectedRemainingCents === 0 ? 0 : Math.ceil(projectedRemainingCents / monthsLeft)
  return {
    currentCents,
    projectedCents,
    targetCents: goal.targetCents,
    remainingCents,
    percent,
    projectedPercent,
    monthsLeft,
    monthlyContributionCents,
    targetDate: goal.targetDate,
    reached: remainingCents <= 0,
  }
}
