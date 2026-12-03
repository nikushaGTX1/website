import { DogSize, HomeMatchProfile, PetKind } from '../models/home-match-profile';
import { listingHomeType, wantedHomeTypes } from '../../utils/listing-home-type';
import { HomeMatchApartment } from '../models/home-match-result';
import { answerLabel, selectedBedrooms } from './answer-labels';
import { inDiscountZone, matchTier, overBudgetCapUsd } from './match-ranking';
import { MATCH_RANKING_CONFIG } from './match-ranking.config';
import { chosenUniversityMinutes, matchedPriorityCount, rankedPriorities } from './priority-scoring';

/**
 * Velven Match pipeline:
 *   mandatory requirements -> filter -> uncertain requirements -> lifestyle ranking.
 * Lifestyle scores may only reorder homes inside a status group; they never promote a home
 * that fails a mandatory requirement.
 */
export type RequirementStatus = 'exact' | 'confirm' | 'alternative';

export interface RequirementEvaluation {
  status: RequirementStatus;
  /** Mandatory requirements the home clearly fails. */
  mismatches: string[];
  /** Requirements the listing does not let us verify. */
  confirmations: string[];
  /** USD per month above the typed maximum (rentals inside the tolerance); 0 when within budget. */
  overBudgetUsd: number;
}

const GEORGIAN_DISTRICTS: Record<string, string> = {
  'ვაკე': 'vake',
  'საბურთალო': 'saburtalo',
  'ვერა': 'vera',
  'მთაწმინდა': 'mtatsminda',
  'დიღომი': 'digomi',
  'დიდი დიღომი': 'didi digomi',
  'ისანი': 'isani',
  'ორთაჭალა': 'ortachala',
  'ჩუღურეთი': 'chugureti',
  'გლდანი': 'gldani',
  'ნაძალადევი': 'nadzaladevi',
  'დიდუბე': 'didube',
  'სამგორი': 'samgori',
  'კრწანისი': 'krtsanisi',
  'ავლაბარი': 'avlabari',
  'სოლოლაკი': 'sololaki',
  'ვაშლიჯვარი': 'vashlijvari',
  'ლისი': 'lisi',
  'ბაგები': 'bagebi',
  'წყნეთი': 'tskneti',
  'ნუცუბიძე': 'nutsubidze',
  'დიღმის მასივი': 'digomi massive',
  'გლდანულა': 'gldanula',
  'ვარკეთილი': 'varketili',
};

function normalizeDistrict(value: string | undefined | null): string {
  const raw = (value || '').trim().toLowerCase();
  if (!raw) return '';
  const georgian = GEORGIAN_DISTRICTS[raw];
  if (georgian) return georgian;
  // Georgian names not in the list above stay readable instead of turning into "".
  if (/[Ⴀ-ჿ]/.test(raw)) return 'ka:' + raw;
  return raw
    .replace(/dighomi/g, 'digomi')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Profile values such as "DidiDighomi" arrive without spaces; make them comparable. */
function normalizeProfileDistrict(value: string): string {
  return normalizeDistrict(value.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

function insidePolygon(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || Number.EPSILON) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function displayDistrict(value: string): string {
  return value.replace(/([a-z])([A-Z])/g, '$1 $2');
}

type Check = 'pass' | 'fail' | 'unknown';

/** Within nearUniversityMinutes' walk (measured at upload) of the university the student chose. */
export function nearOwnUniversity(apartment: HomeMatchApartment, profile: HomeMatchProfile): boolean {
  if (profile.studentUniversityMode !== 'NearUniversity' || !profile.studentUniversityId) return false;
  const minutes = chosenUniversityMinutes(apartment, profile);
  return minutes !== undefined && minutes <= MATCH_RANKING_CONFIG.nearUniversityMinutes;
}

function checkLocation(apartment: HomeMatchApartment, profile: HomeMatchProfile): Check {
  if (profile.locationFlexible) return 'pass';
  const wanted = profile.districts
    .filter((district) => district !== 'SelectOnMap')
    .map(normalizeProfileDistrict)
    .filter(Boolean);
  const polygon = profile.selectedMapArea;
  if (!wanted.length && !polygon) return 'pass';

  const district = normalizeDistrict(apartment.district);
  if (district && wanted.includes(district)) return 'pass';
  // A student who wants to live near their own university: a home within a short walk of that
  // campus fits, whichever district it is in (Saburtalo chosen, Ilia University is in Vake).
  if (nearOwnUniversity(apartment, profile)) return 'pass';
  // A listing in another named area (e.g. "ლისი" for a Vake search) is outside the search.

  if (polygon?.coordinates?.[0]?.length) {
    const lat = Number(apartment.propertyLatitude ?? apartment.latitude);
    const lng = Number(apartment.propertyLongitude ?? apartment.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      if (insidePolygon(lng, lat, polygon.coordinates[0])) return 'pass';
    } else if (!district) {
      return 'unknown';
    }
  }
  if (!district) {
    // Without a district, the address may still name the wanted area.
    const address = normalizeDistrict(apartment.address);
    if (address && wanted.some((item) => address.includes(item))) return 'pass';
    return polygon ? 'fail' : 'unknown';
  }
  return 'fail';
}

function checkBedrooms(apartment: HomeMatchApartment, profile: HomeMatchProfile): Check {
  // A studio (exactly 0) counts as 1 bedroom, both in the request and in the listing.
  const wanted = selectedBedrooms(profile)
    .filter((count) => Number.isFinite(count) && count >= 0)
    .map((count) => (count === 0 ? 1 : count));
  // Empty = "Let AI decide" or not asked (purchase flow may skip it).
  if (!wanted.length) return 'pass';
  if (apartment.bedrooms === null || apartment.bedrooms === undefined) return 'unknown';
  const raw = Number(apartment.bedrooms);
  // A broken count (negative, not a number) is not verifiable: shown as "confirm", never as a studio.
  if (!Number.isFinite(raw) || raw < 0) return 'unknown';
  const count = raw === 0 ? 1 : raw;
  // Strict: never fewer than requested, at most 3 more (2 requested: 2-5). Same rule in the API (BedroomRule).
  return count >= Math.min(...wanted) && count <= Math.max(...wanted) + 3 ? 'pass' : 'fail';
}

/** Strict bedroom filter, applied before ranking: a home with too few (or 4+ extra) bedrooms never appears. */
export function bedroomsAllowed(apartment: HomeMatchApartment, profile: HomeMatchProfile): boolean {
  return checkBedrooms(apartment, profile) !== 'fail';
}

/** "2", "4+", or "1/2/4+" for mismatch messages. */
function wantedBedroomsText(profile: HomeMatchProfile): string {
  const wanted = selectedBedrooms(profile);
  if (wanted.length === 1) return `${wanted[0]}${wanted[0] >= 4 ? '+' : ''}`;
  return wanted.map((choice) => (choice >= 4 ? '4+' : String(choice))).join('/');
}

/** Roughly how many months the user intends to stay, for comparing against a listing's minimum lease. */
const REQUESTED_STAY_MONTHS: Record<string, number> = {
  ThreeToFiveMonths: 3,
  SixMonths: 6,
  TwelveMonths: 12,
  MoreThanTwelveMonths: 12,
};

/** The listing's own minimum lease term, parsed from "Minimum 6 months" / "Minimum 12 months". */
function listingMinimumMonths(apartment: HomeMatchApartment): number | null {
  const match = /(\d+)\s*month/i.exec(apartment.minimumRentalPeriod || '');
  return match ? Number(match[1]) : null;
}

/** "1 year", "2 years", "6 months" for the minimum-lease message. */
function leaseTermLabel(months: number): string {
  if (months % 12 === 0) return months === 12 ? '1 year' : `${months / 12} years`;
  return months === 1 ? '1 month' : `${months} months`;
}

function checkRentalDuration(apartment: HomeMatchApartment, profile: HomeMatchProfile): Check {
  if (profile.propertyGoal !== 'Rent') return 'pass';
  const minimum = listingMinimumMonths(apartment);
  if (minimum === null) return 'pass'; // listing has no stated minimum lease
  const requested = profile.rentalDuration ? REQUESTED_STAY_MONTHS[profile.rentalDuration] : undefined;
  if (requested === undefined) return 'unknown'; // "I do not know yet" or not answered
  return requested >= minimum ? 'pass' : 'fail';
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Days a home may still be occupied and count as available "immediately". Same in the API. */
export const IMMEDIATE_MOVE_IN_GRACE_DAYS = 7;

/** The date the user wants to move in by, or null when they have no fixed timing (Flexible/unanswered). */
function requestedMoveInDate(profile: HomeMatchProfile): string | null {
  switch (profile.moveInTiming) {
    case 'Immediately':
      // "Immediately" still fits a home that is free within the next week.
      return addDaysIso(IMMEDIATE_MOVE_IN_GRACE_DAYS);
    case 'WithinOneWeek':
      return addDaysIso(7);
    case 'WithinOneMonth':
      return addDaysIso(30);
    case 'SpecificDate':
      return profile.moveInDate?.trim() || null;
    default:
      return null; // 'Flexible' or not answered: no availability constraint
  }
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  იანვ: 1, თებერვ: 2, მარტ: 3, აპრილ: 4, მაის: 5, ივნის: 6, ივლის: 7, აგვისტ: 8, სექტემბ: 9, ოქტომბ: 10, ნოემბ: 11, დეკემბ: 12,
};

/**
 * When the home is free (yyyy-mm-dd): the listing's date field, else the upload form's
 * "Available from:" tag, else a date written in the description ("free from 18 December",
 * "18 დეკემბრიდან"). Null when nothing says, which counts as available now.
 */
const RU_MONTHS: Record<string, number> = {
  январ: 1, феврал: 2, март: 3, апрел: 4, ма: 5, июн: 6, июл: 7, август: 8, сентябр: 9, октябр: 10, ноябр: 11, декабр: 12,
};

/**
 * Only a month is written ("ბინა თავისუფლდება იანვარში", "available in January",
 * "освобождается в январе"): the home counts as free from the 1st of that month.
 */
function monthOnlyAvailability(text: string): string | null {
  let month: number | undefined;
  const ka = text.match(/(?:თავისუფლდება|გათავისუფლდება|თავისუფალი(?:ა| იქნება)|ხელმისაწვდომი(?:ა| იქნება))[^.!?\n|]{0,20}?(იანვ|თებერვ|მარტ|აპრილ|მაის|ივნის|ივლის|აგვისტ|სექტემბ|ოქტომბ|ნოემბ|დეკემბ)/)
    || text.match(/(იანვ|თებერვ|მარტ|აპრილ|მაის|ივნის|ივლის|აგვისტ|სექტემბ|ოქტომბ|ნოემბ|დეკემბ)\S*\s+(?:თავისუფლდება|გათავისუფლდება)/);
  if (ka) month = MONTHS[ka[1]];
  const en = !month && text.match(/(?:available|free|vacant)\s+(?:from|in|after|since|starting)\s+(?:early\s+|mid[- ]|late\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\b/i);
  if (en) month = MONTHS[en[1].toLowerCase()];
  const ru = !month && text.match(/(?:освобо[жд]\S*|свободн\S*|доступн\S*)\s+(?:с|в)\s+(январ|феврал|март|апрел|ма|июн|июл|август|сентябр|октябр|ноябр|декабр)[а-яё]*/i);
  if (ru) month = RU_MONTHS[ru[1].toLowerCase()];
  if (!month) return null;
  const now = new Date();
  // This month means now; a month already past this year means next year.
  if (month === now.getMonth() + 1) return null;
  const year = month < now.getMonth() + 1 ? now.getFullYear() + 1 : now.getFullYear();
  return year + '-' + String(month).padStart(2, '0') + '-01';
}

export function listingAvailableFrom(apartment: HomeMatchApartment): string | null {
  const field = apartment.availableFrom?.trim();
  if (field) return field.slice(0, 10);
  const text = `${apartment.description || ''}`;
  const tag = text.match(/(?:^|[|\r\n])\s*Available from:\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
  if (tag) return tag;
  const written =
    text.match(/(?:available|free|vacant)\s+(?:from|after|since)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)/i) ||
    text.match(/(\d{1,2})\s+(იანვ|თებერვ|მარტ|აპრილ|მაის|ივნის|ივლის|აგვისტ|სექტემბ|ოქტომბ|ნოემბ|დეკემბ)\S*\s*(?:დან|-დან)/);
  if (!written) return monthOnlyAvailability(text);
  const day = Number(written[1]);
  const key = Object.keys(MONTHS).find((name) => written[2].toLowerCase().startsWith(name));
  if (!key || day < 1 || day > 31) return null;
  const month = MONTHS[key];
  const now = new Date();
  // A month already past this year means next year.
  const year = month < now.getMonth() + 1 ? now.getFullYear() + 1 : now.getFullYear();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** "18 December" for labels. */
export function availableFromLabel(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00`);
  return Number.isNaN(date.getTime()) ? isoDate : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}

/** Not free by the client's move-in date: shown after homes that are, the soonest first. */
export function availabilityRank(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  if (checkAvailability(apartment, profile) !== 'fail') return 0;
  const from = listingAvailableFrom(apartment);
  return from ? new Date(`${from}T00:00:00`).getTime() : Number.MAX_SAFE_INTEGER;
}

function checkAvailability(apartment: HomeMatchApartment, profile: HomeMatchProfile): Check {
  if (profile.propertyGoal !== 'Rent') return 'pass';
  if (profile.moveInTiming === 'Flexible') return 'pass';
  const availableFrom = listingAvailableFrom(apartment);
  if (!availableFrom) return 'pass'; // no stated availability date: assumed available now
  const requested = requestedMoveInDate(profile);
  if (!requested) return 'unknown';
  // Both are ISO-ish date strings (yyyy-mm-dd...), so lexical comparison is also chronological.
  return availableFrom.slice(0, 10) <= requested ? 'pass' : 'fail';
}

/** Exchange rates used to compare a budget typed in GEL/EUR with listing prices (stored in USD). */
export interface BudgetRates {
  /** GEL per 1 USD */
  usdGel: number;
  /** EUR per 1 USD */
  usdEur: number;
}

export const DEFAULT_BUDGET_RATES: BudgetRates = { usdGel: 2.7, usdEur: 0.92 };

/**
 * Budget excess: how far above the client's maximum a home may cost and still appear (ranked
 * after every home inside the budget). Anything dearer is not shown.
 *   maximum $2,000 or more: +$300 · $1,000-$1,999: +$200 · below $1,000: +$150
 * ($2,000 -> up to $2,300; $1,000 -> $1,200; $900 -> $1,050). The API applies the same table
 * (RentalBudgetPolicy).
 */
export function budgetExcessLimitUsd(maxUsd: number): number {
  // Editable in match-ranking.config.ts (overBudget.cap).
  return overBudgetCapUsd(maxUsd);
}

/** Highest price (USD) Velven Match may show for a maximum budget (USD). Rentals only. */
export function maxRecommendedPriceUsd(maxUsd: number, goal?: HomeMatchProfile['propertyGoal']): number {
  // Cents precision, so a GEL budget converting to exactly $1,000 is not read as $1,000.0001.
  const max = Math.round(maxUsd * 100) / 100;
  // A purchase keeps its exact maximum (+$300 on $100,000 means nothing).
  if (goal !== 'Rent' || max <= 0) return max;
  return max + budgetExcessLimitUsd(max);
}

/** Converts an amount in the profile's currency to USD. */
export function toUsd(amount: number, currency: string, rates: BudgetRates = DEFAULT_BUDGET_RATES): number {
  if (currency === 'GEL') return amount / (rates.usdGel || DEFAULT_BUDGET_RATES.usdGel);
  if (currency === 'EUR') return amount / (rates.usdEur || DEFAULT_BUDGET_RATES.usdEur);
  return amount;
}

/** Converts a USD amount to the profile's currency (for explanations shown to the user). */
export function fromUsd(amountUsd: number, currency: string, rates: BudgetRates = DEFAULT_BUDGET_RATES): number {
  if (currency === 'GEL') return amountUsd * (rates.usdGel || DEFAULT_BUDGET_RATES.usdGel);
  if (currency === 'EUR') return amountUsd * (rates.usdEur || DEFAULT_BUDGET_RATES.usdEur);
  return amountUsd;
}

export function formatBudgetAmount(amount: number, currency: string): string {
  const symbol = currency === 'GEL' ? '₾' : currency === 'EUR' ? '€' : '$';
  return `${symbol}${Math.round(amount).toLocaleString('en-US')}`;
}

/** The selected budget range in USD; a 0 / empty bound means "no limit". */
export function budgetRangeUsd(
  profile: HomeMatchProfile,
  rates: BudgetRates = DEFAULT_BUDGET_RATES,
): { min: number | null; max: number | null } {
  const conversion = profile.budgetConversion;
  if (conversion && conversion.currency === profile.currency && conversion.min === profile.budgetMin &&
      conversion.max === profile.budgetMax && conversion.usdGel > 0 && conversion.usdEur > 0) rates = conversion;
  const min = Number(profile.budgetMin) > 0 ? toUsd(Number(profile.budgetMin), profile.currency, rates) : null;
  const max = Number(profile.budgetMax) > 0 ? toUsd(Number(profile.budgetMax), profile.currency, rates) : null;
  return { min, max };
}

/**
 * Hard budget filter: homes over the recommended ceiling (maxRecommendedPriceUsd) are not
 * shown at all. Homes below the minimum are kept but classified as alternatives.
 */
export function withinBudgetCeiling(
  priceUsd: number,
  profile: HomeMatchProfile,
  rates: BudgetRates = DEFAULT_BUDGET_RATES,
): boolean {
  const { max } = budgetRangeUsd(profile, rates);
  if (max === null || !priceUsd) return true;
  return priceUsd <= maxRecommendedPriceUsd(max, profile.propertyGoal) + 0.005;
}

/** Pets the user lives with. Older saved profiles only have petType/hasPet. */
export function selectedPets(profile: HomeMatchProfile): PetKind[] {
  if (profile.petTypes?.length) return [...new Set(profile.petTypes)];
  if (profile.petType && profile.petType !== 'None') return [profile.petType];
  return profile.hasPet ? ['Other'] : [];
}

export type PetPermission = 'allowed' | 'prohibited' | 'unconfirmed';

/**
 * One order for Velven Match results and Velven Discover, so both list the same homes in the
 * same sequence:
 *   1. neighbourhood: the chosen one, then the others from the nearest outwards
 *   2. fully matching homes, then ones with a detail to confirm with the owner (a price above the
 *      maximum is not such a detail: the price penalty in the score handles it)
 *   3. homes whose pet policy is unconfirmed last, then availability
 *   4. the ranking score: priority and lifestyle points minus the over-budget penalty, so a home
 *      that matches well beats one that only fits the budget (match-ranking.ts).
 */
export function compareMatchOrder(
  a: { status?: RequirementStatus; apartment: HomeMatchApartment; score: number; confirmations?: string[] },
  b: { status?: RequirementStatus; apartment: HomeMatchApartment; score: number; confirmations?: string[] },
  profile: HomeMatchProfile,
): number {
  const group = (item: typeof a) => {
    if (item.status === 'alternative') return 2;
    if (item.status !== 'confirm') return 0;
    // Only "above your maximum" to note: same group as the exact matches.
    // Only "above your maximum" or "in a nearby neighbourhood" to note: same group as exact matches.
    return item.confirmations && item.confirmations.every((note) => note.startsWith('Budget:') || note.startsWith('Location:')) ? 0 : 1;
  };
  return (
    // The chosen neighbourhood is the strictest order: a high score never lifts a home from a
    // farther district above a suitable one in the chosen district.
    locationRank(a.apartment, profile) - locationRank(b.apartment, profile) ||
    group(a) - group(b) ||
    petConfirmationRank(a.apartment, profile) - petConfirmationRank(b.apartment, profile) ||
    availabilityRank(a.apartment, profile) - availabilityRank(b.apartment, profile) ||
    b.score - a.score ||
    // Same fit: the cheaper home first.
    (Number(a.apartment.price) || 0) - (Number(b.apartment.price) || 0)
  );
}

/**
 * Location is the first sort key: homes in the districts (or map area) the client chose, then
 * ones whose area is unknown, then the other neighbourhoods from the nearest outwards. Inside
 * each neighbourhood the budget comes next (compareMatchOrder), then the points.
 */
export function locationRank(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  const check = checkLocation(apartment, { ...profile, locationFlexible: false });
  if (check === 'pass') return 0;
  // A perfect match next door competes with the chosen neighbourhood's homes.
  if (check === 'fail' && isNearbyPerfectMatch(apartment, profile)) return 0;
  if (check === 'unknown') return 1;
  // Outside the chosen districts: the closer to them, the higher (Didube first, then
  // Saburtalo before Lisi), not in an arbitrary order.
  const km = distanceToChosenDistricts(apartment, profile);
  return 2 + (km === undefined ? 0.99 : Math.min(km, 98) / 100);
}

/** Approximate centres of Tbilisi districts (lat, lng). */
const DISTRICT_CENTRES: Record<string, [number, number]> = {
  vake: [41.7105, 44.7585], saburtalo: [41.7275, 44.7524], vera: [41.7085, 44.7765], mtatsminda: [41.6955, 44.7895],
  bagebi: [41.7025, 44.7385], digomi: [41.7615, 44.7525], 'didi digomi': [41.7845, 44.7535], didube: [41.7445, 44.7795],
  chugureti: [41.7245, 44.8015], avlabari: [41.6935, 44.8135], isani: [41.6905, 44.8315], gldani: [41.7905, 44.8125],
  nadzaladevi: [41.7535, 44.7935], krtsanisi: [41.6735, 44.8055], vashlijvari: [41.7315, 44.7395], sololaki: [41.6915, 44.7985],
  samgori: [41.6925, 44.8645], ortachala: [41.6815, 44.8215], lisi: [41.7395, 44.7215], nutsubidze: [41.7215, 44.7305],
};

/**
 * How far the listing's neighbourhood is from the chosen ones, measured between district
 * centres, so every home in one district shares the same rank: Velven Match finishes one
 * neighbourhood (budget, then points) before the next one starts. A listing whose district is
 * not on the map uses its own map point.
 */
function distanceToChosenDistricts(apartment: HomeMatchApartment, profile: HomeMatchProfile): number | undefined {
  const own = DISTRICT_CENTRES[normalizeDistrict(apartment.district)];
  const lat = own ? own[0] : Number(apartment.propertyLatitude ?? apartment.latitude);
  const lng = own ? own[1] : Number(apartment.propertyLongitude ?? apartment.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return undefined;
  const centres = profile.districts
    .filter((d) => d !== 'SelectOnMap')
    .map((d) => DISTRICT_CENTRES[normalizeProfileDistrict(d).replace(/dighomi/g, 'digomi')] || DISTRICT_CENTRES[d.toLowerCase()])
    .filter((c): c is [number, number] => !!c);
  if (!centres.length) return undefined;
  const rad = (d: number) => (d * Math.PI) / 180;
  return Math.min(...centres.map(([cLat, cLng]) => {
    const h = Math.sin(rad(cLat - lat) / 2) ** 2 + Math.cos(rad(lat)) * Math.cos(rad(cLat)) * Math.sin(rad(cLng - lng) / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }));
}

/**
 * "Cheaper homes that fit your priorities": the only thing wrong is a price under the client's
 * minimum budget, and the home scores on at least half of the ranked priorities (any home when
 * none was ranked). Velven Match lists them above the alternatives and Velven Discover shows the same
 * homes, so both pages count the same apartments.
 */
export function isCheaperFit(
  requirement: { status?: RequirementStatus; mismatches?: string[] } | undefined,
  satisfiedPriorityCount: number | undefined,
  profile: HomeMatchProfile,
): boolean {
  const notes = requirement?.mismatches ?? [];
  if (requirement?.status !== 'alternative' || !notes.length) return false;
  if (!notes.every((note) => note.startsWith('Budget:') && note.includes('below your minimum'))) return false;
  // "Fits your priorities": at least half of the ranked ones (2 of 3, 3 of 5).
  const ranked = (profile.topPriorities || []).slice(0, 5).length;
  return !ranked || (satisfiedPriorityCount ?? 0) >= Math.ceil(ranked / 2);
}

/** Most expensive first (closest to the client's budget). */
export function compareCheaperFits(a: { apartment: HomeMatchApartment }, b: { apartment: HomeMatchApartment }): number {
  return Number(b.apartment.price) - Number(a.apartment.price);
}

/**
 * Inside the budget first; over-budget homes after, the further over the further down, in $50
 * steps ($1-$50 over, then $51-$100...). Inside one step the points decide.
 */
export function budgetRank(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  const { max } = budgetRangeUsd(profile);
  const price = Number(apartment.price);
  if (max === null || !(price > max + 0.005)) return 0;
  return 1 + Math.ceil((price - max) / 50);
}

/**
 * "Homes in nearby neighbourhoods": the only thing wrong is the district. Velven Match continues
 * its list with them (nearest district first, then budget, then points) instead of hiding them
 * among the alternatives; Velven Discover shows the same homes.
 */
/**
 * A home in another neighbourhood that matches all of the client's ranked priorities, in a
 * neighbourhood next to a chosen one (district centres within nearbyPerfectMatchKm): it is ranked
 * with the chosen neighbourhood's homes, so the best overall match wins.
 */
export function isNearbyPerfectMatch(apartment: HomeMatchApartment, profile: HomeMatchProfile): boolean {
  const km = distanceToChosenDistricts(apartment, profile);
  if (km === undefined || km > MATCH_RANKING_CONFIG.nearbyPerfectMatchKm) return false;
  return matchTier(matchedPriorityCount(apartment, profile), rankedPriorities(profile).length) === 'allFive';
}

export function isNeighbourhoodFit(requirement: { status?: RequirementStatus; mismatches?: string[] } | undefined): boolean {
  const notes = requirement?.mismatches ?? [];
  return requirement?.status === 'alternative' && notes.length > 0 && notes.every((note) => note.startsWith('Location:'));
}

export function petConfirmationRank(apartment: HomeMatchApartment, profile: HomeMatchProfile): number {
  return profile.propertyGoal === 'Rent' &&
    petPermission(apartment, selectedPets(profile), profile.dogSize) === 'unconfirmed' ? 1 : 0;
}

const NO_PETS =
  /pet[\s-]*friendly:\s*no\b|pets?(?:\s+allowed)?:\s*(?:no|not allowed)\b|\bno pets\b|pets? (?:are )?not (?:allowed|permitted)|without pets|შინაური ცხოველ\S*\s+(?:არ|აკრძალ)|ცხოველები\s+(?:არ|აკრძალ)|ცხოველების გარეშე|без (?:домашних )?животных|животны\S* (?:не допуска|запрещ)/i;
const NO_DOGS = /\bno dogs\b|dogs? (?:are )?not (?:allowed|permitted)|ძაღლ\S*\s+(?:არ|აკრძალ)|без собак|собаки? запрещ/i;
const NO_CATS = /\bno cats\b|cats? (?:are )?not (?:allowed|permitted)|კატ\S*\s+(?:არ|აკრძალ)|без кош/i;
const SMALL_DOGS_ONLY = /small (?:dogs?|pets?) only|only small (?:dogs?|pets?)|მხოლოდ პატარა|только (?:маленьк|мелк)/i;
const NO_LARGE_DOGS = /no (?:large|big) dogs|large dogs? (?:are )?not (?:allowed|permitted)|без крупных собак/i;
const PETS_ALLOWED =
  /pet[\s-]*friendly:\s*yes\b|pets? (?:are )?(?:allowed|welcome|permitted)|შინაური ცხოველ\S*\s+(?:დასაშვებ|ნებადართ)|можно с (?:домашними )?животными/i;

/**
 * Whether this listing lets the user's pets in. 'prohibited' only when the listing says so;
 * an unticked "Pet friendly" box is not a prohibition, just unconfirmed.
 */
export function petPermission(apartment: HomeMatchApartment, pets: PetKind[], dogSize?: DogSize): PetPermission {
  if (!pets.length) return 'allowed';
  const text = `${apartment.title || ''} ${apartment.description || ''}`;
  if (NO_PETS.test(text)) return 'prohibited';
  if (pets.includes('Dog')) {
    if (NO_DOGS.test(text)) return 'prohibited';
    if (dogSize && dogSize !== 'Small' && SMALL_DOGS_ONLY.test(text)) return 'prohibited';
    if (dogSize === 'Large' && NO_LARGE_DOGS.test(text)) return 'prohibited';
  }
  if (pets.includes('Cat') && NO_CATS.test(text)) return 'prohibited';
  const saysAllowed = apartment.isPetFriendly === true || PETS_ALLOWED.test(text);
  // An unticked "Pet friendly" box is shown on the listing as "Pets: No", so it is a "no".
  if (apartment.isPetFriendly === false && !saysAllowed) return 'prohibited';
  if (!saysAllowed) return 'unconfirmed';
  // The agent says which pets and sizes are welcome ("Pets allowed: Dog, Cat | Pet sizes: Small").
  const kinds = listTag(text, 'Pets allowed');
  const sizes = listTag(text, 'Pet sizes');
  if (kinds.length && pets.some((pet) => (pet === 'Dog' || pet === 'Cat') && !kinds.includes(pet))) return 'prohibited';
  // Pet friendly with no size limit given: every size is welcome.
  if (pets.includes('Dog') && dogSize && sizes.length && !sizes.includes(dogSize)) return 'prohibited';
  return 'allowed';
}

/** "Pets allowed: Dog, Cat" style tag from the upload form, as a list. */
function listTag(text: string, name: string): string[] {
  const match = text.match(new RegExp('(?:^|[|\\r\\n])\\s*' + name + ':\\s*([^|\\r\\n]+)', 'i'));
  return (match?.[1] || '').split(',').map((item) => item.trim()).filter(Boolean)
    .map((item) => item.charAt(0).toUpperCase() + item.slice(1).toLowerCase());
}

/** Hard filter: the listing's deal type ("Deal: For Rent" tag, else its text) must fit Rent / Buy. */
export function matchesPropertyGoal(
  apartment: Pick<HomeMatchApartment, 'title' | 'description'>,
  profile: Pick<HomeMatchProfile, 'propertyGoal'>,
): boolean {
  const deal = (apartment.description || '').match(/(?:^|[|\r\n])\s*(?:Deal|Listing type):\s*([^|\r\n]+)/i)?.[1];
  const text = deal || apartment.title || '';
  return profile.propertyGoal === 'Buy'
    ? /sale|buy|იყიდება|продаж/i.test(text)
    : /rent|lease|ქირავდება|аренд/i.test(text);
}

/** Hard filter: a rental that says the user's pets are not allowed is never recommended. */
export function petsExplicitlyProhibited(apartment: HomeMatchApartment, profile: HomeMatchProfile): boolean {
  return (
    profile.propertyGoal === 'Rent' &&
    petPermission(apartment, selectedPets(profile), profile.dogSize) === 'prohibited'
  );
}

/** "dog", "dog and cat", "dog, cat and pet" for explanations. */
export function petListLabel(pets: PetKind[]): string {
  const names = pets.map((pet) => (pet === 'Dog' ? 'dog' : pet === 'Cat' ? 'cat' : 'pet'));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || 'pet';
}

export function evaluateMandatoryRequirements(
  apartment: HomeMatchApartment,
  profile: HomeMatchProfile,
  rates: BudgetRates = DEFAULT_BUDGET_RATES,
): RequirementEvaluation {
  const mismatches: string[] = [];
  const confirmations: string[] = [];
  const cityName = (value: string) => /^(tbilisi|თბილისი|тбилиси)$/i.test(value.trim()) ? 'tbilisi' : value.trim().toLowerCase();
  if (apartment.city && cityName(apartment.city) !== cityName(profile.city || 'Tbilisi'))
    mismatches.push('The apartment is in another city.');
  if (profile.minSize && (apartment.sizeSquareMeters || 0) < profile.minSize)
    mismatches.push('Apartment area is below your minimum.');
  if (profile.maxSize && (apartment.sizeSquareMeters || 0) > profile.maxSize)
    mismatches.push('Apartment area is above your maximum.');
  if (apartment.maxOccupants != null && apartment.maxOccupants < profile.adults + profile.children)
    mismatches.push('The apartment does not allow enough residents.');
  if (profile.propertyGoal === 'Buy' && profile.propertyConditions?.length && !profile.propertyConditions.includes('Any')) {
    const condition = (apartment.description || '').match(/(?:^|[|\r\n])\s*Condition:\s*([^|\r\n]+)/i)?.[1]?.trim().replace(/\.$/, '').toLowerCase();
    const conditions: Record<string, string[]> = {
      MoveInReady: ['newly renovated', 'old renovated'], Renovated: ['newly renovated', 'old renovated'],
      NewlyRenovated: ['newly renovated'], OldRenovated: ['old renovated'],
      // The buyer option is "white/green frame".
      WhiteFrame: ['white frame', 'white plus', 'green frame'], BlackFrame: ['black frame'], GreenFrame: ['green frame'], NeedsRenovation: ['current renovation', 'repairing'],
    };
    if (!condition || !profile.propertyConditions.some(code => conditions[code]?.includes(condition)))
      mismatches.push('The apartment condition does not meet your requirement.');
  }

  if (profile.propertyGoal === 'Buy' && profile.buildingTypes?.length && !profile.buildingTypes.includes('Any')) {
    const status = (apartment.description || '').match(/(?:^|[|\r\n])\s*Status:\s*([^|\r\n]+)/i)?.[1]?.trim().replace(/\.$/, '').toLowerCase();
    const statuses: Record<string, string> = { NewBuilding: 'new building', UnderConstruction: 'under construction', OldBuilding: 'old building' };
    if (!status) confirmations.push('Building type is not specified in the listing');
    else if (!profile.buildingTypes.some((code) => statuses[code] === status))
      mismatches.push('The building type does not meet your requirement.');
  }

  // Type of home (follow-up to Rent/Buy): a private house never matches "apartment", and back.
  const homeType = listingHomeType(apartment);
  const wantedTypes = wantedHomeTypes(profile);
  if (homeType && !(wantedTypes as string[]).includes(homeType))
    mismatches.push(wantedTypes.length === 1 && wantedTypes[0] === 'House' ? 'Property type: this is not a private house' : 'Property type: this is not an apartment');

  const location = checkLocation(apartment, profile);
  if (location === 'fail') {
    const wanted = profile.districts
      .filter((district) => district !== 'SelectOnMap')
      .map(displayDistrict)
      .join(', ');
    const actual = apartment.district ? displayDistrict(apartment.district) : 'another area';
    if (wanted && isNearbyPerfectMatch(apartment, profile)) {
      // Everything the client ranked is here, one neighbourhood over: a match, with a note.
      confirmations.push(`Location: ${actual}, next to ${wanted}`);
    } else {
      mismatches.push(
        wanted ? `Location: ${actual}, not ${wanted}` : `Location: ${actual}, outside your selected map area`,
      );
    }
  } else if (location === 'unknown') {
    confirmations.push('Location could not be verified');
  }

  const bedrooms = checkBedrooms(apartment, profile);
  if (bedrooms === 'fail') {
    mismatches.push(`Bedrooms: ${apartment.bedrooms}, you need ${wantedBedroomsText(profile)}`);
  } else if (bedrooms === 'unknown') {
    confirmations.push('Number of bedrooms is not specified in the listing');
  }

  const rentalDuration = checkRentalDuration(apartment, profile);
  if (rentalDuration === 'fail') {
    mismatches.push(
      `Lease: this listing requires a minimum ${listingMinimumMonths(apartment)}-month stay`,
    );
  } else if (rentalDuration === 'unknown') {
    confirmations.push(`This listing has a minimum lease term: ${leaseTermLabel(listingMinimumMonths(apartment)!)}`);
  }

  const availability = checkAvailability(apartment, profile);
  if (availability === 'fail') {
    confirmations.push(`Available from ${availableFromLabel(listingAvailableFrom(apartment)!)}`);
  } else if (availability === 'unknown') {
    confirmations.push('Confirm this listing is available by your move-in date');
  }

  // Budget, compared in USD whatever currency the user typed it in.
  const price = Number(apartment.price);
  const budget = budgetRangeUsd(profile, rates);
  const money = (usd: number) => formatBudgetAmount(fromUsd(usd, profile.currency, rates), profile.currency);
  let overBudgetUsd = 0;
  // Discount zone: cheaper than the minimum, but well matched (4 of 5 or all 5 ranked priorities) and costs at
  // least the floor for the specified (minimum) budget (match-ranking.config.ts): shown as a match.
  const discounted = price > 0 && budget.min !== null && price < budget.min &&
    inDiscountZone(price, budget.min, budget.min, matchedPriorityCount(apartment, profile), rankedPriorities(profile).length);
  if (price > 0 && budget.min !== null && price < budget.min && !discounted) {
    mismatches.push(
      `Budget: ${money(price)} is below your minimum of ${formatBudgetAmount(Number(profile.budgetMin), profile.currency)}`,
    );
  } else if (price > 0 && budget.max !== null && price > budget.max + 0.005) {
    const maximum = formatBudgetAmount(Number(profile.budgetMax), profile.currency);
    if (price <= maxRecommendedPriceUsd(budget.max, profile.propertyGoal) + 0.005) {
      // Inside the allowed excess: shown after the homes inside the budget, never as "within your budget".
      overBudgetUsd = price - budget.max;
      confirmations.push(`Budget: ${money(overBudgetUsd)}${profile.propertyGoal === 'Rent' ? '/month' : ''} above your maximum of ${maximum}`);
    } else {
      mismatches.push(`Budget: ${money(price)} is above your maximum of ${maximum}`);
    }
  }

  // Pets: a listing that prohibits the user's pets fails; an unconfirmed one needs checking.
  const pets = profile.propertyGoal === 'Rent' ? selectedPets(profile) : [];
  const permission = petPermission(apartment, pets, profile.dogSize);
  if (permission === 'prohibited') {
    mismatches.push(`Pets: this listing does not allow your ${petListLabel(pets)}`);
  } else if (permission === 'unconfirmed') {
    confirmations.push(
      `Pets: the listing does not confirm that your ${petListLabel(pets)} ${pets.length > 1 ? 'are' : 'is'} allowed — check with the agent`,
    );
  }

  const status: RequirementStatus = mismatches.length ? 'alternative' : confirmations.length ? 'confirm' : 'exact';
  return { status, mismatches, confirmations, overBudgetUsd };
}
