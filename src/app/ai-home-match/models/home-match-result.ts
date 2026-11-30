import type { RequirementEvaluation } from '../services/mandatory-requirements';

export interface MatchReason {
  title: string;
  description?: string;
  pointsEarned?: number;
  pointsAvailable?: number;
}
export interface MatchTradeOff {
  title: string;
  description: string;
  severity?: string;
  pointsLost?: number;
}
export interface ScoreBreakdownItem {
  label: string;
  pointsEarned: number;
  pointsAvailable: number;
}
export interface PriorityScoreBreakdownItem {
  priority: string;
  rank: number;
  baseScore: number;
  multiplier: number;
  weightedPoints: number;
}
export interface HomeMatchApartment {
  id: number;
  title: string;
  description?: string;
  apartmentStyle?: string;
  price: number;
  address?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  propertyLatitude?: number;
  propertyLongitude?: number;
  imageUrl?: string;
  imageUrls?: string[];
  images?: Array<{
    url?: string;
    storagePath?: string;
    sortOrder?: number;
    isCover?: boolean;
  }>;
  district?: string;
  bedrooms?: number;
  rooms?: number;
  agentName?: string;
  agentPhoneNumber?: string;
  agentProfilePictureUrl?: string;
  bathrooms?: number;
  sizeSquareMeters?: number;
  floor?: number;
  totalFloors?: number;
  isFurnished?: boolean;
  hasParking?: boolean;
  parkingCondition?: string;
  isQuietStreet?: boolean;
  isPetFriendly?: boolean;
  hasBalcony?: boolean;
  hasHomeOfficeSpace?: boolean;
  hasElevator?: boolean;
  gymDistanceMinutes?: number;
  schoolDistanceMinutes?: number;
  kindergartenDistanceMinutes?: number;
  groceryDistanceMinutes?: number;
  cafeDistanceMinutes?: number;
  metroDistanceMinutes?: number;
  parkDistanceMinutes?: number;
  universityDistanceMinutes?: number;
  evChargerDistanceMinutes?: number;
  /** Nearest bus stop (Velven Match "Public transport"), saved at upload. */
  busStopDistanceMinutes?: number | null;
  /** Nearest playground, saved at upload. */
  playgroundDistanceMinutes?: number | null;
  /** Nearest restaurant, saved at upload (averaged with the café). */
  restaurantDistanceMinutes?: number | null;
  /** Mean walk to the nearest bar, night club and cinema, saved at upload. */
  entertainmentDistanceMinutes?: number | null;
  pharmacyDistanceMinutes?: number;
  petStoreDistanceMinutes?: number;
  veterinaryDistanceMinutes?: number;
  /** JSON: nearest place name per minutes field, e.g. {"universityDistanceMinutes":"Ilia State University"}. */
  nearbyPlaceNames?: string;
  /** Saved walking minutes to fixed destinations (API): {"university:iliauni":31,"city_center":22}. */
  destinationWalkingMinutes?: string | null;
  /** e.g. "Minimum 6 months" / "Minimum 12 months"; unset means no minimum lease term. */
  minimumRentalPeriod?: string;
  /** Earliest date the property can be moved into (ISO date string). Unset means available now. */
  availableFrom?: string;
  /** Maximum occupants the owner/landlord allows. Unset means unspecified. */
  maxOccupants?: number;
}
export interface HomeMatchResult {
  apartment: HomeMatchApartment;
  matchScore: number;
  priorityScore?: number;
  rankingScore?: number;
  priorityBreakdown?: PriorityScoreBreakdownItem[];
  priorityCoverageBonus?: number;
  /** Ranked priorities this home scores on (card: "Matches 3 of your 5 priorities"). */
  satisfiedPriorityCount?: number;
  /** Ranked priorities fully matched (walk <= 8 min, or the feature is there): 0-5. */
  matchedPriorityCount?: number;
  /** Dollars above the client's maximum (0 inside the budget). */
  budgetExcessUsd?: number;
  matchLabel?: string;
  recommendationCategory?: string;
  reasons?: MatchReason[];
  tradeOffs?: MatchTradeOff[];
  warnings?: string[];
  scoreBreakdown?: ScoreBreakdownItem[];
  /** Set by the client: how the home fares against the mandatory requirements. */
  requirement?: RequirementEvaluation;
}
