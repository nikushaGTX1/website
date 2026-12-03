/**
 * Velven Match ranking settings. Edit the numbers here; the logic lives in match-ranking.ts,
 * priority-scoring.ts and mandatory-requirements.ts.
 *
 * All amounts are USD (listing prices are stored in USD; a budget typed in GEL/EUR is converted
 * first). "Specified budget" means the client's minimum budget (their maximum when they gave no
 * minimum); "over budget" means above the maximum.
 */
export const MATCH_RANKING_CONFIG = {
  /**
   * Discount zone: homes cheaper than the client's minimum budget are normally not shown, but a
   * home that matches the client's priorities well is shown down to these floors.
   *   budget          the client's specified (minimum) budget
   *   fourOfFive      lowest price shown when 4 of the 5 ranked priorities match
   *   allFive         lowest price shown when all 5 match
   * Budgets between rows are interpolated linearly. Below the first row the first row's ratios are
   * used (70% / 60%), above the last row the last row's ratios (80% / 70%).
   */
  discountFloors: [
    { budget: 700, fourOfFive: 490, allFive: 420 },
    { budget: 1000, fourOfFive: 700, allFive: 600 },
    { budget: 1500, fourOfFive: 1125, allFive: 975 },
    { budget: 2000, fourOfFive: 1600, allFive: 1400 },
    { budget: 2500, fourOfFive: 2000, allFive: 1750 },
    { budget: 3000, fourOfFive: 2400, allFive: 2100 },
  ],

  // "Well matched" (discount zone and the "$N below your specified budget" badge): 4 of 5 or all 5 ranked
  // priorities; a client who ranked 4: 3 or all 4; ranked 3: all 3 (only the 4-of-5 floor). See matchTier.

  overBudget: {
    /**
     * Price penalty for homes above the maximum budget: `pointsPerStep` ranking points for every
     * started `stepUsd` ($1-$50 over: -5, $51-$100: -10, ...). The penalty only grows with price.
     */
    stepUsd: 50,
    pointsPerStep: 5,
    /**
     * Cap: how far above the maximum a home may cost and still be shown (rentals only; a purchase
     * keeps its exact maximum). First row whose `fromBudget` the budget reaches wins.
     * Keep in sync with the API (RentalBudgetPolicy), which applies the same cap before sending homes.
     */
    cap: [
      { fromBudget: 2000, extraUsd: 300 },
      { fromBudget: 1000, extraUsd: 200 },
      { fromBudget: 0, extraUsd: 150 },
    ],
  },

  /**
   * Nearby neighbourhoods come after the chosen one, except a home that matches all of the client's
   * ranked priorities in a neighbourhood whose centre is within this distance of a chosen one: it
   * is ranked with the chosen neighbourhood's homes and can be first.
   */
  nearbyPerfectMatchKm: 4,

  /**
   * A student who wants to live near their own university also gets homes within this walk of it
   * (measured at upload), even outside the districts they chose.
   */
  nearUniversityMinutes: 15,

  distance: {
    /** A walk this short or shorter counts as a matched distance priority. */
    matchedWithinMinutes: 8,
    /** Points by walking minutes: the first row whose `upTo` the walk fits. Farther or unknown: 0. */
    scale: [
      { upTo: 4, points: 5 },
      { upTo: 8, points: 4 },
      { upTo: 12, points: 3 },
      { upTo: 15, points: 2 },
      { upTo: 18, points: 1 },
    ],
  },
} as const;
