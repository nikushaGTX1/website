// Velven Match price rules: discount zone, over-budget penalty and cap, neighbourhood fallback
// (run: npm run test:unit). Numbers come from match-ranking.config.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_HOME_MATCH_PROFILE, HomeMatchProfile } from '../models/home-match-profile';
import { HomeMatchApartment, HomeMatchResult } from '../models/home-match-result';
import { MATCH_RANKING_CONFIG } from './match-ranking.config';
import { cheaperThanBudgetUsd, discountFloorUsd, inDiscountZone, matchTier, overBudgetCapUsd, overBudgetPenalty, specifiedBudgetUsd } from './match-ranking';
import { compareMatchOrder, evaluateMandatoryRequirements, isNeighbourhoodFit, withinBudgetCeiling } from './mandatory-requirements';
import { applyPriorityScoring } from './priority-scoring';

const rates = { usdGel: 2.7, usdEur: 0.92 };

test('discount floors: every row of the table, 4 of 5 and all 5', () => {
  for (const row of MATCH_RANKING_CONFIG.discountFloors) {
    assert.equal(discountFloorUsd(row.budget, 4), row.fourOfFive, `$${row.budget}, 4 of 5`);
    assert.equal(discountFloorUsd(row.budget, 5), row.allFive, `$${row.budget}, all 5`);
  }
  // Exactly the numbers agreed.
  assert.deepEqual([700, 1000, 1500, 2000, 2500, 3000].map((b) => discountFloorUsd(b, 4)), [490, 700, 1125, 1600, 2000, 2400]);
  assert.deepEqual([700, 1000, 1500, 2000, 2500, 3000].map((b) => discountFloorUsd(b, 5)), [420, 600, 975, 1400, 1750, 2100]);
});

test('discount floors: linear between rows, ratios of the nearest row outside the table', () => {
  assert.equal(discountFloorUsd(1250, 4), 912.5); // halfway between $700 and $1,125
  assert.equal(discountFloorUsd(1250, 5), 787.5); // halfway between $600 and $975
  assert.equal(discountFloorUsd(2250, 4), 1800);
  assert.equal(discountFloorUsd(2250, 5), 1575);
  assert.equal(discountFloorUsd(850, 4), 595); // between $490 and $700
  // Below $700: 70% / 60%. Above $3,000: 80% / 70%.
  assert.equal(discountFloorUsd(500, 4), 350);
  assert.equal(discountFloorUsd(500, 5), 300);
  assert.equal(discountFloorUsd(4000, 4), 3200);
  assert.equal(discountFloorUsd(4000, 5), 2800);
  // Fewer than 4 matched: no discount zone at all.
  assert.equal(discountFloorUsd(1000, 3), null);
  assert.equal(discountFloorUsd(1000, 0), null);
});

test('clients who ranked fewer than 5 priorities: all (or all but one) still counts as well matched', () => {
  assert.equal(matchTier(5, 5), 'allFive');
  assert.equal(matchTier(4, 5), 'fourOfFive');
  assert.equal(matchTier(3, 5), null);
  assert.equal(matchTier(4, 4), 'allFive');
  assert.equal(matchTier(3, 4), 'fourOfFive');
  assert.equal(matchTier(2, 4), null);
  assert.equal(matchTier(3, 3), 'fourOfFive'); // 3 ranked: never the deepest discount
  assert.equal(matchTier(2, 3), null);
  assert.equal(matchTier(2, 2), null);
  assert.equal(discountFloorUsd(1000, 4, 4), 600);
  assert.equal(discountFloorUsd(1000, 3, 3), 700);
  assert.equal(cheaperThanBudgetUsd(800, 1000, 3, 3), 200);
  assert.equal(cheaperThanBudgetUsd(800, 1000, 2, 3), 0);
});

test('discount zone: 4 of 5 vs all 5 floors decide whether a cheaper home is shown', () => {
  // Budget $1,000-$1,000: below $1,000 is normally not shown.
  assert.equal(inDiscountZone(700, 1000, 1000, 4), true); // 4 of 5: down to $700
  assert.equal(inDiscountZone(699, 1000, 1000, 4), false);
  assert.equal(inDiscountZone(650, 1000, 1000, 4), false);
  assert.equal(inDiscountZone(650, 1000, 1000, 5), true); // all 5: down to $600
  assert.equal(inDiscountZone(600, 1000, 1000, 5), true);
  assert.equal(inDiscountZone(599, 1000, 1000, 5), false);
  assert.equal(inDiscountZone(900, 1000, 1000, 3), false); // 3 matched: never
  // Not below the minimum: not a discount question.
  assert.equal(inDiscountZone(1000, 1000, 1500, 4), false);
});

test('over budget: +$50 and +$100 cost more and more, never less for a higher price', () => {
  assert.equal(overBudgetPenalty(0), 0);
  assert.equal(overBudgetPenalty(1), 5);
  assert.equal(overBudgetPenalty(50), 5); // ~+$50: slightly lower
  assert.equal(overBudgetPenalty(51), 10);
  assert.equal(overBudgetPenalty(100), 10); // ~+$100: lower still
  assert.equal(overBudgetPenalty(101), 15);
  assert.equal(overBudgetPenalty(300), 30);
  for (let excess = 1; excess < 1000; excess++) {
    assert.ok(overBudgetPenalty(excess + 1) >= overBudgetPenalty(excess), `monotonic at $${excess}`);
  }
});

test('over budget: the cap cuts homes off', () => {
  assert.equal(overBudgetCapUsd(900), 150);
  assert.equal(overBudgetCapUsd(1000), 200);
  assert.equal(overBudgetCapUsd(2000), 300);
  const profile = { ...EMPTY_HOME_MATCH_PROFILE, propertyGoal: 'Rent', budgetMin: 0, budgetMax: 2000, currency: 'USD' } as HomeMatchProfile;
  assert.equal(withinBudgetCeiling(2300, profile, rates), true);
  assert.equal(withinBudgetCeiling(2301, profile, rates), false);
});

test('badge: "$N below your specified budget" only for well-matched homes cheaper than the specified budget', () => {
  assert.equal(cheaperThanBudgetUsd(700, 1000, 4), 300);
  assert.equal(cheaperThanBudgetUsd(600, 1000, 5), 400);
  assert.equal(cheaperThanBudgetUsd(700, 1000, 3), 0); // not well matched
  assert.equal(cheaperThanBudgetUsd(1000, 1000, 5), 0); // at the budget
  assert.equal(cheaperThanBudgetUsd(1100, 1000, 5), 0); // over it
});

// ---------- Ranking with real listings ----------

/** Renter, Vake, $1,000 exactly, 5 ranked priorities. */
const client: HomeMatchProfile = {
  ...EMPTY_HOME_MATCH_PROFILE,
  propertyGoal: 'Rent',
  districts: ['Vake'],
  budgetMin: 1000,
  budgetMax: 1000,
  currency: 'USD',
  bedrooms: 2,
  bedroomChoices: [2],
  topPriorities: ['ParkNearby', 'Parking', 'GymNearby', 'PublicTransportNearby', 'SupermarketNearby'],
  rentalDuration: 'TwelveMonths',
  moveInTiming: 'Immediately',
  adults: 2,
};

const garage = 'Deal: For Rent | Parking score: 5';
/** Matches all 5 priorities: park, garage, gym, bus stop, shops within 8 minutes. */
function perfect(id: number, overrides: Partial<HomeMatchApartment> = {}): HomeMatchApartment {
  return {
    id, title: 'Apartment for rent', description: garage, price: 1000, district: 'Vake', bedrooms: 2,
    parkDistanceMinutes: 3, gymDistanceMinutes: 3, busStopDistanceMinutes: 3, groceryDistanceMinutes: 3, pharmacyDistanceMinutes: 3,
    ...overrides,
  } as HomeMatchApartment;
}
/** Matches only the park. */
function weak(id: number, overrides: Partial<HomeMatchApartment> = {}): HomeMatchApartment {
  return perfect(id, {
    description: 'Deal: For Rent', gymDistanceMinutes: 30, busStopDistanceMinutes: 30, groceryDistanceMinutes: 30, pharmacyDistanceMinutes: 30,
    ...overrides,
  });
}

/** What Velven Match lists, in order: matches, then nearby neighbourhoods (as the results page). */
function listed(homes: HomeMatchApartment[], profile = client): number[] {
  const items = homes
    .filter((apartment) => withinBudgetCeiling(Number(apartment.price), profile, rates))
    .map((apartment) => {
      const requirement = evaluateMandatoryRequirements(apartment, profile, rates);
      const scored = applyPriorityScoring({ apartment, matchScore: 0 } as HomeMatchResult, profile);
      return { apartment, requirement, item: { status: requirement.status, apartment, score: scored.rankingScore ?? 0, confirmations: requirement.confirmations } };
    });
  const order = (list: typeof items) => list.sort((a, b) => compareMatchOrder(a.item, b.item, profile)).map((x) => x.apartment.id);
  return [
    ...order(items.filter((x) => x.requirement.status !== 'alternative')),
    ...order(items.filter((x) => isNeighbourhoodFit(x.requirement))),
  ];
}

test('a cheaper home matching all 5 priorities ranks #1, above homes at the exact budget', () => {
  const scored = applyPriorityScoring({ apartment: perfect(1, { price: 650 }), matchScore: 0 } as HomeMatchResult, client);
  assert.equal(scored.matchedPriorityCount, 5);
  // The $650 home is $350 under the $1,000 minimum but above the all-5 floor ($600).
  assert.deepEqual(listed([weak(2), perfect(1, { price: 650 })]), [1, 2]);
  // Same fit at the budget and in the discount zone: the cheaper one first.
  assert.deepEqual(listed([perfect(3), perfect(1, { price: 650 })]), [1, 3]);
});

test('a client with 3 ranked priorities gets the discount zone when all 3 match', () => {
  const three = { ...client, topPriorities: ['ParkNearby', 'GymNearby', 'PublicTransportNearby'] };
  assert.deepEqual(listed([weak(41), perfect(42, { price: 700 }), perfect(43, { price: 699 })], three), [42, 41]);
});

test('cheaper homes below their floor stay hidden; 4 of 5 stops at the higher floor', () => {
  const fourOfFive = (id: number, price: number) => perfect(id, { price, pharmacyDistanceMinutes: 30, groceryDistanceMinutes: 30 });
  assert.equal(applyPriorityScoring({ apartment: fourOfFive(9, 700), matchScore: 0 } as HomeMatchResult, client).matchedPriorityCount, 4);
  assert.deepEqual(listed([fourOfFive(10, 700), fourOfFive(11, 650), perfect(12, { price: 600 }), perfect(13, { price: 599 }), weak(14, { price: 950 })]), [12, 10]);
});

test('over budget: a great match a little over beats a weak one at the budget; further over is lower', () => {
  const ids = listed([weak(20), perfect(21, { price: 1050 }), perfect(22, { price: 1100 }), perfect(23, { price: 1201 })]);
  assert.deepEqual(ids, [21, 22, 20]); // 1,201 is over the +$200 cap: not shown
});

test('neighbouring districts come last, nearest first, each ranked the same way', () => {
  const ids = listed([
    perfect(31, { district: 'Gldani' }), // all 5, but far away: last
    weak(32, { district: 'Saburtalo' }),
    perfect(33, { district: 'Saburtalo', price: 650 }), // all 5 next door (and in the discount zone): can be first
    weak(34),
    perfect(35, { district: 'Saburtalo', price: 1250 }), // over the cap: not shown anywhere
  ]);
  assert.deepEqual(ids, [33, 34, 32, 31]);
});

test('a perfect match next door is a match with a note; a weaker one stays a nearby alternative', () => {
  const next = evaluateMandatoryRequirements(perfect(36, { district: 'Saburtalo' }), client, rates);
  assert.notEqual(next.status, 'alternative');
  assert.ok(next.confirmations.some((note) => note.startsWith('Location: Saburtalo, next to')));
  const weaker = evaluateMandatoryRequirements(weak(37, { district: 'Saburtalo' }), client, rates);
  assert.equal(weaker.status, 'alternative');
  assert.equal(evaluateMandatoryRequirements(perfect(38, { district: 'Gldani' }), client, rates).status, 'alternative');
});

test('the specified budget is the minimum: floors and the badge come from it', () => {
  const range = { ...client, budgetMin: 1000, budgetMax: 1500 };
  // Floors from $1,000 (all 5: $600), not from the $1,500 maximum (all 5: $975).
  assert.deepEqual(listed([perfect(51, { price: 600 }), perfect(52, { price: 599 })], range), [51]);
  assert.equal(specifiedBudgetUsd({ min: 1000, max: 1500 }), 1000);
  assert.equal(specifiedBudgetUsd({ min: null, max: 1500 }), 1500); // no minimum: the maximum
  // Badge: $1,000 - $600 = $400 below the specified budget; none inside the range.
  assert.equal(cheaperThanBudgetUsd(600, 1000, 5), 400);
  assert.equal(cheaperThanBudgetUsd(1200, 1000, 5), 0);
});

test('a student who wants to be near their university gets homes near it in other districts', async () => {
  const { explainHomeMatch } = await import('./match-explanations');
  const student: HomeMatchProfile = {
    ...client, districts: ['Saburtalo'], lifestyles: ['Student'], studentUniversityMode: 'NearUniversity', studentUniversityId: 'iliauni',
  };
  const near = weak(61, { district: 'Vake', destinationWalkingMinutes: JSON.stringify({ 'university:iliauni': 6 }) });
  const far = weak(62, { district: 'Vake', destinationWalkingMinutes: JSON.stringify({ 'university:iliauni': 25 }) });
  assert.notEqual(evaluateMandatoryRequirements(near, student, rates).status, 'alternative'); // Vake, 6 min from Ilia
  assert.equal(evaluateMandatoryRequirements(far, student, rates).status, 'alternative'); // Vake, 25 min: outside
  // Without the "near my university" answer, Vake stays outside a Saburtalo search.
  assert.equal(evaluateMandatoryRequirements(near, { ...student, studentUniversityMode: 'NearMetro' }, rates).status, 'alternative');
  // A 25-minute walk is not listed as a reason the home fits.
  assert.ok(!explainHomeMatch(far, student).some((item) => item.title === 'Your university'));
  assert.ok(explainHomeMatch(near, student).some((item) => item.title === 'Your university'));
});
