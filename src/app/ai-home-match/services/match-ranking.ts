import { MATCH_RANKING_CONFIG } from './match-ranking.config';

/**
 * Velven Match price rules (discount zone, over-budget penalty and cap), as pure functions of
 * USD amounts so they can be tested on their own. The numbers come from match-ranking.config.ts.
 *
 * Order of the list (compareMatchOrder in mandatory-requirements.ts):
 *   1. the chosen neighbourhood, then nearby neighbourhoods from the nearest outwards
 *   2. inside each neighbourhood: ranking score = priority and lifestyle points minus the price
 *      penalty. Price alone never decides: a home that matches well beats one that only fits
 *      the budget, and a cheaper home matching all 5 priorities can be first.
 */

type FloorRow = { budget: number; fourOfFive: number; allFive: number };

/**
 * How well a home matches, as a column of the discount table (null = not well matched):
 *   5 ranked priorities: all 5 -> allFive, 4 -> fourOfFive (the table as agreed)
 *   4 ranked:            all 4 -> allFive, 3 -> fourOfFive (all, or all but one)
 *   3 ranked:            all 3 -> fourOfFive (too few for the deepest discount)
 *   0-2 ranked:          none (too little to call it a strong match)
 * Used for the discount zone and the "$N below your specified budget" badge.
 */
export function matchTier(matchedPriorities: number, rankedPriorities = 5): 'allFive' | 'fourOfFive' | null {
  const ranked = Math.min(Math.max(Math.floor(rankedPriorities), 0), 5);
  if (ranked >= 4) return matchedPriorities >= ranked ? 'allFive' : matchedPriorities >= ranked - 1 ? 'fourOfFive' : null;
  if (ranked === 3 && matchedPriorities >= 3) return 'fourOfFive';
  return null;
}

/**
 * Lowest price a home may cost and still be shown, for a maximum budget and how many of the
 * client's ranked priorities it matches. Null when it is not well matched (no discount zone).
 *   $1,000 budget, 5 ranked: 4 matched -> $700, all 5 -> $600; $1,250 -> $912.50 / $787.50 (between rows).
 */
export function discountFloorUsd(
  budgetUsd: number,
  matchedPriorities: number,
  rankedPriorities = 5,
  rows: readonly FloorRow[] = MATCH_RANKING_CONFIG.discountFloors,
): number | null {
  const column = matchTier(matchedPriorities, rankedPriorities);
  if (!(budgetUsd > 0) || !column || !rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.budget - b.budget);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  // Outside the table: the nearest row's percentage of the budget.
  if (budgetUsd <= first.budget) return round2((first[column] / first.budget) * budgetUsd);
  if (budgetUsd >= last.budget) return round2((last[column] / last.budget) * budgetUsd);
  for (let i = 1; i < sorted.length; i++) {
    const low = sorted[i - 1];
    const high = sorted[i];
    if (budgetUsd <= high.budget) {
      const t = (budgetUsd - low.budget) / (high.budget - low.budget);
      return round2(low[column] + t * (high[column] - low[column]));
    }
  }
  return round2((last[column] / last.budget) * budgetUsd);
}

/**
 * True when a home cheaper than the client's minimum is still shown as a match: it is well
 * matched (matchTier) and costs at least the floor for the specified (minimum) budget.
 */
export function inDiscountZone(
  priceUsd: number,
  minUsd: number | null,
  budgetUsd: number | null,
  matchedPriorities: number,
  rankedPriorities = 5,
): boolean {
  if (!(priceUsd > 0) || minUsd === null || !(priceUsd < minUsd) || budgetUsd === null) return false;
  const floor = discountFloorUsd(budgetUsd, matchedPriorities, rankedPriorities);
  return floor !== null && priceUsd >= floor - 0.005;
}

/**
 * "$N below your specified budget": the specified budget minus the price, only for well-matched
 * homes (4 of 5 or all 5 ranked priorities, see matchTier) that cost less. 0 = no badge.
 */
export function cheaperThanBudgetUsd(priceUsd: number, budgetUsd: number | null, matchedPriorities: number, rankedPriorities = 5): number {
  if (!(priceUsd > 0) || budgetUsd === null || !matchTier(matchedPriorities, rankedPriorities)) return 0;
  const saving = Math.round(budgetUsd - priceUsd);
  return saving > 0 ? saving : 0;
}

/** Ranking points taken off a home that costs `excessUsd` more than the maximum (0 inside it). */
export function overBudgetPenalty(excessUsd: number): number {
  const { stepUsd, pointsPerStep } = MATCH_RANKING_CONFIG.overBudget;
  return excessUsd > 0 ? Math.ceil(excessUsd / stepUsd) * pointsPerStep : 0;
}

/** How far above the maximum budget a rental may cost and still be shown. */
export function overBudgetCapUsd(maxUsd: number): number {
  const row = MATCH_RANKING_CONFIG.overBudget.cap.find((item) => maxUsd >= item.fromBudget);
  return row?.extraUsd ?? 0;
}

/** Points for a walk (the one distance scale): 0-4 min 5 · 5-8 min 4 · 9-12 3 · 13-15 2 · 16-18 1. */
export function distancePoints(minutes?: number): number {
  if (minutes === undefined || minutes === null || !Number.isFinite(minutes) || minutes < 0) return 0;
  return MATCH_RANKING_CONFIG.distance.scale.find((row) => minutes <= row.upTo)?.points ?? 0;
}

/** A distance priority counts as matched within this walk (8 minutes). */
export function distanceMatched(minutes?: number): boolean {
  return minutes !== undefined && minutes !== null && minutes >= 0 && minutes <= MATCH_RANKING_CONFIG.distance.matchedWithinMinutes;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The client's specified budget for the discount table and the badge: the minimum, else the maximum. */
export function specifiedBudgetUsd(range: { min: number | null; max: number | null }): number | null {
  return range.min !== null && range.min > 0 ? range.min : range.max;
}
