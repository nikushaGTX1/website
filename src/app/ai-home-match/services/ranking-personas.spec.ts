// Velven Match persona tests: hard filters, ordering and explanations (run: npm run test:unit).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_HOME_MATCH_PROFILE, HomeMatchProfile } from '../models/home-match-profile';
import { HomeMatchApartment, HomeMatchResult } from '../models/home-match-result';
import { compareMatchOrder, evaluateMandatoryRequirements } from './mandatory-requirements';
import { applyPriorityScoring, generalScore, priorityMatchBonus, scorePriority, walkingDistanceScore } from './priority-scoring';
import { explainHomeMatch } from './match-explanations';

const rates = { usdGel: 2.7, usdEur: 0.92 };

/** Renter with a medium dog and a car, Vake only, moving in immediately, 12-month lease. */
const persona: HomeMatchProfile = {
  ...EMPTY_HOME_MATCH_PROFILE,
  propertyGoal: 'Rent',
  districts: ['Vake'],
  budgetMin: 0,
  budgetMax: 2000,
  currency: 'USD',
  bedrooms: 2,
  bedroomChoices: [2],
  hasPet: true,
  petType: 'Dog',
  petTypes: ['Dog'],
  dogSize: 'Medium',
  transportation: ['Car'],
  carFuelType: 'Electric',
  lifestyles: ['Athlete'],
  topPriorities: ['ParkNearby', 'Parking', 'GymNearby', 'PublicTransportNearby', 'SupermarketNearby'],
  rentalDuration: 'TwelveMonths',
  moveInTiming: 'Immediately',
  adults: 2,
};

const dogOk = 'Deal: For Rent | Pets allowed: Dog | Pet sizes: Small, Medium';
function home(id: number, overrides: Partial<HomeMatchApartment> = {}): HomeMatchApartment {
  return {
    id, title: 'Apartment for rent', description: dogOk, price: 1500, district: 'Vake',
    bedrooms: 2, isPetFriendly: true, hasParking: true, parkDistanceMinutes: 6, gymDistanceMinutes: 6,
    metroDistanceMinutes: 9, groceryDistanceMinutes: 4,
    ...overrides,
  } as HomeMatchApartment;
}

function rank(homes: HomeMatchApartment[]): number[] {
  return homes
    .map((apartment) => ({ apartment, requirement: evaluateMandatoryRequirements(apartment, persona, rates),
      scored: applyPriorityScoring({ apartment, matchScore: 60 } as HomeMatchResult, persona) }))
    .filter((item) => item.requirement.status !== 'alternative')
    .sort((a, b) => compareMatchOrder(
      { status: a.requirement.status, apartment: a.apartment, score: a.scored.rankingScore ?? 0, confirmations: a.requirement.confirmations },
      { status: b.requirement.status, apartment: b.apartment, score: b.scored.rankingScore ?? 0, confirmations: b.requirement.confirmations },
      persona,
    ))
    .map((item) => item.apartment.id);
}

test('hard filters: no pets, wrong district, wrong dog size and over budget are removed', () => {
  const ids = rank([
    home(1),
    home(2, { isPetFriendly: false, description: 'Deal: For Rent' }),
    home(3, { district: 'Saburtalo' }),
    home(4, { district: 'Bagebi' }),
    home(5, { description: 'Deal: For Rent | Pets allowed: Dog | Pet sizes: Small' }),
    home(6, { price: 4000 }),
    home(7, { bedrooms: 1 }),
  ]);
  assert.deepEqual(ids, [1]);
});

test('ordering: free now first, later availability after', () => {
  const later = new Date(); later.setDate(later.getDate() + 30);
  const ids = rank([
    home(11, { availableFrom: later.toISOString().slice(0, 10) }),
    home(12),
  ]);
  assert.deepEqual(ids, [12, 11]);
});

test('budget: no price points; over the budget a growing penalty, but the match decides', () => {
  // Same fit, different prices inside the budget: equal scores (price gives no points).
  const cheap = applyPriorityScoring({ apartment: home(1, { price: 1000 }), matchScore: 99 } as HomeMatchResult, persona);
  const dear = applyPriorityScoring({ apartment: home(2, { price: 2000 }), matchScore: 0 } as HomeMatchResult, persona);
  assert.equal(cheap.rankingScore, dear.rankingScore);
  // Matching decides, price is a penalty: much better homes $50 and $250 over the $2,000 budget
  // rank above a weak one inside it; between the same two homes, the dearer one is lower.
  const ids = rank([
    home(31, { price: 2250, parkDistanceMinutes: 2, gymDistanceMinutes: 2, groceryDistanceMinutes: 2 }),
    home(32, { price: 1900, parkDistanceMinutes: 17, gymDistanceMinutes: 17, groceryDistanceMinutes: 17, hasParking: false }),
    home(33, { price: 2050, parkDistanceMinutes: 2, gymDistanceMinutes: 2, groceryDistanceMinutes: 2 }),
  ]);
  assert.deepEqual(ids, [33, 31, 32]);
  // Same home, different prices over the budget: the further over, the further down.
  const steps = rank([
    home(35, { price: 2120 }),
    home(36, { price: 2030 }),
    home(37, { price: 2000 }),
  ]);
  assert.deepEqual(steps, [37, 36, 35]);
  const over = applyPriorityScoring({ apartment: home(34, { price: 2120 }), matchScore: 0 } as HomeMatchResult, persona);
  assert.equal(over.budgetExcessUsd, 120);
  assert.equal(over.rankingScore, (over.priorityScore ?? 0) - 15); // 3 started $50 steps x 5
});

test('one distance scale for everything: 5/4/3/2/1/0 at 4/8/12/15/18 minutes', () => {
  assert.deepEqual([0, 3, 4, 5, 8, 9, 12, 13, 15, 16, 18, 19].map(walkingDistanceScore), [5, 5, 5, 4, 4, 3, 3, 2, 2, 1, 1, 0]);
  const apartment = home(40, { busStopDistanceMinutes: 7, entertainmentDistanceMinutes: 11, cafeDistanceMinutes: 14, restaurantDistanceMinutes: 4, playgroundDistanceMinutes: 16 });
  assert.equal(scorePriority('PublicTransportNearby', apartment, persona), 4); // bus stop
  assert.equal(scorePriority('MetroNearby', apartment, persona), 3); // metro is its own priority (9 min)
  assert.equal(scorePriority('EntertainmentNearby', apartment, persona), 3);
  assert.equal(scorePriority('CafesNearby', apartment, persona), 3); // mean of café 14 and restaurant 4 = 9 min
  assert.equal(scorePriority('PlaygroundNearby', apartment, persona), 1); // the playground itself (16 min), not the park (6 min)
  // Measured walks only: an owner's "nearby" tick is not counted as a walk.
  assert.equal(scorePriority('PlaygroundNearby', home(41, { description: dogOk + ' | Playground nearby: Yes' }), persona), 0);
});

test('no double counting: a ranked priority replaces the character points for the same feature', () => {
  const athlete = { ...persona, transportation: [], lifestyles: ['Athlete'], apartmentStyle: '', topPriorities: [] as string[] };
  const apartment = home(41, { gymDistanceMinutes: 4, parkDistanceMinutes: 10 });
  assert.equal(generalScore(apartment, athlete), 5 + 3); // gym 4 min + park 10 min, no weight
  assert.equal(generalScore(apartment, { ...athlete, topPriorities: ['GymNearby'] }), 3); // gym only via the priority
  assert.equal(generalScore(apartment, { ...athlete, topPriorities: ['GymNearby', 'ParkNearby'] }), 0);
  // A ranked playground no longer switches off the athlete's park points (separate place now).
  assert.equal(generalScore(apartment, { ...athlete, topPriorities: ['PlaygroundNearby'] }), 8);
  // Metro ranked: no general metro points on top.
  const metroUser = { ...athlete, lifestyles: [] as string[], transportation: ['Metro'] };
  assert.equal(generalScore(home(42, { metroDistanceMinutes: 3 }), metroUser), 5);
  assert.equal(generalScore(home(42, { metroDistanceMinutes: 4 }), { ...metroUser, topPriorities: ['MetroNearby'] }), 0);
});

test('general points: style +5, car parking without weight, metro for metro users, no business +5, no bedroom or resident points', () => {
  const base = { ...persona, lifestyles: [] as string[], transportation: [] as string[], topPriorities: [] as string[], apartmentStyle: '' as const };
  const apartment = home(42, { apartmentStyle: 'Modern', metroDistanceMinutes: 7, description: dogOk + ' | Parking type: Garage | Parking score: 5' });
  assert.equal(generalScore(apartment, { ...base, apartmentStyle: 'Modern' }), 5);
  assert.equal(generalScore(apartment, { ...base, apartmentStyle: 'Vintage' }), 0); // no -4 any more
  // Ranked style: only the priority counts (5 x rank weight), never both.
  assert.equal(generalScore(apartment, { ...base, apartmentStyle: 'Modern', topPriorities: ['ModernStyle'] }), 0);
  assert.equal(scorePriority('ModernStyle', apartment, base), 5);
  assert.equal(scorePriority('VintageStyle', apartment, base), 0);
  assert.equal(generalScore(apartment, { ...base, transportation: ['Car'] }), 5); // garage quality, no multiplier
  assert.equal(generalScore(apartment, { ...base, transportation: ['Car'], topPriorities: ['Parking'] }), 0); // ranked instead
  assert.equal(generalScore(apartment, { ...base, transportation: ['Metro'] }), 4); // 7 min on the scale
  assert.equal(generalScore(apartment, { ...base, lifestyles: ['BusinessProfessional'] }), 0); // old metro/parking +5 removed
  assert.equal(generalScore(apartment, { ...base, adults: 7, bedrooms: 4 }), 0); // residents and bedrooms give nothing
  // Hosts guests: floor area only (bedrooms are a filter).
  assert.equal(generalScore(home(43, { bedrooms: 3, sizeSquareMeters: 60 }), { ...base, lifestyles: ['HostsGuests'] }), 0);
  assert.equal(generalScore(home(43, { bedrooms: 1, sizeSquareMeters: 85 }), { ...base, lifestyles: ['HostsGuests'] }), 5);
});

test('priority bonus counts only walks of 8 minutes or less (and features that are there)', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(priorityMatchBonus), [0, 3, 6, 10, 15]);
  const profile = { ...persona, topPriorities: ['ParkNearby', 'GymNearby', 'SupermarketNearby', 'BalconyOrTerrace'] };
  const near = applyPriorityScoring({ apartment: home(43, { parkDistanceMinutes: 3, gymDistanceMinutes: 5, groceryDistanceMinutes: 4, hasBalcony: true }), matchScore: 0 } as HomeMatchResult, profile);
  const far = applyPriorityScoring({ apartment: home(44, { parkDistanceMinutes: 12, gymDistanceMinutes: 12, groceryDistanceMinutes: 12, hasBalcony: true }), matchScore: 0 } as HomeMatchResult, profile);
  assert.equal(near.priorityCoverageBonus, 10); // 4 matched
  assert.equal(far.priorityCoverageBonus, 0); // 1 matched (the balcony)
  const eight = applyPriorityScoring({ apartment: home(47, { parkDistanceMinutes: 8, gymDistanceMinutes: 9, groceryDistanceMinutes: 8, hasBalcony: true }), matchScore: 0 } as HomeMatchResult, profile);
  assert.equal(eight.matchedPriorityCount, 3); // 8 min is matched, 9 min is not
  // Parking is a full match only at 5/5 (garage), not for any private spot.
  const parking = { ...persona, topPriorities: ['Parking', 'BalconyOrTerrace'] };
  const yard = applyPriorityScoring({ apartment: home(45, { hasBalcony: true, description: dogOk + ' | Parking score: 4' }), matchScore: 0 } as HomeMatchResult, parking);
  const garage = applyPriorityScoring({ apartment: home(46, { hasBalcony: true, description: dogOk + ' | Parking score: 5' }), matchScore: 0 } as HomeMatchResult, parking);
  assert.equal(yard.priorityCoverageBonus, 0);
  assert.equal(garage.priorityCoverageBonus, 3);
});

test('office is a normal priority measured from the two map points (no Google request)', () => {
  const office = { ...persona, lifestyles: ['BusinessProfessional'], businessMode: 'NearOffice' as const, officeLatitude: 41.7175, officeLongitude: 44.7300, topPriorities: ['OfficeNearby'] };
  const close = home(45, { propertyLatitude: 41.7151, propertyLongitude: 44.7271 }); // ~0.36 km -> ~4 min
  assert.equal(scorePriority('OfficeNearby', close, office), 4);
  assert.equal(generalScore(close, office), 0); // no office points outside the priority
});

test('neighbourhood by neighbourhood: the nearest district is finished (score minus price penalty) before the next', () => {
  const vake = { ...persona, budgetMax: 2000 };
  // Saburtalo is next to Vake, Gldani far away. Homes in one district share one rank,
  // whatever their own map points; inside it the score (points minus the price penalty) decides.
  const items = [
    home(51, { district: 'Gldani', parkDistanceMinutes: 1, gymDistanceMinutes: 1 }),
    home(52, { district: 'Saburtalo', price: 2200, parkDistanceMinutes: 1, gymDistanceMinutes: 1 }),
    home(53, { district: 'Saburtalo', price: 1500, parkDistanceMinutes: 17, gymDistanceMinutes: 17, propertyLatitude: 41.79, propertyLongitude: 44.81 }),
    home(54, { district: 'Vake', price: 2250, parkDistanceMinutes: 18, gymDistanceMinutes: 18 }),
  ]
    .map((apartment) => ({ apartment, status: evaluateMandatoryRequirements(apartment, vake, rates).status, score: applyPriorityScoring({ apartment, matchScore: 0 } as HomeMatchResult, vake).rankingScore ?? 0 }))
    .sort((a, b) => compareMatchOrder(a, b, vake))
    .map((item) => item.apartment.id);
  // 52 is $200 over (-20) but its park and gym are a minute away; 53 is cheap but far from both.
  assert.deepEqual(items, [54, 52, 53, 51]);
});

test('location first: a better-scoring home in another district never passes one in the chosen district', () => {
  const flexibleArea = { ...persona };
  const items = [home(46, { district: 'Vake', parkDistanceMinutes: 18, gymDistanceMinutes: 18 }), home(47, { district: 'Saburtalo', parkDistanceMinutes: 1, gymDistanceMinutes: 1 })]
    .map((apartment) => ({ apartment, status: evaluateMandatoryRequirements(apartment, flexibleArea, rates).status, score: applyPriorityScoring({ apartment, matchScore: 0 } as HomeMatchResult, flexibleArea).rankingScore ?? 0 }))
    .sort((a, b) => compareMatchOrder(a, b, flexibleArea))
    .map((item) => item.apartment.id);
  assert.deepEqual(items, [46, 47]);
});

test('explanations: priorities say why they matter; removed priorities and a pinned place are ignored', () => {
  const reasons = explainHomeMatch(home(1, { busStopDistanceMinutes: 3 }), { ...persona, topPriorities: ['SelectedLocationNearby', 'ClinicNearby', ...persona.topPriorities] });
  assert.equal(reasons[0].title, 'Park');
  assert.equal(reasons[0].reason, 'To walk your dog');
  assert.ok(reasons.some((item) => item.title === 'Parking for your car' && item.reason === 'For your car'));
  assert.ok(reasons.some((item) => item.title === 'Bus stop'));
  assert.ok(!reasons.some((item) => item.title === 'Metro')); // this client does not travel by metro
  assert.ok(!reasons.some((item) => /place you chose/.test(item.title)));
});

test('street parking is not "Parking for your car"', () => {
  const street = home(1, { hasParking: true, parkingCondition: 'StreetParking' });
  assert.ok(!explainHomeMatch(street, persona).some((item) => item.title === 'Parking for your car'));
  const garage = home(2, { hasParking: false, parkingCondition: 'Garage' });
  assert.ok(explainHomeMatch(garage, persona).some((item) => item.title === 'Parking for your car'));
});

test('a month written in the description counts as the move-in date ("ბინა თავისუფლდება იანვარში")', async () => {
  const { listingAvailableFrom } = await import('./mandatory-requirements');
  const now = new Date();
  const nextMonth = (now.getMonth() + 1) % 12; // 0-based index of next month
  const ka = ['იანვარში', 'თებერვალში', 'მარტში', 'აპრილში', 'მაისში', 'ივნისში', 'ივლისში', 'აგვისტოში', 'სექტემბერში', 'ოქტომბერში', 'ნოემბერში', 'დეკემბერში'][nextMonth];
  const date = listingAvailableFrom(home(1, { description: `ბინა თავისუფლდება ${ka}.` }));
  assert.ok(date && date.endsWith(`-${String(nextMonth + 1).padStart(2, '0')}-01`), String(date));
  assert.match(String(listingAvailableFrom(home(2, { description: 'Available from March.' }))), /-03-01$|null/);
  assert.equal(listingAvailableFrom(home(3, { description: 'Pets allowed' })), null);
});

test('a listing in another named area ("ლისი") is not shown for a Vake-only search', () => {
  const lisi = evaluateMandatoryRequirements(home(646, { district: 'ლისი' }), persona, rates);
  assert.equal(lisi.status, 'alternative');
  assert.notEqual(evaluateMandatoryRequirements(home(1, { district: 'ვაკე' }), persona, rates).status, 'alternative');
});

test('student near their own university: only the saved walk to that university counts; metro flexibility uses the metro', async () => {
  const { scorePriority } = await import('./priority-scoring');
  const student: HomeMatchProfile = {
    ...persona, lifestyles: ['Student'], topPriorities: ['UniversityNearby'], transportation: ['Metro'],
    studentUniversityMode: 'NearUniversity', studentUniversityId: 'iliauni',
  };
  // Saved by the server (Google Routes) at upload: 4 min to Ilia, 40 min to GTU.
  const near = home(1, { destinationWalkingMinutes: JSON.stringify({ 'university:iliauni': 4, 'university:gtu': 40 }) });
  const far = home(2, { destinationWalkingMinutes: JSON.stringify({ 'university:iliauni': 38, 'university:gtu': 3 }) });
  const notMeasured = home(3, { universityDistanceMinutes: 2 });
  assert.ok(scorePriority('UniversityNearby', near, student) > scorePriority('UniversityNearby', far, student));
  assert.equal(scorePriority('UniversityNearby', notMeasured, student), 0); // not available, not guessed
  const nearScore = applyPriorityScoring({ apartment: near, matchScore: 60 } as HomeMatchResult, student).rankingScore ?? 0;
  const farScore = applyPriorityScoring({ apartment: far, matchScore: 60 } as HomeMatchResult, student).rankingScore ?? 0;
  assert.ok(nearScore > farScore);
  const reasons = explainHomeMatch(near, student);
  assert.ok(reasons.some((item) => item.title === 'Your university'));
  // Next to another university (GTU, 3 min) but far from the chosen one: no university card.
  const otherReasons = explainHomeMatch(far, student);
  assert.ok(!otherReasons.some((item) => item.title === 'University' || item.title === 'Your university'));

  // Standard scale and weights, like every priority: 4 min -> 5 points x5 as the 1st priority.
  const first = applyPriorityScoring({ apartment: near, matchScore: 60 } as HomeMatchResult, student).priorityBreakdown?.[0];
  assert.equal(first?.multiplier, 5);
  assert.equal(first?.weightedPoints, 25);
  const second = applyPriorityScoring({ apartment: near, matchScore: 60 } as HomeMatchResult, { ...student, topPriorities: ['QuietStreet', 'UniversityNearby'] }).priorityBreakdown?.[1];
  assert.equal(second?.multiplier, 4);
  const unranked = { ...student, topPriorities: ['QuietStreet'] };
  assert.equal(
    applyPriorityScoring({ apartment: near, matchScore: 60 } as HomeMatchResult, unranked).rankingScore,
    applyPriorityScoring({ apartment: far, matchScore: 60 } as HomeMatchResult, unranked).rankingScore,
  );

  const metro: HomeMatchProfile = { ...student, studentUniversityMode: 'NearMetro', topPriorities: [] };
  const byMetro = applyPriorityScoring({ apartment: home(3, { metroDistanceMinutes: 4 }), matchScore: 60 } as HomeMatchResult, metro).rankingScore ?? 0;
  const noMetro = applyPriorityScoring({ apartment: home(4, { metroDistanceMinutes: 40 }), matchScore: 60 } as HomeMatchResult, metro).rankingScore ?? 0;
  assert.ok(byMetro > noMetro);
});
