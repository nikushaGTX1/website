import { normalizeApartmentStyle } from '../../utils/apartment-style';
import { HomeMatchProfile } from '../models/home-match-profile';
import { HomeMatchApartment, HomeMatchResult } from '../models/home-match-result';
import { listedUniversityMinutes } from '../../utils/universities';
import { budgetRangeUsd } from './mandatory-requirements';
import { parkingTypeLabel } from '../../utils/parking-cost';
import { distanceMatched, distancePoints, overBudgetPenalty } from './match-ranking';

/**
 * Velven Match scoring. One distance scale for everything (walkingDistanceScore), the client's
 * ranked priorities times their rank weight, general points for answers that are not ranked
 * (never for a feature a ranked priority already scores), and a bonus when several priorities
 * are met within an 8-minute walk. Price, neighbourhood and bedrooms are not points: they are
 * filters and sort keys (mandatory-requirements.ts, compareMatchOrder). All walking times are
 * the ones saved at upload (server, Google Routes); Velven Match never calls Google.
 */
const PRIORITY_MULTIPLIERS = [5, 4, 3, 2, 1] as const;

const PRIORITY_LABELS: Record<string, string> = {
  MetroNearby: 'Proximity to metro',
  OfficeNearby: 'Near my office',
  SchoolNearby: 'Proximity to school',
  KindergartenNearby: 'Proximity to kindergarten',
  GymNearby: 'Proximity to gym',
  ParkNearby: 'Proximity to park',
  UniversityNearby: 'Near my selected university',
  SupermarketNearby: 'Everyday services (supermarket, pharmacy)',
  PharmacyNearby: 'Everyday services (supermarket, pharmacy)',
  EverydayServicesNearby: 'Everyday services (supermarket, pharmacy)',
  PlaygroundNearby: "Children's or sports playground",
  PublicTransportNearby: 'Public transport (bus stop)',
  CafesNearby: 'Cafés, restaurants and meeting places',
  EntertainmentNearby: 'Bars and places to go out',
  Parking: 'Parking',
  QuietStreet: 'Quiet street',
  ModernStyle: 'Modern apartment',
  VintageStyle: 'Vintage apartment',
};

/** The style priority for each style answer ("What style do you like?"). */
export const STYLE_PRIORITY: Record<string, string> = { Modern: 'ModernStyle', Vintage: 'VintageStyle' };

/**
 * Priorities measured as a walk. They are "matched" only within 8 minutes (match-ranking.config.ts);
 * every other priority (balcony, parking, quiet street...) is matched when it is true.
 */
const DISTANCE_PRIORITIES = new Set([
  'MetroNearby', 'OfficeNearby', 'SchoolNearby', 'KindergartenNearby', 'GymNearby', 'ParkNearby', 'UniversityNearby',
  'SupermarketNearby', 'PharmacyNearby', 'EverydayServicesNearby', 'PlaygroundNearby',
  'PublicTransportNearby', 'CafesNearby', 'EntertainmentNearby',
]);

/** Older saved searches: merged codes map to the one that replaced them; removed codes are dropped. */
const MERGED_PRIORITIES: Record<string, string> = {
  PlaygroundOrSportsFieldNearby: 'PlaygroundNearby',
  CafesOrCoworkingNearby: 'CafesNearby',
  CafesAndRestaurantsNearby: 'CafesNearby',
  MeetingPlacesNearby: 'CafesNearby',
  StudySpacesNearby: 'CafesNearby',
};
const REMOVED_PRIORITIES = new Set(['ClinicNearby', 'CityCenterNearby', 'SelectedLocationNearby', 'CompanyLeaseAvailable']);

/** The client's ranked priorities (top 5) in today's codes, without duplicates. */
export function rankedPriorities(profile: HomeMatchProfile): string[] {
  const codes = (profile.topPriorities || [])
    .map((code) => MERGED_PRIORITIES[code] || code)
    .filter((code) => !REMOVED_PRIORITIES.has(code));
  return codes.filter((code, index) => codes.indexOf(code) === index).slice(0, 5);
}

/**
 * Somewhere to work from home: a home office the owner ticked, or a spare room
 * (more rooms than bedrooms plus a living room, or more bedrooms than the client needs).
 */
export function hasWorkspace(apartment: HomeMatchApartment, profile?: Pick<HomeMatchProfile, 'bedrooms'>): boolean {
  if (apartment.hasHomeOfficeSpace || hasTag(apartment, 'Home office')) return true;
  const rooms = apartment.rooms ?? 0;
  const bedrooms = apartment.bedrooms ?? 0;
  if (rooms > 0 && bedrooms > 0 && rooms - bedrooms >= 2) return true;
  return !!profile?.bedrooms && bedrooms > profile.bedrooms;
}

/**
 * The one distance scale used everywhere (priorities and general points alike), from
 * match-ranking.config.ts: 0-3 min 5 · 4-8 min 4 · 9-12 min 3 · 13-15 min 2 · 16-18 min 1 · farther or unknown 0.
 */
export function walkingDistanceScore(minutes?: number): number {
  return distancePoints(minutes);
}

export function parkingScore(apartment: HomeMatchApartment): number {
  // Listings uploaded from the site carry an explicit "Parking score: N" tag.
  const tagged = /parking score:\s*([0-5])/i.exec(apartment.description || '');
  if (tagged) return Number(tagged[1]);
  const condition = `${apartment.parkingCondition || ''} ${apartment.description || ''}`
    .replace(/[^a-z]/gi, '')
    .toLowerCase();
  const scores: Record<string, number> = {
    garage: 5,
    privatecourtyard: 4,
    courtyardwithbarrier: 3,
    streetparking: 2,
    courtyardwithoutbarrier: 1,
    difficultparking: 0,
    yellowbarrier: 4,
    parkingspacewithayellowbarrier: 4,
    remotecontrolledyardbarrier: 3,
    parkingintheyardwitharemotecontrolledbarrier: 3,
    adjacenttobuilding: 2,
    parkingadjacenttothebuilding: 2,
  };
  const matchedType = Object.keys(scores).find((type) => condition.includes(type));
  if (matchedType) return scores[matchedType];
  return 0;
}

/**
 * The home has its own parking (garage, courtyard, private spot). Street parking or
 * "parking is difficult" is not parking that comes with the home, even with the box ticked.
 */
export function hasPrivateParking(apartment: HomeMatchApartment): boolean {
  const type = parkingTypeLabel({ description: apartment.description ?? '', parkingCondition: apartment.parkingCondition ?? '' });
  if (type === 'Street parking' || type === 'Parking is difficult') return false;
  return !!apartment.hasParking || parkingScore(apartment) >= 3;
}

function hasTag(apartment: HomeMatchApartment, tag: string): boolean {
  // Escape the label and keep \s as a regex class: in a template string "\s" collapses to "s".
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${escaped}:\\s*yes`, 'i').test(apartment.description || '');
}

/** Arithmetic mean of the walks that were measured (the same rule for every group of places). */
function meanMinutes(...values: Array<number | null | undefined>): number | undefined {
  const known = values.filter((value): value is number => typeof value === 'number' && value >= 0);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : undefined;
}

/** Cafés, restaurants and meeting places: mean of the café and restaurant walks (whichever exist). */
export function cafesMinutes(apartment: HomeMatchApartment): number | undefined {
  return meanMinutes(apartment.cafeDistanceMinutes, apartment.restaurantDistanceMinutes);
}

/** Arithmetic mean of the supermarket and pharmacy walks; uses whichever exists if only one is measured. */
export function everydayServicesMinutes(apartment: HomeMatchApartment): number | undefined {
  return meanMinutes(apartment.groceryDistanceMinutes, apartment.pharmacyDistanceMinutes);
}

/**
 * Saved walking minutes to a fixed destination ("university:iliauni"), measured by the server
 * with Google Routes when the listing was uploaded. Undefined means "not available".
 */
export function savedDestinationMinutes(apartment: HomeMatchApartment, key: string): number | undefined {
  try {
    const saved = JSON.parse(apartment.destinationWalkingMinutes || 'null') as Record<string, unknown> | null;
    const minutes = saved?.[key];
    return typeof minutes === 'number' && minutes >= 0 ? minutes : undefined;
  } catch {
    return undefined;
  }
}

/** Walking minutes to the student's chosen university; undefined when none was chosen or measured. */
export function chosenUniversityMinutes(apartment: HomeMatchApartment, profile: HomeMatchProfile): number | undefined {
  if (profile.studentUniversityMode !== 'NearUniversity' || !profile.studentUniversityId) return undefined;
  return savedDestinationMinutes(apartment, 'university:' + profile.studentUniversityId);
}

/**
 * Minutes to the client's office, from the listing's saved map point and the office point
 * the client marked: straight-line km x 12 (about 5 km/h). No Google request (an office is
 * the client's own point, so no route to it can be saved at upload).
 */
export function officeWalkingMinutes(apartment: HomeMatchApartment, profile: HomeMatchProfile): number | undefined {
  const lat = Number(apartment.propertyLatitude ?? apartment.latitude);
  const lng = Number(apartment.propertyLongitude ?? apartment.longitude);
  const toLat = Number(profile.officeLatitude);
  const toLng = Number(profile.officeLongitude);
  if (profile.officeLatitude == null || profile.officeLongitude == null) return undefined;
  if (![lat, lng, toLat, toLng].every(Number.isFinite) || (!lat && !lng)) return undefined;
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const h = Math.sin(rad(toLat - lat) / 2) ** 2 + Math.cos(rad(lat)) * Math.cos(rad(toLat)) * Math.sin(rad(toLng - lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h)) * 12;
}

/**
 * Walking minutes behind a distance priority: only walks measured by the server at upload
 * (the office from the two map points). Nothing measured = not available (0 points).
 */
export function priorityMinutes(priority: string, apartment: HomeMatchApartment, profile: HomeMatchProfile): number | undefined {
  switch (priority) {
    case 'MetroNearby':
      return apartment.metroDistanceMinutes ?? undefined;
    case 'OfficeNearby':
      return officeWalkingMinutes(apartment, profile);
    case 'SchoolNearby':
      return apartment.schoolDistanceMinutes ?? undefined;
    case 'KindergartenNearby':
      return apartment.kindergartenDistanceMinutes ?? undefined;
    case 'GymNearby':
      return apartment.gymDistanceMinutes ?? undefined;
    case 'ParkNearby':
      return apartment.parkDistanceMinutes ?? undefined;
    case 'PlaygroundNearby':
      // Children's or sports playground: the nearest playground (Google "playground").
      return apartment.playgroundDistanceMinutes ?? undefined;
    case 'UniversityNearby':
      // The chosen campus when the student picked one, else the nearest listed university.
      return profile.studentUniversityMode === 'NearUniversity'
        ? chosenUniversityMinutes(apartment, profile)
        : listedUniversityMinutes(apartment);
    case 'SupermarketNearby':
    case 'PharmacyNearby':
    case 'EverydayServicesNearby':
      return everydayServicesMinutes(apartment);
    case 'PublicTransportNearby':
      return apartment.busStopDistanceMinutes ?? undefined;
    case 'CafesNearby':
      return cafesMinutes(apartment);
    case 'EntertainmentNearby':
      // Bars, night clubs, cinemas: the mean walk saved at upload.
      return apartment.entertainmentDistanceMinutes ?? undefined;
    default:
      return undefined;
  }
}

function yes(value: boolean | undefined | null): number {
  return value ? 5 : 0;
}

/** 0-5 points for one priority (before its rank weight). */
export function scorePriority(priority: string, apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  if (DISTANCE_PRIORITIES.has(priority)) return walkingDistanceScore(priorityMinutes(priority, apartment, profile));
  switch (priority) {
    case 'Parking':
      return parkingScore(apartment);
    case 'QuietStreet':
      return yes(apartment.isQuietStreet || hasTag(apartment, 'Quiet street'));
    case 'Workspace':
      return yes(hasWorkspace(apartment, profile));
    case 'BalconyOrTerrace':
      return yes(apartment.hasBalcony);
    case 'MultipleBathrooms':
      return yes((apartment.bathrooms ?? 0) >= 2);
    case 'SecurityOrConcierge':
      return yes(hasTag(apartment, 'Security or concierge'));
    case 'ModernMaintainedBuilding':
      return yes(hasTag(apartment, 'Modern building'));
    case 'IsolatedBedrooms':
      return yes(hasTag(apartment, 'Isolated bedrooms'));
    case 'AwayFromNightlife':
      return yes(hasTag(apartment, 'Away from nightlife') || apartment.isQuietStreet);
    case 'ModernStyle':
      return yes(normalizeApartmentStyle(apartment.apartmentStyle) === 'Modern');
    case 'VintageStyle':
      return yes(normalizeApartmentStyle(apartment.apartmentStyle) === 'Vintage');
    default:
      return 0;
  }
}

/**
 * Matched (priority bonus, discount zone, "$N less" badge): a walk of 8 minutes or less, or (for
 * priorities that are not a distance) the feature is there. A 12-minute park is points, not a "match".
 */
function priorityMatched(priority: string, apartment: HomeMatchApartment, profile: HomeMatchProfile): boolean {
  if (DISTANCE_PRIORITIES.has(priority)) return distanceMatched(priorityMinutes(priority, apartment, profile));
  if (priority === 'Parking') return parkingScore(apartment) === 5;
  return scorePriority(priority, apartment, profile) > 0;
}

/** How many of the client's ranked priorities (up to 5) this home matches. */
export function matchedPriorityCount(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  return rankedPriorities(profile).filter((priority) => priorityMatched(priority, apartment, profile)).length;
}

/** +3 / +6 / +10 / +15 when 2 / 3 / 4 / 5 ranked priorities are matched. */
export function priorityMatchBonus(matched: number): number {
  return matched >= 5 ? 15 : matched === 4 ? 10 : matched === 3 ? 6 : matched === 2 ? 3 : 0;
}

/**
 * General points: answers the client gave that are not ranked priorities. No rank weight,
 * the same distance scale, and never for a feature a ranked priority already scores
 * (Athlete + "Gym" ranked: only the priority counts).
 */
export function generalScore(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  const ranked = new Set(rankedPriorities(profile));
  const lifestyles = new Set(profile.lifestyles);
  const transport = new Set(profile.transportation);
  let points = 0;

  // Style the client chose (Modern or Vintage) and the listing has: +5, unless the client
  // ranked it as a priority (then only the priority counts, with its rank weight).
  const stylePriority = STYLE_PRIORITY[profile.apartmentStyle || ''];
  if (stylePriority && !ranked.has(stylePriority) && normalizeApartmentStyle(apartment.apartmentStyle) === profile.apartmentStyle) {
    points += 5;
  }

  // Car: the parking's own quality points (garage 5, private yard 4, barrier yard 3...), no weight.
  if (transport.has('Car') && !ranked.has('Parking')) points += parkingScore(apartment);
  if (transport.has('Car') && profile.carFuelType === 'Electric') {
    points += walkingDistanceScore(apartment.evChargerDistanceMinutes ?? undefined);
  }

  // Metro not ranked: for metro users, and students who chose "Metro flexibility". Once.
  if (!ranked.has('MetroNearby') && (transport.has('Metro') || (lifestyles.has('Student') && profile.studentUniversityMode === 'NearMetro'))) {
    points += walkingDistanceScore(apartment.metroDistanceMinutes ?? undefined);
  }

  // Work at home: one workspace bonus for "I work from home" or "business from home".
  const wantsWorkspace =
    lifestyles.has('RemoteWorker') || (lifestyles.has('BusinessProfessional') && profile.businessMode === 'HomeBusiness');
  if (wantsWorkspace && !ranked.has('Workspace') && hasWorkspace(apartment, profile)) points += 6;

  if (lifestyles.has('QuietLifestyle') && !ranked.has('QuietStreet') && (apartment.isQuietStreet || hasTag(apartment, 'Quiet street'))) {
    points += 6;
  }

  // Sporty: gym and park walks, unless that one is ranked.
  if (lifestyles.has('Athlete')) {
    if (!ranked.has('GymNearby')) points += walkingDistanceScore(apartment.gymDistanceMinutes ?? undefined);
    if (!ranked.has('ParkNearby')) points += walkingDistanceScore(apartment.parkDistanceMinutes ?? undefined);
  }

  // Student who did not answer which university: the nearest listed one, unless ranked.
  if (lifestyles.has('Student') && !profile.studentUniversityMode && !ranked.has('UniversityNearby')) {
    points += walkingDistanceScore(listedUniversityMinutes(apartment));
  }

  if (lifestyles.has('SocialLifestyle') && !ranked.has('CafesNearby')) {
    points += walkingDistanceScore(cafesMinutes(apartment));
  }

  // Hosts guests: room for company, by floor area (bedrooms are a filter, not points).
  if (lifestyles.has('HostsGuests') && (apartment.sizeSquareMeters ?? 0) >= 80) {
    points += 5;
  }

  // Children: the nearer of school and kindergarten, leaving out whichever is ranked.
  if (profile.children > 0) {
    const walks = [
      ranked.has('SchoolNearby') ? undefined : apartment.schoolDistanceMinutes,
      ranked.has('KindergartenNearby') ? undefined : apartment.kindergartenDistanceMinutes,
    ].filter((value): value is number => typeof value === 'number' && value >= 0);
    if (walks.length) points += walkingDistanceScore(Math.min(...walks));
  }
  return points;
}

/** Dollars the home costs above the client's maximum (0 inside the budget or without one). */
export function budgetExcessUsd(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  const price = Number(apartment.price);
  const { max } = budgetRangeUsd(profile);
  if (!price || !max) return 0;
  return Math.max(0, Math.round(price - max));
}

/** Progressive over-budget penalty (match-ranking.config.ts): 5 points per started $50 ($50: 5, $250: 25). */
export function budgetExcessPenalty(excessUsd: number): number {
  return overBudgetPenalty(excessUsd);
}

/**
 * Velven Match ranking score. Strict filters (deal type, budget cap, bedrooms, pets) and the order
 * by neighbourhood come first (compareMatchOrder); inside a neighbourhood this score decides:
 *   priorities   0-5 points from the distance scale x rank weight 5/4/3/2/1     (0-75)
 *   general      answers that are not ranked, no weight, never double-counted
 *   bonus        +3/+6/+10/+15 when 2/3/4/5 priorities are matched (walk <= 8 min or the feature is there)
 *   over budget  minus 5 points per started $50 above the maximum
 */
export function applyPriorityScoring(result: HomeMatchResult, profile: HomeMatchProfile): HomeMatchResult {
  const apartment = result.apartment;
  const priorities = rankedPriorities(profile);
  const rawScores = priorities.map((priority) => scorePriority(priority, apartment, profile));
  const weightedScore = rawScores.reduce((total, score, index) => total + score * PRIORITY_MULTIPLIERS[index], 0);
  const matched = priorities.filter((priority) => priorityMatched(priority, apartment, profile)).length;
  const coverageBonus = priorityMatchBonus(matched);
  const general = generalScore(apartment, profile);
  const excess = budgetExcessUsd(apartment, profile);
  const priorityScore = weightedScore + general + coverageBonus;
  const priorityBreakdown = priorities.map((priority, index) => ({
    priority: PRIORITY_LABELS[priority] || priority.replace(/([a-z])([A-Z])/g, '$1 $2'),
    rank: index + 1,
    baseScore: rawScores[index],
    multiplier: PRIORITY_MULTIPLIERS[index],
    weightedPoints: rawScores[index] * PRIORITY_MULTIPLIERS[index],
  }));
  return {
    ...result,
    priorityScore,
    rankingScore: priorityScore - budgetExcessPenalty(excess),
    priorityBreakdown,
    priorityCoverageBonus: coverageBonus,
    // For the card: "Matches 3 of your 5 priorities, but exceeds your budget by $120."
    satisfiedPriorityCount: rawScores.filter((score) => score > 0).length,
    // Discount zone and "$N below your specified budget" badge (match-ranking.ts).
    matchedPriorityCount: matched,
    budgetExcessUsd: excess,
  };
}
