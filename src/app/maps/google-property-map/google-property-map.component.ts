import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  Output,
  ViewChild,
} from '@angular/core';
import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import { geocodeCached } from '../services/geocode-cache';
import { ParkLayer } from '../services/park-layer';
import { NgIf, NgFor } from '@angular/common';
import { FormsModule } from '@angular/forms';

type PlaceCategory =
  'school' | 'preschool' | 'supermarket' | 'hospital' | 'transit_station' | 'gym' | 'park';
type CategoryFilter = PlaceCategory | 'all';
type TravelModeName = 'WALKING' | 'DRIVING' | 'TRANSIT';
export interface NearbyPlace {
  id: string;
  name: string;
  address: string;
  category: PlaceCategory;
  location: google.maps.LatLng;
  distanceMeters: number;
  walkingMinutes?: number;
}

@Component({
  selector: 'app-google-property-map',
  templateUrl: './google-property-map.component.html',
  styleUrl: './google-property-map.component.css',
  imports: [NgIf, FormsModule, NgFor],
})
export class GooglePropertyMapComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) address = '';
  @Input() apartmentTitle = 'Apartment';
  /** City of the listing; the address is looked up inside it (defaults to Tbilisi). */
  @Input() city?: string | null;
  @Input() latitude?: number;
  @Input() longitude?: number;
  @Input() compact = false;
  @Input() loadNearby = true;
  @Output() nearbyPlacesChange = new EventEmitter<NearbyPlace[]>();
  @ViewChild('mapContainer') mapContainer?: ElementRef<HTMLDivElement>;
  @ViewChild('directionsPanel') directionsPanel?: ElementRef<HTMLDivElement>;
  loading = true;
  mapReady = false;
  searching = false;
  errorMessage = '';
  searchQuery = '';
  activeCategory: CategoryFilter = 'all';
  travelMode: TravelModeName = 'WALKING';
  selectedPlace?: NearbyPlace;
  readonly categories: { value: CategoryFilter; label: string }[] = [
    { value: 'all', label: 'All nearby' },
    { value: 'school', label: 'Schools' },
    { value: 'preschool', label: 'Kindergartens' },
    { value: 'supermarket', label: 'Groceries' },
    { value: 'hospital', label: 'Healthcare' },
    { value: 'transit_station', label: 'Transport' },
    { value: 'gym', label: 'Gyms' },
    { value: 'park', label: 'Parks' },
  ];
  private map?: google.maps.Map;
  private apartmentLocation?: google.maps.LatLng;
  private apartmentMarker?: google.maps.Marker;
  private placeMarkers: google.maps.Marker[] = [];
  private directionsRenderer?: google.maps.DirectionsRenderer;
  private mapResizeObserver?: ResizeObserver;
  private viewReady = false;
  private allPlaces: NearbyPlace[] = [];

  constructor(
    private readonly ngZone: NgZone,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  get places(): NearbyPlace[] {
    return this.activeCategory === 'all'
      ? this.allPlaces
      : this.allPlaces.filter((place) => place.category === this.activeCategory);
  }
  get nearestPlaces(): NearbyPlace[] {
    return this.categories
      .filter(
        (category): category is { value: PlaceCategory; label: string } => category.value !== 'all',
      )
      .flatMap((category) => {
        const nearest = this.allPlaces
          .filter((place) => place.category === category.value)
          .sort((a, b) => (a.walkingMinutes ?? 9999) - (b.walkingMinutes ?? 9999))[0];
        return nearest ? [nearest] : [];
      });
  }

  /** True once the map is on (or near) the screen; maps further down are not created yet. */
  private inView = false;
  private viewObserver?: IntersectionObserver;
  /** Location the current map was built for, so an unchanged input never builds a new map. */
  private initializedFor = '';

  ngAfterViewInit(): void {
    this.viewReady = true;
    // Every map created is a billed map load. The listing page map sits far down the page and
    // Velven Match shows one map per result card, so create each map only as it nears the screen.
    const element = this.mapContainer?.nativeElement;
    if (!element || typeof IntersectionObserver === 'undefined') {
      this.inView = true;
      void this.initialize();
      return;
    }
    this.viewObserver = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.viewObserver?.disconnect();
        this.viewObserver = undefined;
        this.inView = true;
        void this.initialize();
      },
      { rootMargin: '400px 0px' },
    );
    this.viewObserver.observe(element);
  }
  ngOnChanges(changes: SimpleChanges): void {
    if (this.viewReady && this.inView && (changes['address'] || changes['latitude'] || changes['longitude'])) {
      void this.initialize();
    }
  }
  private parks?: ParkLayer;

  /**
   * Listings without a saved point: look the address up in its city. "ჩიტაძის ქ., 9, Mtatsminda"
   * with only ", Georgia" added landed on a Chitadze street near Chiatura. A Tbilisi listing
   * whose answer is outside Tbilisi falls back to its district, then to the city centre.
   */
  private async geocodeInCity(): Promise<{ lat: number; lng: number } | null> {
    const city = (this.city || 'Tbilisi').trim();
    const tbilisi = /^(tbilisi|თბილისი|тбилиси)$/i.test(city);
    const insideTbilisi = (hit: { lat: number; lng: number }) =>
      hit.lat >= 41.6 && hit.lat <= 41.86 && hit.lng >= 44.6 && hit.lng <= 45.05;
    const lookUp = (address: string) =>
      geocodeCached({
        address,
        region: 'GE',
        componentRestrictions: { country: 'GE' },
        ...(tbilisi ? { bounds: { south: 41.6, west: 44.6, north: 41.86, east: 45.05 } } : {}),
      });
    const address = this.address.trim();
    const withCity = address.toLowerCase().includes(city.toLowerCase()) ? address : `${address}, ${city}`;
    const hit = await lookUp(`${withCity}, Georgia`);
    if (!tbilisi) return hit;
    if (hit && insideTbilisi(hit)) return hit;
    const district = address.split(',').pop()?.trim();
    const districtHit = district ? await lookUp(`${district}, Tbilisi, Georgia`) : null;
    if (districtHit && insideTbilisi(districtHit)) return districtHit;
    return { lat: 41.7151, lng: 44.8271 };
  }

  ngOnDestroy(): void {
    this.viewObserver?.disconnect();
    GooglePropertyMapComponent.instances.delete(this);
    this.parks?.destroy();
    this.mapResizeObserver?.disconnect();
    this.clearPlaceMarkers();
    this.apartmentMarker?.setMap(null);
    this.directionsRenderer?.setMap(null);
  }

  selectCategory(category: CategoryFilter): void {
    this.activeCategory = category;
    this.searchQuery = '';
    this.selectedPlace = undefined;
    this.directionsRenderer?.setMap(null);
    this.drawMarkers();
  }
  async search(): Promise<void> {
    if (!this.searchQuery.trim() || !this.apartmentLocation) return;
    this.searching = true;
    this.errorMessage = '';
    try {
      const { Place, SearchByTextRankPreference } = (await importLibrary(
        'places',
      )) as google.maps.PlacesLibrary;
      const response = await Place.searchByText({
        textQuery: this.searchQuery.trim(),
        fields: ['id', 'displayName', 'formattedAddress', 'location', 'primaryType'],
        locationBias: this.apartmentLocation,
        maxResultCount: 15,
        rankPreference: SearchByTextRankPreference.DISTANCE,
      });
      await this.applyPlaces(
        response.places,
        this.activeCategory === 'all' ? 'school' : this.activeCategory,
      );
    } catch {
      this.errorMessage = 'Nearby search is temporarily unavailable.';
    } finally {
      this.searching = false;
      this.refreshView();
    }
  }
  async showDirections(place: NearbyPlace): Promise<void> {
    if (!this.map || !this.apartmentLocation) return;
    this.selectedPlace = place;
    this.errorMessage = '';
    try {
      const { DirectionsService, DirectionsRenderer, TravelMode } = (await importLibrary(
        'routes',
      )) as google.maps.RoutesLibrary;
      this.directionsRenderer?.setMap(null);
      const renderer = new DirectionsRenderer({
        map: this.map,
        panel: this.directionsPanel?.nativeElement,
        suppressMarkers: false,
      });
      this.directionsRenderer = renderer;
      const result = await new DirectionsService().route({
        origin: this.apartmentLocation,
        destination: place.location,
        travelMode: TravelMode[this.travelMode],
      });
      renderer.setDirections(result);
    } catch {
      this.errorMessage = `Directions to ${place.name} could not be calculated.`;
    } finally {
      this.refreshView();
    }
  }
  distance(value: number): string {
    return value < 1000 ? `${value} m` : `${(value / 1000).toFixed(1)} km`;
  }
  categoryLabel(category: PlaceCategory): string {
    return this.categories.find((item) => item.value === category)?.label || 'Place';
  }

  private static readonly unavailableText = 'The map is unavailable right now.';
  /** Live maps, so a key rejection (reported once, globally) can update each of them. */
  private static readonly instances = new Set<GooglePropertyMapComponent>();

  private async initialize(): Promise<void> {
    if (!this.mapContainer || !this.address.trim()) return;
    const target = `${this.latitude ?? ''},${this.longitude ?? ''},${this.address.trim()}`;
    if (this.map && target === this.initializedFor) return;
    this.initializedFor = target;
    this.mapResizeObserver?.disconnect();
    this.loading = true;
    this.mapReady = false;
    this.errorMessage = '';
    this.allPlaces = [];
    const apiKey = document
      .querySelector<HTMLMetaElement>('meta[name="google-maps-api-key"]')
      ?.content.trim();
    const mapId = document
      .querySelector<HTMLMetaElement>('meta[name="google-maps-map-id"]')
      ?.content.trim();
    if (!apiKey) {
      console.error(
        'Google Maps: add a browser-restricted API key to the google-maps-api-key meta tag.',
      );
      this.loading = false;
      this.errorMessage = GooglePropertyMapComponent.unavailableText;
      this.refreshView();
      return;
    }
    // Google calls this when the key rejects the current domain (RefererNotAllowedMapError).
    GooglePropertyMapComponent.instances.add(this);
    const authWindow = window as Window & { gm_authFailure?: () => void };
    authWindow.gm_authFailure ??= () => {
      console.error(
        `Google Maps rejected the API key on ${location.host}: add this domain to the key's HTTP referrer allowlist.`,
      );
      GooglePropertyMapComponent.instances.forEach((map) => {
        map.loading = false;
        map.errorMessage = GooglePropertyMapComponent.unavailableText;
        map.refreshView();
      });
    };
    // Visitors see a plain note; configuration hints stay in the console (VELVEN-014).
    const loadTimeout = window.setTimeout(() => {
      if (!this.loading || this.mapReady) return;
      this.errorMessage = 'The map is taking longer than usual to load.';
      this.refreshView();
    }, 12000);
    try {
      setOptions({
        key: apiKey,
        v: 'weekly',
        ...(mapId ? { mapIds: [mapId] } : {}),
      });
      const { Map } = (await importLibrary('maps')) as google.maps.MapsLibrary;
      const hasCoordinates =
        Number.isFinite(this.latitude) &&
        Number.isFinite(this.longitude) &&
        this.latitude! >= 40.8 &&
        this.latitude! <= 43.7 &&
        this.longitude! >= 39.8 &&
        this.longitude! <= 46.8;
      // Listings without a saved point fall back to their address, geocoded once per browser.
      const geocoded = hasCoordinates ? null : await this.geocodeInCity();
      const location = hasCoordinates
        ? new google.maps.LatLng(this.latitude!, this.longitude!)
        : geocoded
          ? new google.maps.LatLng(geocoded.lat, geocoded.lng)
          : undefined;
      if (!location) throw new Error('Address not found');
      this.apartmentLocation = location;
      this.map = new Map(this.mapContainer.nativeElement, {
        center: location,
        zoom: 14,
        ...(mapId ? { mapId } : {}),
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        zoomControl: false,
        clickableIcons: true,
        gestureHandling: this.compact
          ? window.matchMedia?.('(pointer: coarse)').matches ? 'none' : 'greedy'
          : 'cooperative',
      });
      this.parks?.destroy();
      this.parks = new ParkLayer(this.map);
      this.apartmentMarker = new google.maps.Marker({
        map: this.map,
        position: location,
        title: this.apartmentTitle,
        label: { text: 'H', color: '#fff', fontWeight: '700' },
      });

      // The surrounding layout can still be animating/reflowing when the map
      // first mounts, which locks Google Maps into whatever size it saw at
      // that instant. Re-measure whenever the container's real size changes.
      let lastMapSize = '';
      this.mapResizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry || !this.map) return;
        const size = `${entry.contentRect.width}x${entry.contentRect.height}`;
        if (size === lastMapSize) return;
        lastMapSize = size;
        const center = this.map.getCenter();
        const zoom = this.map.getZoom();
        google.maps.event.trigger(this.map, 'resize');
        if (center) this.map.setCenter(center);
        if (zoom !== undefined) this.map.setZoom(zoom);
      });
      this.mapResizeObserver.observe(this.mapContainer.nativeElement);
      await new Promise<void>((resolve) => {
        google.maps.event.addListenerOnce(this.map!, 'idle', () => resolve());
      });
      this.mapReady = true;
      // A slow load may have shown the "taking longer" note; the map is here now.
      this.errorMessage = '';
      this.refreshView();
      if (this.loadNearby) await this.findNearby();
    } catch (error) {
      console.error(
        'Google Maps could not show this property (address or API key configuration):',
        error,
      );
      this.errorMessage = GooglePropertyMapComponent.unavailableText;
    } finally {
      window.clearTimeout(loadTimeout);
      this.loading = false;
      this.refreshView();
    }
  }
  private async findNearby(): Promise<void> {
    if (!this.apartmentLocation) return;
    this.searching = true;
    this.errorMessage = '';
    this.directionsRenderer?.setMap(null);
    this.selectedPlace = undefined;
    try {
      const { Place, SearchNearbyRankPreference, SearchByTextRankPreference } =
        (await importLibrary('places')) as google.maps.PlacesLibrary;
      const searches = [
        {
          includedTypes: ['primary_school'],
          maxResultCount: 20,
        },
        {
          includedTypes: ['secondary_school'],
          maxResultCount: 20,
        },
        {
          includedTypes: ['school'],
          maxResultCount: 20,
        },
        { includedPrimaryTypes: ['preschool'], maxResultCount: 5 },
        { includedPrimaryTypes: ['supermarket'], maxResultCount: 5 },
        { includedPrimaryTypes: ['hospital'], maxResultCount: 5 },
        { includedPrimaryTypes: ['transit_station'], maxResultCount: 5 },
        { includedPrimaryTypes: ['gym'], maxResultCount: 5 },
        { includedPrimaryTypes: ['park'], maxResultCount: 5 },
      ];
      const responses = await Promise.all(
        searches.map((search) =>
          Place.searchNearby({
            fields: [
              'id',
              'displayName',
              'formattedAddress',
              'location',
              'primaryType',
              'types',
              'businessStatus',
            ],
            locationRestriction: { center: this.apartmentLocation!, radius: 10000 },
            ...search,
            rankPreference: SearchNearbyRankPreference.DISTANCE,
          }),
        ),
      );
      const uniquePlaces = new Map<string, google.maps.places.Place>();
      let schoolPlaces = responses
        .slice(0, 3)
        .flatMap((response) => response.places)
        .filter((place) => this.isEligibleSchool(place));
      if (schoolPlaces.length < 10) {
        const fallbackResponses = await Promise.all(
          ['საჯარო სკოლა', 'კერძო სკოლა', 'public school', 'private school', 'school'].map(
            (textQuery) =>
              Place.searchByText({
                textQuery,
                fields: [
                  'id',
                  'displayName',
                  'formattedAddress',
                  'location',
                  'primaryType',
                  'types',
                  'businessStatus',
                ],
                locationBias: { center: this.apartmentLocation!, radius: 10000 },
                maxResultCount: 20,
                rankPreference: SearchByTextRankPreference.DISTANCE,
              }),
          ),
        );
        schoolPlaces = [
          ...schoolPlaces,
          ...fallbackResponses.flatMap((response, index) =>
            response.places.filter((place) =>
              this.isEligibleSchool(place, index === 1 || index === 3),
            ),
          ),
        ];
      }
      schoolPlaces.forEach((place) => uniquePlaces.set(this.schoolDedupeKey(place), place));
      responses
        .slice(3)
        .flatMap((response) => response.places)
        .forEach((place) => uniquePlaces.set(place.id || crypto.randomUUID(), place));
      await this.applyPlaces([...uniquePlaces.values()], 'school');
    } catch {
      this.errorMessage =
        'Nearby places could not be loaded. Make sure Places API (New) is enabled.';
    } finally {
      this.searching = false;
      this.refreshView();
    }
  }
  private async applyPlaces(
    results: google.maps.places.Place[],
    fallback: PlaceCategory,
  ): Promise<void> {
    if (!this.apartmentLocation || !this.map) return;
    this.allPlaces = results
      .flatMap((place) =>
        place.location
          ? [
              {
                id: place.id || crypto.randomUUID(),
                name: place.displayName || 'Nearby place',
                address: place.formattedAddress || '',
                category: this.normalizeCategory(place.primaryType, fallback),
                location: place.location,
                distanceMeters: this.calculateDistance(this.apartmentLocation!, place.location),
              },
            ]
          : [],
      )
      .sort((a, b) => a.distanceMeters - b.distanceMeters);
    await this.loadWalkingTimes();
    this.nearbyPlacesChange.emit(this.nearestPlaces);
    this.drawMarkers();
  }
  private drawMarkers(): void {
    this.clearPlaceMarkers();
    if (!this.map || !this.apartmentLocation) return;
    this.map.setCenter(this.apartmentLocation);
    this.map.setZoom(15);
  }
  private async loadWalkingTimes(): Promise<void> {
    if (!this.apartmentLocation || !this.allPlaces.length) return;
    try {
      const { DistanceMatrixService, TravelMode } = (await importLibrary(
        'routes',
      )) as google.maps.RoutesLibrary;
      const elements: google.maps.DistanceMatrixResponseElement[] = [];
      for (let index = 0; index < this.allPlaces.length; index += 25) {
        const response = await new DistanceMatrixService().getDistanceMatrix({
          origins: [this.apartmentLocation],
          destinations: this.allPlaces.slice(index, index + 25).map((place) => place.location),
          travelMode: TravelMode.WALKING,
        });
        elements.push(...(response.rows[0]?.elements || []));
      }
      this.allPlaces = this.allPlaces.map((place, index) => ({
        ...place,
        walkingMinutes: elements[index]?.duration
          ? Math.max(1, Math.round(elements[index].duration.value / 60))
          : undefined,
      }));
      this.allPlaces = this.allPlaces.filter(
        (place) =>
          place.category !== 'school' ||
          (place.walkingMinutes !== undefined && place.walkingMinutes <= 20),
      );
      this.nearbyPlacesChange.emit(this.nearestPlaces);
    } catch {
      /* Straight-line distances remain visible when walking estimates are unavailable. */
    }
  }
  private clearPlaceMarkers(): void {
    this.placeMarkers.forEach((marker) => marker.setMap(null));
    this.placeMarkers = [];
  }

  private refreshView(): void {
    this.ngZone.run(() => this.cdr.detectChanges());
  }

  private normalizeCategory(
    primaryType: string | null | undefined,
    fallback: PlaceCategory,
  ): PlaceCategory {
    if (
      primaryType === 'school' ||
      primaryType === 'primary_school' ||
      primaryType === 'secondary_school'
    ) {
      return 'school';
    }
    if (primaryType === 'gym') return 'gym';
    if (primaryType === 'park') return 'park';
    return (primaryType as PlaceCategory) || fallback;
  }
  private isEligibleSchool(place: google.maps.places.Place, privateSearchMatch = false): boolean {
    const name = place.displayName?.toLocaleLowerCase() || '';
    const excluded =
      place.types?.includes('driving_school') === true ||
      place.types?.includes('preschool') === true ||
      name.includes('ავტოსკოლ') ||
      name.includes('autoschool') ||
      name.includes('auto school') ||
      name.includes('driving school') ||
      name.includes('მართვის სკოლ') ||
      name.includes('автошкол') ||
      name.includes('ბაღი') ||
      name.includes('საბავშვო ბაღ') ||
      name.includes('ბაგა-ბაღ') ||
      name.includes('kindergarten') ||
      name.includes('kindergarden') ||
      name.includes('preschool') ||
      name.includes('pre-school') ||
      name.includes('nursery') ||
      name.includes('детский сад') ||
      name.includes('детсад') ||
      name.includes('language school') ||
      name.includes('ენების სკოლ') ||
      name.includes('dance school') ||
      name.includes('ცეკვის სკოლ') ||
      name.includes('music school') ||
      name.includes('სამუსიკო სკოლ') ||
      name.includes('art school') ||
      name.includes('სასწავლო ცენტ') ||
      name.includes('training center') ||
      name.includes('vocational') ||
      name.includes('პროფესიულ');
    if (excluded) return false;

    const hasSchoolName = name.includes('school') || name.includes('სკოლ') || name.includes('школ');
    const hasSchoolNumber = /(?:№|#)\s*\d+|\bn\s*\.?\s*\d+/iu.test(name);
    const isPrivateSchool =
      name.includes('კერძო სკოლ') ||
      name.includes('private school') ||
      name.includes('частная школа');
    const isSecondarySchool =
      name.includes('secondary school') ||
      name.includes('საშუალო სკოლ') ||
      name.includes('средняя школа');
    return (
      (privateSearchMatch && place.types?.includes('school') === true) ||
      (hasSchoolName && (hasSchoolNumber || isPrivateSchool || isSecondarySchool))
    );
  }
  private schoolDedupeKey(place: google.maps.places.Place): string {
    const normalizedName = (place.displayName || '')
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/[№#\s.,'"`’_-]+/gu, '');
    return `school:${normalizedName || place.id || crypto.randomUUID()}`;
  }
  private calculateDistance(a: google.maps.LatLng, b: google.maps.LatLng): number {
    const rad = (v: number) => (v * Math.PI) / 180,
      dLat = rad(b.lat() - a.lat()),
      dLng = rad(b.lng() - a.lng());
    const x =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a.lat())) * Math.cos(rad(b.lat())) * Math.sin(dLng / 2) ** 2;
    return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)));
  }
}
