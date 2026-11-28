// Regression tests for Velven Match classification (run: npm run test:unit).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_HOME_MATCH_PROFILE, HomeMatchProfile } from '../models/home-match-profile';
import { HomeMatchApartment } from '../models/home-match-result';
import { explainHomeMatch } from './match-explanations';
import {
  budgetRangeUsd,
  maxRecommendedPriceUsd,
  petListLabel,
  petPermission,
  petsExplicitlyProhibited,
  selectedPets,
  evaluateMandatoryRequirements,
  withinBudgetCeiling,
  bedroomsAllowed,
} from './mandatory-requirements';

const rates = { usdGel: 2.7, usdEur: 0.92 };

function profile(overrides: Partial<HomeMatchProfile> = {}): HomeMatchProfile {
  return {
    ...EMPTY_HOME_MATCH_PROFILE,
    districts: ['Saburtalo'],
    childrenAgeGroups: [],
    transportation: ['Metro'],
    lifestyles: ['QuietLifestyle'],
    topPriorities: [],
    propertyGoal: 'Rent',
    budgetMin: 500,
    budgetMax: 1500,
    currency: 'USD',
    bedrooms: 1,
    rentalDuration: 'TwelveMonths',
    moveInTiming: 'Immediately',
    ...overrides,
  };
}

function apartment(overrides: Partial<HomeMatchApartment> = {}): HomeMatchApartment {
  return {
    id: 1,
    title: 'Apartment for rent',
    description: 'Deal: For Rent',
    price: 1000,
    district: 'Saburtalo',
    bedrooms: 1,
    isPetFriendly: true,
    ...overrides,
  } as HomeMatchApartment;
}

test('match explanations connect confirmed pet permission and park access to the saved dog preference', () => {
  const p = profile({ hasPet: true, petType: 'Dog', petTypes: ['Dog'] });
  const friendly = apartment({ parkDistanceMinutes: 5 });
  const insights = explainHomeMatch(friendly, p, rates, evaluateMandatoryRequirements(friendly, p, rates));
  assert.ok(insights.some(item => item.title === 'Pet-friendly home' && item.reason === 'Your dog is welcome'));
  assert.ok(insights.some(item => item.reason === 'To walk your dog' && item.meta === '5 min'));

  const unconfirmed = apartment({ isPetFriendly: false, parkDistanceMinutes: 5 });
  const otherInsights = explainHomeMatch(unconfirmed, p, rates, evaluateMandatoryRequirements(unconfirmed, p, rates));
  assert.ok(!otherInsights.some(item => item.title === 'Pet-friendly home' || item.reason === 'To walk your dog'));
});

// VELVEN-002: a GEL budget must be converted before comparing with USD prices.
test('VELVEN-002: $3,600 home is over a GEL 4,500 maximum', () => {
  const p = profile({ currency: 'GEL', budgetMin: 0, budgetMax: 4500 });
  assert.equal(withinBudgetCeiling(3600, p, rates), false);
  assert.ok(Math.abs((budgetRangeUsd(p, rates).max ?? 0) - 4500 / 2.7) < 0.01);
});

test('VELVEN-002: $1,500 home is within a GEL 4,500 maximum', () => {
  const p = profile({ currency: 'GEL', budgetMin: 0, budgetMax: 4500 });
  assert.equal(withinBudgetCeiling(1500, p, rates), true);
});

// VELVEN-016: homes below the minimum are not exact matches.
test('VELVEN-016: $850 home is an alternative for a $1,300–1,500 budget', () => {
  const p = profile({ budgetMin: 1300, budgetMax: 1500 });
  const result = evaluateMandatoryRequirements(apartment({ price: 850 }), p, rates);
  assert.equal(result.status, 'alternative');
  assert.ok(result.mismatches.some((note) => note.startsWith('Budget')));
});

test('VELVEN-016: $1,400 home is an exact match for a $1,300–1,500 budget', () => {
  const p = profile({ budgetMin: 1300, budgetMax: 1500 });
  assert.equal(evaluateMandatoryRequirements(apartment({ price: 1400 }), p, rates).status, 'exact');
});

// VELVEN-001: a dog owner never gets a not-pet-friendly home as an exact match.
test('VELVEN-001: not-pet-friendly home is excluded for a dog owner', () => {
  const p = profile({ hasPet: true, petType: 'Dog' });
  const result = evaluateMandatoryRequirements(apartment({ isPetFriendly: false }), p, rates);
  assert.equal(result.status, 'alternative');
  assert.ok(result.mismatches.some((note) => note.startsWith('Pets')));
});

test('VELVEN-001: pet-friendly home stays exact for a dog owner', () => {
  const p = profile({ hasPet: true, petType: 'Dog' });
  assert.equal(evaluateMandatoryRequirements(apartment({ isPetFriendly: true }), p, rates).status, 'exact');
});

// VELVEN-028: a home outside the selected district is never an exact match.
test('VELVEN-028: Vake home is an alternative when Saburtalo was chosen', () => {
  const result = evaluateMandatoryRequirements(apartment({ district: 'Vake' }), profile(), rates);
  assert.equal(result.status, 'alternative');
  assert.ok(result.mismatches.some((note) => note.startsWith('Location')));
});

// Budget excess: $2,000+ -> +$300, $1,000-$1,999 -> +$200, below $1,000 -> +$150.
for (const [max, ceiling] of [[900, 1050], [999, 1149], [1000, 1200], [1400, 1600], [1999, 2199], [2000, 2300], [3000, 3300]]) {
  test(`budget $${max}: ceiling is $${ceiling}`, () => {
    assert.equal(maxRecommendedPriceUsd(max, 'Rent'), ceiling);
    const p = profile({ budgetMin: 0, budgetMax: max });
    assert.equal(withinBudgetCeiling(ceiling, p, rates), true);
    assert.equal(withinBudgetCeiling(ceiling + 1, p, rates), false);
  });
}

test('purchases keep their exact maximum (the excess table is for rentals)', () => {
  assert.equal(maxRecommendedPriceUsd(100000, 'Buy'), 100000);
  assert.equal(withinBudgetCeiling(100001, profile({ propertyGoal: 'Buy', budgetMin: 0, budgetMax: 100000 }), rates), false);
});

test('GEL budget equal to $1,000 gets the $200 tolerance', () => {
  assert.equal(withinBudgetCeiling(1200, profile({ currency: 'GEL', budgetMin: 0, budgetMax: 2700 }), rates), true);
  assert.equal(withinBudgetCeiling(1201, profile({ currency: 'GEL', budgetMin: 0, budgetMax: 2700 }), rates), false);
});

test('over-budget rental is not exact and reports the extra monthly amount', () => {
  const result = evaluateMandatoryRequirements(apartment({ price: 1600 }), profile({ budgetMin: 0, budgetMax: 1400 }), rates);
  assert.equal(result.status, 'confirm');
  assert.equal(result.overBudgetUsd, 200);
  assert.ok(result.confirmations.includes('Budget: $200/month above your maximum of $1,400'));
});

test('home at the maximum is within budget', () => {
  const result = evaluateMandatoryRequirements(apartment({ price: 1400 }), profile({ budgetMin: 0, budgetMax: 1400 }), rates);
  assert.equal(result.status, 'exact');
  assert.equal(result.overBudgetUsd, 0);
});

// Pets: multi-select, dog size, explicit prohibition vs. unconfirmed permission.
test('dog and cat: a "no cats" listing is prohibited', () => {
  const p = profile({ hasPet: true, petType: 'Dog', petTypes: ['Dog', 'Cat'], dogSize: 'Medium' });
  const listing = apartment({ description: 'Deal: For Rent | No cats', isPetFriendly: true });
  assert.equal(petsExplicitlyProhibited(listing, p), true);
  assert.equal(evaluateMandatoryRequirements(listing, p, rates).status, 'alternative');
});

test('large dog: "small dogs only" is prohibited, small dog is allowed', () => {
  const listing = apartment({ description: 'Small dogs only', isPetFriendly: true });
  assert.equal(petPermission(listing, ['Dog'], 'Large'), 'prohibited');
  // Pet friendly with no "Pet sizes" line: every size is welcome.
  assert.equal(petPermission(listing, ['Dog'], 'Small'), 'allowed');
  const sized = apartment({ description: 'Small dogs only | Pet sizes: Small', isPetFriendly: true });
  assert.equal(petPermission(sized, ['Dog'], 'Small'), 'allowed');
});

test('unticked pet-friendly box means pets are not allowed (shown as "Pets: No")', () => {
  const p = profile({ hasPet: true, petType: 'Cat', petTypes: ['Cat'] });
  const listing = apartment({ isPetFriendly: false });
  assert.equal(petsExplicitlyProhibited(listing, p), true);
  assert.equal(evaluateMandatoryRequirements(listing, p, rates).status, 'alternative');
});

test('pet type and size lines from the upload form decide who matches', () => {
  const listing = apartment({ isPetFriendly: true, description: 'Deal: For Rent | Pets allowed: Dog | Pet sizes: Small, Medium' });
  assert.equal(petPermission(listing, ['Dog'], 'Medium'), 'allowed');
  assert.equal(petPermission(listing, ['Dog'], 'Large'), 'prohibited');
  assert.equal(petPermission(listing, ['Cat']), 'prohibited');
});

test('no pets: pet rules do not apply', () => {
  const p = profile({ hasPet: false, petType: 'None', petTypes: [] });
  assert.equal(evaluateMandatoryRequirements(apartment({ description: 'No pets' }), p, rates).status, 'exact');
});

test('older profiles with a single petType still work', () => {
  assert.deepEqual(selectedPets(profile({ hasPet: true, petType: 'Dog' })), ['Dog']);
  assert.equal(petListLabel(['Dog', 'Cat']), 'dog and cat');
});

test('bedrooms are strict: never fewer than requested, at most 3 more', () => {
  const single = profile({ bedrooms: 2, bedroomChoices: [2] });
  for (const bedrooms of [2, 3, 4, 5]) assert.equal(bedroomsAllowed(apartment({ bedrooms }), single), true, String(bedrooms));
  for (const bedrooms of [1, 6]) assert.equal(bedroomsAllowed(apartment({ bedrooms }), single), false, String(bedrooms));
  assert.equal(evaluateMandatoryRequirements(apartment({ bedrooms: 1 }), single, rates).status, 'alternative');

  const several = profile({ bedrooms: 1, bedroomChoices: [1, 2, 4] });
  for (const bedrooms of [1, 3, 7]) assert.equal(bedroomsAllowed(apartment({ bedrooms }), several), true, String(bedrooms));

  // A studio counts as 1 bedroom: a studio request allows studios and up to 4 bedrooms,
  // and a studio listing fits a 1-bedroom request.
  const studio = profile({ bedrooms: 0, bedroomChoices: [0] });
  for (const bedrooms of [0, 1, 4]) assert.equal(bedroomsAllowed(apartment({ bedrooms }), studio), true, String(bedrooms));
  assert.equal(bedroomsAllowed(apartment({ bedrooms: 5 }), studio), false);
  assert.equal(bedroomsAllowed(apartment({ bedrooms: 0 }), profile({ bedrooms: 1, bedroomChoices: [1] })), true);
  assert.equal(bedroomsAllowed(apartment({ bedrooms: 0 }), profile({ bedrooms: 2, bedroomChoices: [2] })), false);
  assert.equal(bedroomsAllowed(apartment({ bedrooms: 8 }), several), false);

  // Older saved profiles only had `bedrooms`.
  assert.equal(evaluateMandatoryRequirements(apartment({ bedrooms: 1 }), profile({ bedrooms: 2 }), rates).status, 'alternative');
});

test('"Immediately" accepts a home that is free within the next week, not later', () => {
  const inDays = (days: number) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const p = profile({ moveInTiming: 'Immediately' });
  assert.equal(evaluateMandatoryRequirements(apartment({ availableFrom: inDays(1) }), p, rates).status, 'exact');
  assert.equal(evaluateMandatoryRequirements(apartment({ availableFrom: inDays(6) }), p, rates).status, 'exact');
  // Free later: still listed (not hidden), below homes that are free now, labelled with the date.
  const later = evaluateMandatoryRequirements(apartment({ availableFrom: inDays(20) }), p, rates);
  assert.equal(later.status, 'confirm');
  assert.ok(later.confirmations.some((note) => note.startsWith('Available from ')));
});

test('flexible dates accept stated availability while area and occupant limits stay mandatory', () => {
  assert.equal(evaluateMandatoryRequirements(apartment({ availableFrom: '2030-01-01' }), profile({ moveInTiming: 'Flexible' })).status, 'exact');
  assert.equal(evaluateMandatoryRequirements(apartment({ sizeSquareMeters: 60 }), profile({ minSize: 80 })).status, 'alternative');
  assert.equal(evaluateMandatoryRequirements(apartment({ maxOccupants: 1 }), profile({ adults: 2 })).status, 'alternative');
  assert.equal(evaluateMandatoryRequirements(apartment({ city: 'Batumi' }), profile()).status, 'alternative');
});

test('buyer condition uses the existing listing tag and excludes unknown conditions', () => {
  const buyer = profile({ propertyGoal: 'Buy', propertyConditions: ['WhiteFrame'] });
  assert.equal(evaluateMandatoryRequirements(apartment({ description: 'Deal: Sale | Condition: White frame' }), buyer).status, 'exact');
  assert.equal(evaluateMandatoryRequirements(apartment({ description: 'Deal: Sale | Condition: Black frame' }), buyer).status, 'alternative');
  assert.equal(evaluateMandatoryRequirements(apartment({ description: 'Deal: Sale' }), buyer).status, 'alternative');
});
