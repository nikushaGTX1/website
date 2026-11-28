import { LocalizedAddressPipe } from '../shared/localized-address.pipe';
import { HttpErrorResponse } from '@angular/common/http';
import { PropertyCard } from '../shared/property-card/property-card';
import { listingHomeType } from '../utils/listing-home-type';
import { isSaleListing } from '../utils/listing-deal';
import {
  ChangeDetectorRef,
  DestroyRef,
  inject,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Apartment } from '../models/apartment';
import { Agent } from '../models/agent';
import { AgentService } from '../services/agent.service';
import { ApartmentService } from '../services/apartment.service';
import { FavoriteService } from '../services/favorite.service';
import { AuthService } from '../services/auth.service';
import { CrmService } from '../services/crm.service';
import { fullSizeImage, preloadImages, smallImage, toMediaUrl } from '../utils/api-media';
import {
  CountryCode,
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
} from 'libphonenumber-js/min';
import { enableFlagEmojis } from '../utils/flag-emoji';
import { listingDeposit, listingDepositInGel } from '../utils/listing-deposit';

enableFlagEmojis();

interface PhoneCountryOption {
  code: CountryCode;
  name: string;
  flag: string;
  callingCode: string;
}
import {
  NearbyPlace,
  GooglePropertyMapComponent,
} from '../maps/google-property-map/google-property-map.component';
import { AppLanguage, TranslationService } from '../services/translation.service';
import { parkingCostLabel } from '../utils/parking-cost';
import { SeoService } from '../services/seo.service';
import { backToResultsQuery, lastResultsUrl } from '../utils/results-return';
import { HomeMatchService } from '../ai-home-match/services/home-match.service';
import { evaluateMandatoryRequirements, selectedPets } from '../ai-home-match/services/mandatory-requirements';
import { explainHomeMatch, type LifestyleInsight } from '../ai-home-match/services/match-explanations';
import { MatchFit } from '../ai-home-match/match-fit/match-fit';
import { ClientService } from '../services/client.service';
import { CurrencyService } from '../services/currency.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { lockPageScroll, unlockPageScroll } from '../utils/page-scroll-lock';
import { nearbyDriveMinutes } from '../utils/nearby-places';
import { isListedUniversity, UNIVERSITY_CHOICES, universityName } from '../utils/universities';
import { chosenUniversityMinutes } from '../ai-home-match/services/priority-scoring';
import { NgIf, NgClass, NgFor, SlicePipe, DecimalPipe } from '@angular/common';
import { PhotoCarouselComponent } from '../shared/photo-carousel/photo-carousel.component';
import { FormsModule } from '@angular/forms';
import { CurrencyPrice } from '../currency-price/currency-price';
import { PhotoUrlPipe } from '../shared/photo-url.pipe';
import { PhotoDotsComponent } from '../shared/photo-dots/photo-dots.component';

interface Review {
  name: string;
  text: string;
}

interface SimilarApartment {
  title: string;
  address: string;
  distance: string;
  price: number;
  rating: string;
  imageUrl: string;
}

interface ViewingInquiryForm {
  name: string;
  email: string;
  phone: string;
  requestedViewingAt: string;
  message: string;
  consentToContact: boolean;
  website: string;
}

@Component({
  selector: 'app-apartment-detail',
  templateUrl: './apartment-detail.html',
  styleUrls: ['./apartment-detail.css', './apartment-detail.icons.css'],
  imports: [LocalizedAddressPipe, PropertyCard, PhotoDotsComponent, PhotoUrlPipe, 
    NgIf,
    RouterLink,
    PhotoCarouselComponent,
    NgClass,
    NgFor,
    GooglePropertyMapComponent,
    FormsModule,
    CurrencyPrice,
    SlicePipe,
    DecimalPipe,
    MatchFit,
  ],
})
export class ApartmentDetail implements OnInit, OnDestroy {
  private readonly destroyRef = inject(DestroyRef);
  private readonly client = inject(ClientService);
  private readonly currency = inject(CurrencyService);
  matchInsights: LifestyleInsight[] = [];
  exactMatch = false;
  discoverBackQuery: Record<string, string | number> | null = null;
  @ViewChild('photoViewer') private photoViewer?: ElementRef<HTMLDialogElement>;
  @ViewChild('viewingDialog') private viewingDialog?: ElementRef<HTMLElement>;

  apartment: Apartment | null = null;
  selectedAgent: Agent | null = null;
  similarApartments: SimilarApartment[] = [];
  /** "You may also like": 4 published homes closest to this one. */
  suggestedApartments: Apartment[] = [];

  /**
   * Same deal (rent/sale) and same kind of home first, then the same district, a similar
   * price and the same bedrooms; newest breaks ties.
   */
  trackSuggested = (_: number, apartment: Apartment): number => apartment.id;

  /**
   * "Homes nearby": same deal (rent / sale), closest first by map position.
   * Listings without coordinates fall back to the same district, type and price.
   */
  private rankSuggestions(apartments: Apartment[], currentId: number): Apartment[] {
    const current = apartments.find((apartment) => apartment.id === currentId) ?? this.apartment ?? undefined;
    const sale = current ? isSaleListing(current) : false;
    const type = current ? listingHomeType(current) : null;
    const point = (apartment: Apartment): [number, number] | null => {
      const lat = Number(apartment.propertyLatitude ?? apartment.latitude);
      const lng = Number(apartment.propertyLongitude ?? apartment.longitude);
      return Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0 ? [lat, lng] : null;
    };
    const here = current ? point(current) : null;
    const km = (apartment: Apartment): number => {
      const there = point(apartment);
      if (!here || !there) return Number.POSITIVE_INFINITY;
      const rad = (deg: number) => (deg * Math.PI) / 180;
      const h = Math.sin(rad(there[0] - here[0]) / 2) ** 2 + Math.cos(rad(here[0])) * Math.cos(rad(there[0])) * Math.sin(rad(there[1] - here[1]) / 2) ** 2;
      return 2 * 6371 * Math.asin(Math.sqrt(h));
    };
    const score = (apartment: Apartment): number => {
      if (!current) return 0;
      let points = 0;
      if (current.district && apartment.district === current.district) points += 3;
      if (type && listingHomeType(apartment) === type) points += 2;
      if (current.price && apartment.price && Math.abs(apartment.price - current.price) <= current.price * 0.3) points += 1;
      return points;
    };
    return apartments
      .filter((apartment) => apartment.id !== currentId && (!current || isSaleListing(apartment) === sale))
      .map((apartment) => ({ apartment, km: km(apartment), points: score(apartment) }))
      .sort((a, b) => a.km - b.km || b.points - a.points)
      .slice(0, 2)
      .map((entry) => entry.apartment);
  }

  loading = false;
  errorMessage = '';

  galleryImages: string[] = [];
  private viewerImagesSource: string[] = [];
  private viewerImagesCache: string[] = [];

  /** Fullscreen viewer shows the original photos; the page itself uses the lighter versions. */
  private viewerThumbsSource: string[] = [];
  private viewerThumbsCache: string[] = [];
  /** Viewer thumbnails at 160px instead of the 960px card photos. */
  get viewerThumbs(): string[] {
    if (this.viewerThumbsSource !== this.galleryImages) {
      this.viewerThumbsSource = this.galleryImages;
      this.viewerThumbsCache = this.galleryImages.map((image) => smallImage(image, 160));
    }
    return this.viewerThumbsCache;
  }

  get viewerImages(): string[] {
    if (this.viewerImagesSource !== this.galleryImages) {
      this.viewerImagesSource = this.galleryImages;
      this.viewerImagesCache = this.galleryImages.map(fullSizeImage);
    }
    return this.viewerImagesCache;
  }
  activePhotoIndex = 0;
  photoViewerOpen = false;
  /** Photo tour: every photo in one scrolling page (one wide, then two side by side). */
  photoTourOpen = false;
  photoTourClosing = false;
  favorite = false;
  phoneRevealed = false;
  descriptionExpanded = false;
  private agentImageIndex = 0;
  nearbyPlaces: NearbyPlace[] = [];
  viewingDialogOpen = false;
  inquirySubmitting = false;
  inquirySubmitted = false;
  inquiryError = '';
  inquiryForm: ViewingInquiryForm = this.emptyInquiryForm();
  mortgagePrice = 0;
  mortgageDownPayment = 0;
  mortgageInterestRate = 10;
  mortgageLoanTermMonths = 120;
  mortgageDetailsOpen = false;
  private realPhotoCount = 0;
  private previouslyFocusedElement: HTMLElement | null = null;

  reviews: Review[] = [
    {
      name: 'Mariam',
      text: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.',
    },
    {
      name: 'Goga',
      text: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.',
    },
    {
      name: 'Keti',
      text: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.',
    },
  ];

  /** "Back to results" returns to the search the visitor came from (VELVEN-005). */
  /** Opened from Velven Match results: "Back to results" returns there with the same matches. */
  get backToMatch(): boolean {
    return (lastResultsUrl() || '').startsWith('/ai-home-match');
  }

  get discoverSearchId(): number | null {
    const id = Number(this.route.snapshot.queryParamMap.get('matchSearch'));
    return this.authService.isPersonalAccount && Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  get backToResultsQuery(): Record<string, string> | null {
    return backToResultsQuery(lastResultsUrl(), this.isForSale);
  }

  constructor(
    private route: ActivatedRoute,
    private apartmentService: ApartmentService,
    private agentService: AgentService,
    private cdr: ChangeDetectorRef,
    private router: Router,
    private favoriteService: FavoriteService,
    private authService: AuthService,
    private crmService: CrmService,
    private seoService: SeoService,
    readonly translation: TranslationService,
    private homeMatch: HomeMatchService,
  ) {}

  ngOnInit(): void {
    this.init();
    // Opening a suggested home keeps this component: load the new listing when the id changes.
    let first = true;
    this.route.paramMap.subscribe(() => {
      if (first) { first = false; return; }
      this.init();
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    });
  }

  /** Filters (Parking, Pet friendly, tab) the client had on in Discover for this search. */
  private static lastDiscoverFilters(searchId: number): Record<string, string> {
    try {
      const url = sessionStorage.getItem('velven.discover.lastUrl') || '';
      const query = new URLSearchParams(url.split('?')[1] || '');
      if (Number(query.get('search')) !== searchId) return {};
      const kept: Record<string, string> = {};
      for (const key of ['tab', 'parking', 'pets']) {
        const value = query.get(key);
        if (value) kept[key] = value;
      }
      return kept;
    } catch {
      return {};
    }
  }

  private init(): void {
    const searchId = this.discoverSearchId;
    if (searchId) this.discoverBackQuery = { search: searchId, tab: 'all', ...ApartmentDetail.lastDiscoverFilters(searchId) };
    const apartmentId = Number(
      this.route.snapshot.paramMap.get('id') || this.route.snapshot.queryParamMap.get('id') || 0,
    );

    if (apartmentId) {
      this.favoriteService.loadFavorites().subscribe({
        next: () => {
          this.favorite = this.favoriteService.isFavorite(apartmentId);
          this.cdr.detectChanges();
        },
        error: () => undefined,
      });
      this.loadApartment(apartmentId);
    } else {
      this.errorMessage = 'Open an apartment from the listings to view its details.';
    }

    this.loadSimilarApartments(apartmentId);
  }

  loadApartment(id: number): void {
    this.loading = true;
    this.errorMessage = '';
    this.cdr.detectChanges();

    this.apartmentService.getApartment(id).subscribe({
      next: (apartment) => {
        this.applyApartment(apartment);
        this.loadMatchInsights(apartment);
        // "Request a viewing" on Velven Discover opens the booking form straight away.
        if (this.route.snapshot.queryParamMap.get('viewing') === '1' && !this.viewingDialogOpen) {
          setTimeout(() => this.scheduleViewing());
        }
        this.seoService.updateApartment(apartment);
        this.favorite = this.favoriteService.isFavorite(apartment.id);
        this.loadApartmentAgent(apartment);
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Apartment detail API error:', err);
        this.apartment = null;
        this.selectedAgent = null;
        this.galleryImages = [];
        this.realPhotoCount = 0;
        this.loading = false;
        this.errorMessage = 'Could not load this apartment from the API.';
        this.cdr.detectChanges();
      },
    });
  }

  private loadMatchInsights(apartment: Apartment): void {
    this.matchInsights = [];
    this.exactMatch = false;
    const searchId = this.discoverSearchId;
    if (!searchId) return;

    this.client.getSearches().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (searches) => {
        if (this.apartment !== apartment || this.discoverSearchId !== searchId) return;
        const profile = searches.find((search) => search.id === searchId)?.profile;
        if (!profile) return;
        const rates = this.currency.rates;
        const requirement = evaluateMandatoryRequirements(apartment, profile, rates);
        this.matchInsights = explainHomeMatch(apartment, profile, rates, requirement);
        this.exactMatch = requirement.status === 'exact';
        this.cdr.markForCheck();
      },
      error: () => undefined,
    });
  }

  loadSimilarApartments(currentId: number): void {
    this.apartmentService.getApartments().subscribe({
      next: (apartments) => {
        const nearby = apartments
          .filter((apartment) => apartment.id !== currentId)
          .slice(0, 2)
          .map((apartment, index) => this.toSimilarApartment(apartment, index));

        this.similarApartments = nearby;
        this.suggestedApartments = this.rankSuggestions(apartments, currentId);
        this.cdr.detectChanges();
      },
      error: () => {
        this.similarApartments = [];
        this.cdr.detectChanges();
      },
    });
  }

  get title(): string {
    const sourceTitle = this.apartment?.title?.trim() || '';
    const language = this.translation.language$.value;
    const saved = language === 'ka'
      ? this.apartment?.titleKa
      : language === 'ru' ? this.apartment?.titleRu : this.apartment?.titleEn;
    if (saved?.trim()) return saved.trim();
    if (language === 'ka' || (language === 'en' && !this.hasGeorgianText(sourceTitle))) {
      return sourceTitle || 'Apartment details unavailable';
    }

    const place = this.localizedPlace(language);
    const forSale = this.isForSale;
    if (language === 'ru') {
      return `${this.localizedPropertyType('ru')} ${forSale ? 'на продажу' : 'в аренду'} — ${place}`;
    }
    return `${this.localizedPropertyType('en')} for ${forSale ? 'sale' : 'rent'} in ${place}`;
  }

  hasGeorgianText(value: string): boolean {
    return /[\u10A0-\u10FF]/.test(value);
  }

  get address(): string {
    const language = this.translation.language$.value;
    const apartment = this.apartment;
    const source =
      apartment?.address?.trim() ||
      [apartment?.street?.trim(), apartment?.district?.trim(), apartment?.city?.trim()]
        .filter(
          (value, index, values): value is string => !!value && values.indexOf(value) === index,
        )
        .join(', ');
    if (!source)
      return language === 'ru'
        ? 'Адрес не указан'
        : language === 'ka'
          ? 'მისამართი არ არის მითითებული'
          : 'Address not provided';
    return this.localizedPlace(language, source);
  }

  get cityLine(): string {
    const address = this.address;
    return address.includes(',')
      ? address.split(',')[0].trim()
      : address === 'Address not provided' ||
          address === 'მისამართი არ არის მითითებული' ||
          address === 'Адрес не указан'
        ? 'Tbilisi, Georgia'
        : address;
  }

  get price(): number {
    return this.apartment?.price || 0;
  }

  get mortgageLoanAmount(): number {
    return Math.max(
      0,
      this.safeMortgageNumber(this.mortgagePrice) -
        this.safeMortgageNumber(this.mortgageDownPayment),
    );
  }

  get mortgageMonthlyPayment(): number {
    const principal = this.mortgageLoanAmount;
    const months = Math.max(1, this.safeMortgageNumber(this.mortgageLoanTermMonths));
    const monthlyRate = Math.max(0, this.safeMortgageNumber(this.mortgageInterestRate)) / 1200;
    if (!principal) return 0;
    if (!monthlyRate) return principal / months;
    const growth = Math.pow(1 + monthlyRate, months);
    return (principal * monthlyRate * growth) / (growth - 1);
  }

  get mortgageTotalRepayment(): number {
    return (
      this.mortgageMonthlyPayment *
      Math.max(1, this.safeMortgageNumber(this.mortgageLoanTermMonths))
    );
  }

  get mortgageTotalInterest(): number {
    return Math.max(0, this.mortgageTotalRepayment - this.mortgageLoanAmount);
  }

  get mortgageDownPaymentProgress(): number {
    return this.mortgagePrice
      ? Math.min(100, Math.max(0, (this.mortgageDownPayment / this.mortgagePrice) * 100))
      : 0;
  }

  get mortgageLoanTermProgress(): number {
    return Math.min(100, Math.max(0, ((this.mortgageLoanTermMonths - 3) / 237) * 100));
  }

  formatMortgageMoney(value: number): string {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    }).format(Number.isFinite(value) ? value : 0);
  }

  normalizeMortgageInputs(): void {
    this.mortgagePrice = Math.max(0, this.safeMortgageNumber(this.mortgagePrice));
    this.mortgageDownPayment = Math.min(
      this.mortgagePrice,
      Math.max(0, this.safeMortgageNumber(this.mortgageDownPayment)),
    );
    this.mortgageInterestRate = Math.min(
      100,
      Math.max(0, this.safeMortgageNumber(this.mortgageInterestRate)),
    );
    this.mortgageLoanTermMonths = Math.min(
      240,
      Math.max(3, Math.round(this.safeMortgageNumber(this.mortgageLoanTermMonths))),
    );
  }

  get listingType(): string {
    const language = this.translation.language$.value;
    if (language === 'ru') return this.isForSale ? 'Продажа' : 'Аренда';
    if (language === 'ka') return this.isForSale ? 'იყიდება' : 'ქირავდება';
    return this.isForSale ? 'For sale' : 'For rent';
  }

  get description(): string {
    return this.apartment?.description?.trim() || 'No description provided.';
  }

  get rating(): string {
    const id = this.apartment?.id || 5;
    return Math.min(4.82 + (id % 4) * 0.04, 5).toFixed(2);
  }

  get distance(): string {
    const id = this.apartment?.id || 5;
    return `${(id % 5) + 3}.${id % 10} kilometers away`;
  }

  get photoCount(): number {
    return this.realPhotoCount;
  }

  get additionalGalleryImages(): string[] {
    return this.galleryImages.slice(5);
  }


  get activePhoto(): string {
    return this.galleryImages[this.activePhotoIndex] || '/property-placeholder.svg';
  }

  get rooms(): number {
    if (this.apartment?.rooms) return this.apartment.rooms;
    // Older listings only carry the room count as a "Rooms: N" tag in the description.
    const tagged = /(?:^|[|\r\n])\s*Rooms:\s*(\d+)/i.exec(this.apartment?.description || '');
    return tagged ? Number(tagged[1]) : 0;
  }

  get bedrooms(): number {
    return this.apartment?.bedrooms || 0;
  }

  get bathrooms(): number {
    return this.apartment?.bathrooms || 0;
  }

  get area(): number {
    return this.apartment?.sizeSquareMeters || 0;
  }

  /** Land plots show 'land'; houses show 'yard'. */
  /** Commercial listings: office, retail, warehouse... */
  get commercialType(): string {
    const labels: Record<string, string> = {"Special":"Special purpose","Office":"Office space","Retail":"Retail space","Warehouse":"Warehouse space","Production":"Production space","FoodService":"Food service","Garage":"Car garage","Basement":"Basement","SemiBasement":"Semi-basement","WholeBuilding":"Whole building","CarWash":"Car wash","CarService":"Car service","Universal":"Universal space"};
    return labels[this.getListingMetadata('Commercial type')] || '';
  }

  get isPlot(): boolean {
    return /plot/i.test(this.getListingMetadata('Type'));
  }

  /** Land plot / yard area of a house or plot, saved as "Land area: N m2". */
  get landArea(): number {
    const match = (this.apartment?.description || '').match(/(?:^|[|\n])\s*Land area:\s*([\d.]+)/i);
    return match ? Number(match[1]) || 0 : 0;
  }

  /** Refundable deposit of a rental, saved as "Deposit: N" in the listing's currency. */
  get depositAmount(): number {
    return listingDeposit(this.apartment);
  }

  get depositInGel(): boolean {
    return listingDepositInGel(this.apartment);
  }

  get floorLabel(): string {
    const floor = this.apartment?.floor;
    return floor === undefined || floor === null
      ? '—'
      : `${floor}${this.ordinalSuffix(floor)} floor`;
  }

  get buildingType(): string {
    return this.apartment?.apartmentStyle || 'Apartment';
  }

  get phoneNumber(): string {
    return (
      this.apartment?.agentPhoneNumber?.trim() ||
      this.apartment?.phoneNumber?.trim() ||
      this.getListingMetadata('Phone') ||
      this.selectedAgent?.phoneNumber?.trim() ||
      ''
    );
  }

  get canViewOwnerContact(): boolean {
    return this.authService.hasAnyRole(['agent', 'manager', 'crm-manager', 'crm_manager', 'admin']);
  }

  get ownerName(): string {
    return this.canViewOwnerContact ? this.apartment?.ownerName?.trim() || '' : '';
  }

  get ownerPhoneNumber(): string {
    return this.canViewOwnerContact ? this.apartment?.ownerPhoneNumber?.trim() || '' : '';
  }

  ownerCopied = false;
  copyOwnerPhone(): void {
    const phone = this.ownerPhoneNumber;
    if (!phone || !navigator.clipboard) return;
    navigator.clipboard.writeText(phone).then(() => {
      this.ownerCopied = true;
      setTimeout(() => { this.ownerCopied = false; this.cdr?.detectChanges?.(); }, 1600);
      this.cdr?.detectChanges?.();
    }).catch(() => {});
  }

  get maskedPhoneNumber(): string {
    const phone = this.phoneNumber;
    if (!phone) return '';
    const visibleDigits = phone.replace(/\D/g, '').slice(-2);
    return `••• ••• ••${visibleDigits ? ` ${visibleDigits}` : ''}`;
  }

  /** The whole description in the visitor's language (without the saved listing details). */
  get fullDescription(): string {
    const clean = this.description.split(/\r?\n\s*\r?\n(?:Listing plan|Type):/i)[0].trim();
    const language = this.translation.language$.value;
    if (language === 'ru' || (language === 'en' && this.hasGeorgianText(clean))) {
      return this.generatedDescription(language);
    }
    return clean;
  }

  /** Descriptions longer than this many words start collapsed behind "Show more". */
  readonly descriptionWordLimit = 50;

  get descriptionIsLong(): boolean {
    return this.fullDescription.split(/\s+/).filter(Boolean).length > this.descriptionWordLimit;
  }

  get visibleDescription(): string {
    const full = this.fullDescription;
    if (this.descriptionExpanded || !this.descriptionIsLong) return full;
    // Cut after the 50th word, keeping the spacing and line breaks before it.
    const words = full.match(/\S+\s*/g) || [];
    return `${words.slice(0, this.descriptionWordLimit).join('').trimEnd()}…`;
  }

  get isExclusiveListing(): boolean {
    return this.getListingMetadata('Listing plan').toLowerCase() === 'velven exclusive';
  }

  get keyFeatures(): Array<{ icon: string; label: string; value: string; highlight?: boolean }> {
    const apartment = this.apartment;
    if (!apartment) return [];
    return [
      {
        icon: 'fa-car',
        label: 'Private parking',
        value: apartment.hasParking
          ? parkingCostLabel(apartment) || this.yesNo(true)
          : this.yesNo(apartment.hasParking),
        highlight: apartment.hasParking && !!parkingCostLabel(apartment),
      },
      { icon: 'fa-building', label: 'Balcony', value: this.yesNo(apartment.hasBalcony) },
      { icon: 'fa-couch', label: 'Furnished', value: this.yesNo(apartment.isFurnished) },
      {
        icon: 'fa-snowflake',
        label: 'Air conditioning',
        value: this.yesNo(apartment.hasAirConditioning),
      },
      { icon: 'fa-elevator', label: 'Elevator', value: this.yesNo(apartment.hasElevator) },
      { icon: 'fa-paw', label: 'Pet-friendly', value: this.yesNo(apartment.isPetFriendly) },
      { icon: 'fa-bath', label: 'Bathtub', value: this.yesNo(apartment.hasBathtub) },
      { icon: 'fa-utensils', label: 'Dishwasher', value: this.yesNo(apartment.hasDishwasher) },
      {
        icon: 'fa-briefcase',
        label: 'Home office',
        value: this.yesNo(apartment.hasHomeOfficeSpace),
      },
      {
        icon: 'fa-kitchen-set',
        label: 'Large kitchen',
        value: this.yesNo(apartment.hasLargeKitchen),
      },
      { icon: 'fa-mountain-sun', label: 'View', value: this.yesNo(apartment.hasView) },
      { icon: 'fa-house', label: 'Style', value: apartment.apartmentStyle || 'Not specified' },
    ];
  }

  previousPhoto(): void {
    if (!this.galleryImages.length) return;
    this.activePhotoIndex =
      (this.activePhotoIndex - 1 + this.galleryImages.length) % this.galleryImages.length;
  }

  nextPhoto(): void {
    if (!this.galleryImages.length) return;
    this.activePhotoIndex = (this.activePhotoIndex + 1) % this.galleryImages.length;
  }

  selectPhoto(index: number): void {
    this.activePhotoIndex = index;
  }

  gallerySlideDirection: 'left' | 'right' | null = null;
  private gallerySwipeStartX: number | null = null;
  private suppressGalleryTap = false;
  private gallerySlideResetTimer?: number;

  private gallerySwipeStartY = 0;
  private gallerySlideToggle = false;
  private gallerySwipeAxis: 'x' | 'y' | null = null;
  private gallerySwipeCommitted = false;

  touchGalleryStart(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch) return;
    this.gallerySwipeStartX = touch.clientX;
    this.gallerySwipeStartY = touch.clientY;
    this.gallerySwipeAxis = null;
    this.gallerySwipeCommitted = false;
  }

  // Committed on move so a cancelled touch can't swallow the swipe.
  touchGalleryMove(event: TouchEvent): void {
    const touch = event.touches[0];
    // Once a swipe changed the photo, keep swallowing the rest of the drag so the page can't scroll.
    if (this.gallerySwipeCommitted && event.cancelable) event.preventDefault();
    if (!touch || this.gallerySwipeStartX == null) return;
    const dx = touch.clientX - this.gallerySwipeStartX;
    const dy = touch.clientY - this.gallerySwipeStartY;
    // Decide the gesture axis early. A horizontal drag belongs to the gallery only,
    // so cancel the browser's page scroll; a vertical drag stays a normal page scroll.
    if (!this.gallerySwipeAxis && Math.max(Math.abs(dx), Math.abs(dy)) > 6) {
      this.gallerySwipeAxis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (this.gallerySwipeAxis === 'x' && event.cancelable) event.preventDefault();
    if (this.gallerySwipeAxis !== 'x' || Math.abs(dx) < 40) return;
    this.gallerySwipeStartX = null;
    this.gallerySwipeCommitted = true;
    if (this.galleryImages.length < 2) return;
    this.suppressGalleryTap = true;
    if (dx < 0) this.nextPhoto();
    else this.previousPhoto();
    // Alternate class names so the CSS animation restarts on every swipe.
    this.gallerySlideToggle = !this.gallerySlideToggle;
    this.gallerySlideDirection = dx < 0 ? 'left' : 'right';
    this.gallerySlideKey = this.gallerySlideToggle ? 'a' : 'b';
    const count = this.galleryImages.length;
    for (const offset of [1, -1]) {
      const image = new Image();
      image.src = this.galleryImages[(this.activePhotoIndex + offset + count) % count];
    }
  }

  gallerySlideKey: 'a' | 'b' = 'a';

  touchGalleryEnd(): void {
    this.gallerySwipeStartX = null;
    // A finished swipe must not count as a tap on the next click.
    window.clearTimeout(this.gallerySlideResetTimer);
    this.gallerySlideResetTimer = window.setTimeout(() => (this.suppressGalleryTap = false), 400);
  }

  openPhotoViewerUnlessSwiped(event: Event): void {
    if (this.suppressGalleryTap) {
      this.suppressGalleryTap = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.openPhotoViewer();
  }

  viewerBg(image: string): string {
    return `url("${image.replace(/"/g, '%22')}")`;
  }

  openPhotoViewer(): void {
    // Load the viewer photos now, nearest to the opened one first, so swiping never waits.
    const images = this.viewerImages;
    const order = images.map((_, i) => i).sort((a, b) =>
      Math.abs(a - this.activePhotoIndex) - Math.abs(b - this.activePhotoIndex));
    preloadImages(order.map((i) => images[i]));
    this.photoViewerOpen = true;
    this.cdr.detectChanges();
    const viewer = this.photoViewer?.nativeElement;
    // Older iPhones (Safari before 15.4) have no showModal(): show the dialog as a plain overlay.
    if (viewer && typeof viewer.showModal === 'function') viewer.showModal();
    else viewer?.setAttribute('open', '');
    document.body.classList.add('photo-viewer-active');
    lockPageScroll(); // pins the page so iOS can't move it under the viewer
    requestAnimationFrame(() => {
      this.revealViewerThumbnail();
    });
  }

  openPhotoTour(scrollTo = 0): void {
    this.photoTourOpen = true;
    document.documentElement.classList.add('velven-photo-tour');
    lockPageScroll();
    this.cdr.detectChanges();
    // Jump straight to the tapped photo (no visible scroll) while the page slides in.
    if (scrollTo > 0) document.getElementById(`tour-photo-${scrollTo}`)?.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  }

  closePhotoTour(): void {
    if (!this.photoTourOpen || this.photoTourClosing) return;
    // Slide out first, then remove.
    this.photoTourClosing = true;
    this.cdr.detectChanges();
    setTimeout(() => this.finishClosePhotoTour(), 220);
  }

  private finishClosePhotoTour(): void {
    this.photoTourClosing = false;
    this.photoTourOpen = false;
    document.documentElement.classList.remove('velven-photo-tour');
    unlockPageScroll();
    this.cdr.detectChanges();
  }

  /** A photo in the tour opens the dark full-screen viewer on that photo. */
  openTourPhoto(index: number): void {
    this.selectPhoto(index);
    this.openPhotoViewer();
  }

  closePhotoViewer(): void {
    this.photoViewerOpen = false;
    document.body.classList.remove('photo-viewer-active');
    unlockPageScroll();
    // On the desktop photo grid the large tile is always the cover photo; browsing
    // in the viewer must not swap it. Phones keep their swipe position.
    if (window.matchMedia('(min-width: 741px)').matches) this.activePhotoIndex = 0;
  }

  ngOnDestroy(): void {
    if (this.photoTourOpen) this.finishClosePhotoTour();
    document.body.classList.remove('photo-viewer-active');
    unlockPageScroll();
    window.clearTimeout(this.gallerySlideResetTimer);
  }

  preventImageAction(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
  }

  /** Arrow buttons and ← → keys: move the horizontal viewer one photo. */
  stepViewer(direction: 1 | -1): void {
    this.goToViewerPhoto(this.activePhotoIndex + direction);
  }

  goToViewerPhoto(index: number): void {
    const next = Math.max(0, Math.min(this.photoCount - 1, index));
    if (next === this.activePhotoIndex) return;
    this.activePhotoIndex = next;
    this.revealViewerThumbnail();
  }

  /** Swipe / wheel in the viewer: keep the counter and thumbnail strip in step. */
  onViewerIndexChange(index: number): void {
    this.activePhotoIndex = index;
    requestAnimationFrame(() => this.revealViewerThumbnail());
  }

  private revealViewerThumbnail(): void {
    const thumbnail = document.querySelector<HTMLElement>(
      '[data-viewer-thumbnail="' + this.activePhotoIndex + '"]',
    );
    const strip = thumbnail?.parentElement;
    if (thumbnail && strip) {
      strip.scrollLeft = thumbnail.offsetLeft - (strip.clientWidth - thumbnail.offsetWidth) / 2;
    }
  }

  toggleFavorite(): void {
    if (!this.apartment) return;
    if (!this.authService.isLoggedIn) {
      void this.router.navigate(['/login'], {
        queryParams: { returnUrl: `/apartments/${this.apartment.id}` },
      });
      return;
    }

    const previous = this.favorite;
    this.favorite = !previous;
    this.cdr.detectChanges();

    this.favoriteService.toggleFavorite(this.apartment.id).subscribe({
      next: (favorite) => {
        this.favorite = favorite;
        this.cdr.detectChanges();
      },
      error: (error) => {
        this.favorite = previous;
        this.cdr.detectChanges();
        console.error('Favorite API error:', error);
      },
    });
  }

  /** Visible result of Share (VELVEN-020); cleared after a few seconds. */
  shareFeedback = '';
  private shareFeedbackTimer?: number;

  async shareApartment(): Promise<void> {
    const publicLink = new URL(location.href);
    publicLink.searchParams.delete('matchSearch');
    const url = publicLink.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: this.title, text: this.address, url });
        return;
      } catch (error) {
        // The visitor closed the share sheet: nothing else to do.
        if ((error as DOMException)?.name === 'AbortError') return;
        // Share sheet unavailable or blocked: fall back to copying the link.
      }
    }
    if (await this.copyText(url)) {
      this.showShareFeedback('Link copied');
    } else {
      window.prompt(
        this.translation.translate('Copy this link', this.translation.language$.value),
        url,
      );
    }
  }

  private async copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Clipboard API missing or denied; try the legacy copy command.
    }
    try {
      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      return copied;
    } catch {
      return false;
    }
  }

  private showShareFeedback(message: string): void {
    this.shareFeedback = message;
    window.clearTimeout(this.shareFeedbackTimer);
    this.shareFeedbackTimer = window.setTimeout(() => {
      this.shareFeedback = '';
      this.cdr.detectChanges();
    }, 3000);
    this.cdr.detectChanges();
  }

  openWhatsApp(): void {
    const phone = this.phoneNumber.replace(/\D/g, '');
    const message = encodeURIComponent(`Hello, I am interested in ${this.title}.`);
    window.open(
      phone ? `https://wa.me/${phone}?text=${message}` : `https://wa.me/?text=${message}`,
      '_blank',
      'noopener',
    );
  }

  scheduleViewing(): void {
    this.previouslyFocusedElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Staff (agents, managers, admins) book viewings for clients, so their own
    // name/contact must not be pre-filled; only customers get their details filled in.
    const isStaff =
      this.authService.isAgent || this.authService.isAdmin || this.authService.isCrmManager;
    const user = isStaff ? null : this.authService.currentUser;
    this.inquiryForm = {
      ...this.emptyInquiryForm(),
      name: user?.fullName || user?.userName || '',
      email: user?.email || '',
      phone: '',
      message: `I would like to schedule a viewing for ${this.title}.`,
    };
    this.viewingTimeOfDay = 'any';
    this.phoneCountry = 'GE';
    this.phoneDropdownOpen = false;
    const savedPhone = parsePhoneNumberFromString(user?.phoneNumber || '', 'GE');
    if (savedPhone?.country) {
      this.phoneCountry = savedPhone.country;
      this.inquiryForm.phone = savedPhone.formatNational();
    } else {
      this.inquiryForm.phone = user?.phoneNumber || '';
    }
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
    this.viewingCalendarMonth = new Date(start.getFullYear(), start.getMonth(), 1);
    this.writeViewingValue(
      start.getFullYear(),
      start.getMonth(),
      start.getDate(),
      this.timeOfDayHours.any,
      0,
    );
    this.inquiryError = '';
    this.inquirySubmitted = false;
    this.viewingDialogOpen = true;
    setTimeout(() => this.focusInitialControl(this.viewingDialog?.nativeElement));
  }

  closeViewingDialog(): void {
    if (this.inquirySubmitting) return;
    const focusTarget = this.previouslyFocusedElement;
    this.viewingDialogOpen = false;
    this.inquiryError = '';
    this.inquirySubmitted = false;
    this.previouslyFocusedElement = null;
    setTimeout(() => focusTarget?.focus());
  }

  submitViewingRequest(): void {
    if (!this.apartment || this.inquirySubmitting) return;

    const name = this.inquiryForm.name.trim();
    const email = this.inquiryForm.email.trim();
    // Numbers are parsed against the chosen country; typing a full +number overrides it.
    const parsedPhone = parsePhoneNumberFromString(
      this.inquiryForm.phone.trim(),
      this.phoneCountry,
    );
    const phone = parsedPhone?.isValid() ? parsedPhone.formatInternational() : '';
    const nationalPhone = this.inquiryForm.phone.replace(/[^\d]/g, '');
    const requestedViewingAt = this.toIsoDate(this.inquiryForm.requestedViewingAt);

    if (!name) {
      this.inquiryError = 'Please enter your name.';
      return;
    }
    if (nationalPhone.length < 5) {
      this.inquiryError = 'Please enter your phone number.';
      return;
    }
    if (!phone) {
      this.inquiryError = 'Please enter a valid phone number.';
      return;
    }
    if (!this.inquiryForm.consentToContact) {
      this.inquiryError = 'Please tick the box to agree to be contacted.';
      return;
    }
    if (!requestedViewingAt || Date.parse(requestedViewingAt) <= Date.now()) {
      this.inquiryError = 'Choose a future date and time for the viewing.';
      return;
    }

    this.inquirySubmitting = true;
    this.inquiryError = '';
    this.crmService
      .submitInquiry({
        apartmentId: this.apartment.id,
        name,
        email: email || undefined,
        phone: phone || undefined,
        requestedViewingAt,
        message: [this.inquiryForm.message.trim(), `Preferred time: ${this.viewingTimeLabel}`]
          .filter(Boolean)
          .join(' | '),
        consentToContact: this.inquiryForm.consentToContact, // ticked by the visitor
        website: this.inquiryForm.website,
      })
      .subscribe({
        next: () => {
          this.inquirySubmitting = false;
          this.inquirySubmitted = true;
          this.cdr.detectChanges();
          setTimeout(() => this.focusInitialControl(this.viewingDialog?.nativeElement));
        },
        error: (error: HttpErrorResponse) => {
          this.inquirySubmitting = false;
          this.inquiryError =
            error.status === 429
              ? 'Too many requests were sent. Please wait a few minutes and try again.'
              : error.error?.message || 'Your request could not be sent. Please try again.';
          this.cdr.detectChanges();
        },
      });
  }

  private get viewingTimeLabel(): string {
    return { morning: 'Morning', noon: 'Midday', evening: 'Evening', any: 'Any time' }[
      this.viewingTimeOfDay
    ];
  }

  get minimumViewingDate(): string {
    const date = new Date(Date.now() + 60 * 60 * 1000);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }

  viewingCalendarOpen = false;
  viewingCalendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  viewingTimeOfDay: 'morning' | 'noon' | 'evening' | 'any' = 'any';
  phoneCountry: CountryCode = 'GE';
  phoneDropdownOpen = false;
  phoneSearch = '';
  private phoneCountriesCache: { locale: string; list: PhoneCountryOption[] } | null = null;

  get phoneCountries(): PhoneCountryOption[] {
    const locale = this.calendarLocale;
    if (this.phoneCountriesCache?.locale === locale) return this.phoneCountriesCache.list;
    let names: Intl.DisplayNames;
    try {
      names = new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      names = new Intl.DisplayNames(['en'], { type: 'region' });
    }
    const list = getCountries()
      .map((code) => ({
        code,
        name: names.of(code) ?? code,
        flag: String.fromCodePoint(...[...code].map((char) => 127397 + char.charCodeAt(0))),
        callingCode: `+${getCountryCallingCode(code)}`,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
    this.phoneCountriesCache = { locale, list };
    return list;
  }

  get selectedPhoneCountry(): PhoneCountryOption | undefined {
    return this.phoneCountries.find((country) => country.code === this.phoneCountry);
  }

  get filteredPhoneCountries(): PhoneCountryOption[] {
    const query = this.phoneSearch.trim().toLowerCase();
    if (!query) return this.phoneCountries;
    return this.phoneCountries.filter(
      (country) =>
        country.name.toLowerCase().includes(query) ||
        country.code.toLowerCase().includes(query) ||
        country.callingCode.includes(query),
    );
  }

  togglePhoneDropdown(): void {
    this.phoneDropdownOpen = !this.phoneDropdownOpen;
    this.phoneSearch = '';
  }

  selectPhoneCountry(country: PhoneCountryOption): void {
    this.phoneCountry = country.code;
    this.phoneDropdownOpen = false;
    this.phoneSearch = '';
  }
  private readonly timeOfDayHours = { morning: 10, noon: 13, evening: 18, any: 12 } as const;

  get viewingTimeOptions(): { value: 'morning' | 'noon' | 'evening' | 'any'; label: string }[] {
    return [
      { value: 'morning', label: 'Morning' },
      { value: 'noon', label: 'Midday' },
      { value: 'evening', label: 'Evening' },
      { value: 'any', label: 'Any time' },
    ];
  }

  private get calendarLocale(): string {
    const language = this.translation.language$.value;
    return language === 'ka' ? 'ka-GE' : language === 'ru' ? 'ru-RU' : 'en-US';
  }

  /** Monday-first weekday initials in the current language. */
  get viewingWeekdayLabels(): string[] {
    return Array.from({ length: 7 }, (_, i) =>
      new Date(2024, 0, 1 + i).toLocaleDateString(this.calendarLocale, { weekday: 'short' }),
    );
  }

  setViewingTimeOfDay(value: 'morning' | 'noon' | 'evening' | 'any'): void {
    if (this.viewingSlotDisabled(value)) return;
    this.viewingTimeOfDay = value;
    const parsed = this.parseViewingValue();
    if (parsed)
      this.writeViewingValue(parsed.y, parsed.m, parsed.d, this.slotHour(value, parsed), 0);
  }

  /** Viewings need at least an hour's notice. */
  private static readonly VIEWING_NOTICE_HOURS = 1;
  /** Latest hour a viewing can start; "Any time" today falls back to the next free hour up to this. */
  private static readonly LAST_VIEWING_HOUR = 20;

  private isToday(parsed: { y: number; m: number; d: number }): boolean {
    const now = new Date();
    return (
      parsed.y === now.getFullYear() && parsed.m === now.getMonth() && parsed.d === now.getDate()
    );
  }

  /** Earliest bookable whole hour today. */
  private earliestHourToday(): number {
    const now = new Date();
    return now.getHours() + ApartmentDetail.VIEWING_NOTICE_HOURS + (now.getMinutes() > 0 ? 1 : 0);
  }

  /** Hour written for a slot; "Any time" on today moves to the next bookable hour. */
  private slotHour(
    value: 'morning' | 'noon' | 'evening' | 'any',
    parsed: { y: number; m: number; d: number },
  ): number {
    const hour = this.timeOfDayHours[value];
    if (value === 'any' && this.isToday(parsed)) return Math.max(hour, this.earliestHourToday());
    return hour;
  }

  /** A time slot that has already passed (or is under an hour away) on the chosen day. */
  viewingSlotDisabled(value: 'morning' | 'noon' | 'evening' | 'any'): boolean {
    const parsed = this.parseViewingValue();
    if (!parsed || !this.isToday(parsed)) return false;
    const earliest = this.earliestHourToday();
    if (value === 'any') return earliest > ApartmentDetail.LAST_VIEWING_HOUR;
    return this.timeOfDayHours[value] < earliest;
  }

  /** After the day changes, move off a slot that is no longer available. */
  private ensureViewingSlotAvailable(): void {
    if (!this.viewingSlotDisabled(this.viewingTimeOfDay)) {
      const parsed = this.parseViewingValue();
      if (parsed)
        this.writeViewingValue(
          parsed.y,
          parsed.m,
          parsed.d,
          this.slotHour(this.viewingTimeOfDay, parsed),
          0,
        );
      return;
    }
    const next = this.viewingTimeOptions
      .map((option) => option.value)
      .find((value) => !this.viewingSlotDisabled(value));
    if (next) this.setViewingTimeOfDay(next);
  }
  viewingHourOptions = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  viewingMinuteOptions = ['00', '15', '30', '45'];

  private parseViewingValue(): { y: number; m: number; d: number; h: number; min: number } | null {
    const value = this.inquiryForm.requestedViewingAt;
    if (!value) return null;
    const [datePart, timePart] = value.split('T');
    const [y, m, d] = (datePart || '').split('-').map(Number);
    const [h, min] = (timePart || '00:00').split(':').map(Number);
    if (!y || !m || !d) return null;
    return { y, m: m - 1, d, h: h || 0, min: min || 0 };
  }

  private writeViewingValue(y: number, m: number, d: number, h: number, min: number): void {
    const pad = (n: number) => String(n).padStart(2, '0');
    this.inquiryForm.requestedViewingAt = `${y}-${pad(m + 1)}-${pad(d)}T${pad(h)}:${pad(min)}`;
  }

  toggleViewingCalendar(): void {
    this.viewingCalendarOpen = !this.viewingCalendarOpen;
    if (this.viewingCalendarOpen) {
      const parsed = this.parseViewingValue();
      const base = parsed ? new Date(parsed.y, parsed.m, parsed.d) : new Date();
      this.viewingCalendarMonth = new Date(base.getFullYear(), base.getMonth(), 1);
    }
  }

  closeViewingCalendar(): void {
    this.viewingCalendarOpen = false;
  }

  @HostListener('document:click')
  handleDocumentClickForCalendar(): void {
    this.viewingCalendarOpen = false;
    this.phoneDropdownOpen = false;
  }

  shiftViewingMonth(offset: number): void {
    this.viewingCalendarMonth = new Date(
      this.viewingCalendarMonth.getFullYear(),
      this.viewingCalendarMonth.getMonth() + offset,
      1,
    );
  }

  canGoToPrevViewingMonth(): boolean {
    const now = new Date();
    return (
      this.viewingCalendarMonth.getFullYear() > now.getFullYear() ||
      (this.viewingCalendarMonth.getFullYear() === now.getFullYear() &&
        this.viewingCalendarMonth.getMonth() > now.getMonth())
    );
  }

  get viewingCalendarLabel(): string {
    return this.viewingCalendarMonth.toLocaleDateString(this.calendarLocale, {
      month: 'long',
      year: 'numeric',
    });
  }

  get viewingDateLabel(): string {
    const parsed = this.parseViewingValue();
    if (!parsed) return '';
    const date = new Date(parsed.y, parsed.m, parsed.d, parsed.h, parsed.min);
    return date.toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  get viewingCalendarDays(): {
    date: number;
    inMonth: boolean;
    selected: boolean;
    isToday: boolean;
    disabled: boolean;
    fullYear: number;
    fullMonth: number;
  }[] {
    const year = this.viewingCalendarMonth.getFullYear();
    const month = this.viewingCalendarMonth.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // Monday-first grid
    const gridStart = new Date(year, month, 1 - startOffset);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const parsed = this.parseViewingValue();

    const days = [];
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cellCount = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    for (let i = 0; i < cellCount; i++) {
      const cell = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const cellDay = new Date(cell.getFullYear(), cell.getMonth(), cell.getDate());
      days.push({
        date: cell.getDate(),
        inMonth: cell.getMonth() === month,
        selected:
          !!parsed &&
          parsed.y === cell.getFullYear() &&
          parsed.m === cell.getMonth() &&
          parsed.d === cell.getDate(),
        isToday: cellDay.getTime() === today.getTime(),
        disabled:
          cellDay.getTime() < today.getTime() ||
          (cellDay.getTime() === today.getTime() &&
            this.earliestHourToday() > ApartmentDetail.LAST_VIEWING_HOUR),
        fullYear: cell.getFullYear(),
        fullMonth: cell.getMonth(),
      });
    }
    return days;
  }

  /**
   * The day grid is rebuilt on every change detection. Without a stable key Angular replaced
   * every button each time, so a click that started on one button could land on a new one and
   * be lost, which left the date stuck on the default day.
   */
  trackViewingDay(_: number, day: { date: number; fullYear: number; fullMonth: number }): string {
    return day.fullYear + "-" + day.fullMonth + "-" + day.date;
  }

  selectViewingDay(day: {
    date: number;
    fullYear: number;
    fullMonth: number;
    disabled: boolean;
  }): void {
    if (day.disabled) return;
    this.writeViewingValue(
      day.fullYear,
      day.fullMonth,
      day.date,
      this.timeOfDayHours[this.viewingTimeOfDay],
      0,
    );
    this.ensureViewingSlotAvailable();
  }

  get viewingHour(): string {
    const parsed = this.parseViewingValue();
    return parsed ? String(parsed.h).padStart(2, '0') : '12';
  }

  get viewingMinute(): string {
    const parsed = this.parseViewingValue();
    return parsed ? String(parsed.min).padStart(2, '0') : '00';
  }

  setViewingHour(value: string): void {
    const parsed = this.parseViewingValue();
    const base = parsed ?? this.defaultViewingDate();
    this.writeViewingValue(base.y, base.m, base.d, Number(value), base.min);
  }

  setViewingMinute(value: string): void {
    const parsed = this.parseViewingValue();
    const base = parsed ?? this.defaultViewingDate();
    this.writeViewingValue(base.y, base.m, base.d, base.h, Number(value));
  }

  private defaultViewingDate(): { y: number; m: number; d: number; h: number; min: number } {
    const now = new Date(Date.now() + 60 * 60 * 1000);
    return { y: now.getFullYear(), m: now.getMonth(), d: now.getDate(), h: now.getHours(), min: 0 };
  }

  @HostListener('document:keydown', ['$event'])
  handleDialogKeydown(event: KeyboardEvent): void {
    if (this.photoViewerOpen && event.key === 'Escape') {
      event.preventDefault();
      this.closePhotoViewer();
      return;
    }
    if (this.photoTourOpen && event.key === 'Escape') {
      event.preventDefault();
      this.closePhotoTour();
      return;
    }
    if (this.photoViewerOpen && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      this.stepViewer(event.key === 'ArrowRight' ? 1 : -1);
      return;
    }

    if (!this.viewingDialogOpen) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeViewingDialog();
      return;
    }

    if (event.key === 'Tab') {
      this.trapDialogFocus(event, this.viewingDialog?.nativeElement);
    }
  }

  private focusInitialControl(dialog?: HTMLElement): void {
    if (!dialog) return;
    const preferred = dialog.querySelector<HTMLElement>('[data-initial-focus]');
    (preferred || this.focusableElements(dialog)[0] || dialog).focus();
  }

  private trapDialogFocus(event: KeyboardEvent, dialog?: HTMLElement): void {
    if (!dialog) return;
    const focusable = this.focusableElements(dialog);
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  private focusableElements(dialog: HTMLElement): HTMLElement[] {
    return Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
  }

  openMaps(): void {
    const destination =
      Number.isFinite(this.apartment?.propertyLatitude ?? this.apartment?.latitude) &&
      Number.isFinite(this.apartment?.propertyLongitude ?? this.apartment?.longitude)
        ? `${this.apartment!.propertyLatitude ?? this.apartment!.latitude},${this.apartment!.propertyLongitude ?? this.apartment!.longitude}`
        : this.address;
    window.open(
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(destination)}`,
      '_blank',
      'noopener',
    );
  }

  openWalkingDirections(place: NearbyPlace): void {
    const origin =
      Number.isFinite(this.apartment?.propertyLatitude ?? this.apartment?.latitude) &&
      Number.isFinite(this.apartment?.propertyLongitude ?? this.apartment?.longitude)
        ? `${this.apartment!.propertyLatitude ?? this.apartment!.latitude},${this.apartment!.propertyLongitude ?? this.apartment!.longitude}`
        : this.address;
    const destination = `${place.location.lat()},${place.location.lng()}`;
    window.open(
      `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=walking`,
      '_blank',
      'noopener',
    );
  }

  setNearbyPlaces(places: NearbyPlace[]): void {
    const order = ['transit_station', 'school', 'gym', 'park', 'supermarket'];
    this.nearbyPlaces = order.flatMap((category) => {
      const match = places.find(
        (place) => place.category === category && place.walkingMinutes !== undefined,
      );
      return match ? [match] : [];
    });
  }

  /** Nearest place names saved at upload ({"groceryDistanceMinutes": "Carrefour", ...}). */
  private get nearbyPlaceNames(): Record<string, string> {
    try {
      const names = JSON.parse(this.apartment?.nearbyPlaceNames || 'null');
      return names && typeof names === 'object' ? names : {};
    } catch {
      return {};
    }
  }

  /**
   * Nearby categories that matter to this visitor's Velven Match answers (this session).
   * Pet owners see pet shops and vets first; families schools; drivers of electric cars chargers.
   */
  private get nearbyPriorityKeys(): Set<string> {
    // Answers given earlier in this tab, or saved with "Save My Profile".
    if (!this.homeMatch.profile.propertyGoal) this.homeMatch.restoreFromSession();
    const profile = this.homeMatch.profile;
    const keys = new Set<string>();
    if (selectedPets(profile).length) {
      keys
        .add('petStoreDistanceMinutes')
        .add('veterinaryDistanceMinutes')
        .add('parkDistanceMinutes');
    }
    if (profile.children > 0) keys.add('schoolDistanceMinutes').add('kindergartenDistanceMinutes');
    if (profile.lifestyles.includes('Athlete')) keys.add('gymDistanceMinutes');
    if (profile.lifestyles.includes('Student')) {
      // A chosen university comes first; the nearest one only when none was chosen.
      if (profile.studentUniversityMode === 'NearUniversity' && profile.studentUniversityLatitude != null) keys.add('chosenUniversityMinutes');
      else keys.add('universityDistanceMinutes');
    }
    if (profile.transportation.includes('Metro')) keys.add('metroDistanceMinutes');
    if (profile.transportation.includes('Car') && profile.carFuelType === 'Electric')
      keys.add('evChargerDistanceMinutes');
    return keys;
  }

  get storedNearbyPlaces(): Array<{
    label: string;
    icon: string;
    minutes: number;
    mode: string;
    image?: string;
    name?: string;
  }> {
    const apartment = this.apartment;
    if (!apartment) return [];
    const names = this.nearbyPlaceNames;
    // Vake has no metro station of its own; show the neighborhood's park instead.
    const isVake = (apartment.district || '').trim().toLowerCase() === 'vake';
    const places = [
      isVake
        ? {
            label: 'Vake Park',
            icon: 'fa-tree',
            minutes: 10,
            image: '/icons/areas/vake-fountain.png',
          }
        : // Metro only counts as "nearby" within a 20-minute walk; farther away it is left out.
          {
            key: 'metroDistanceMinutes',
            label: 'Nearest metro',
            icon: 'fa-train-subway',
            minutes:
              Number(apartment.metroDistanceMinutes) <= 20
                ? apartment.metroDistanceMinutes
                : undefined,
          },
      {
        key: 'schoolDistanceMinutes',
        label: 'Nearest school',
        icon: 'fa-graduation-cap',
        minutes: apartment.schoolDistanceMinutes,
      },
      // Everyday services.
      {
        key: 'groceryDistanceMinutes',
        label: 'Nearest supermarket',
        icon: 'fa-basket-shopping',
        minutes: apartment.groceryDistanceMinutes,
      },
      {
        key: 'pharmacyDistanceMinutes',
        label: 'Nearest pharmacy',
        icon: 'fa-prescription-bottle-medical',
        minutes: apartment.pharmacyDistanceMinutes,
      },
      {
        key: 'gymDistanceMinutes',
        label: 'Nearest gym',
        icon: 'fa-dumbbell',
        minutes: apartment.gymDistanceMinutes,
      },
      {
        key: 'parkDistanceMinutes',
        label: 'Nearest park',
        icon: 'fa-tree',
        minutes: apartment.parkDistanceMinutes,
      },
      {
        key: 'kindergartenDistanceMinutes',
        label: 'Nearest kindergarten',
        icon: 'fa-children',
        minutes: apartment.kindergartenDistanceMinutes,
      },
      // The student's own university (Velven Match answer): walking time to it.
      ...(this.chosenUniversityPlace(apartment)),
      {
        key: 'universityDistanceMinutes',
        label: 'Nearest university',
        icon: 'fa-building-columns',
        minutes: apartment.universityDistanceMinutes,
      },
      {
        key: 'cafeDistanceMinutes',
        label: 'Nearest café',
        icon: 'fa-mug-hot',
        minutes: apartment.cafeDistanceMinutes,
      },
      {
        key: 'evChargerDistanceMinutes',
        label: 'Nearest EV charger',
        icon: 'fa-charging-station',
        minutes: apartment.evChargerDistanceMinutes,
      },
      // Pet services: shown first for pet owners, otherwise only when there is room.
      {
        key: 'petStoreDistanceMinutes',
        label: 'Nearest pet shop',
        icon: 'fa-paw',
        minutes: apartment.petStoreDistanceMinutes,
      },
      {
        key: 'veterinaryDistanceMinutes',
        label: 'Nearest vet clinic',
        icon: 'fa-stethoscope',
        minutes: apartment.veterinaryDistanceMinutes,
      },
    ];
    const priority = this.nearbyPriorityKeys;
    // Relevant places first, in the order they were added above (pets first for pet owners).
    const order = [...priority];
    const relevant = (place: { key?: string }) => {
      const rank = place.key ? order.indexOf(place.key) : -1;
      return rank < 0 ? order.length : rank;
    };
    // Out-of-town homes: a place too far to walk shows its drive time instead.
    const driving = nearbyDriveMinutes(apartment);
    const withMode = places.map((place) => {
      // Only universities from the approved list count; training centres are left out.
      // A student who chose a university (or said it does not matter) never sees the nearest
      // one: it can be a different school. Their own campus shows as "Your university".
      if (place.key === 'universityDistanceMinutes' && (this.studentAnsweredUniversity || !isListedUniversity(names[place.key]))) {
        return { ...place, minutes: undefined, mode: 'walk' };
      }
      const walk = Number(place.minutes);
      const drive = place.key ? driving[place.key] : undefined;
      if (place.minutes != null && Number.isFinite(walk) && (walk <= 20 || drive == null)) {
        return { ...place, minutes: walk, mode: 'walk' };
      }
      return { ...place, minutes: drive, mode: 'drive' };
    });
    return (
      withMode
        .filter((place): place is typeof place & { minutes: number } =>
          Number.isFinite(place.minutes),
        )
        // Walkable places first; stable sort keeps Velven Match priorities inside each group.
        .sort(
          (a, b) =>
            Number(a.mode === 'drive') - Number(b.mode === 'drive') || relevant(a) - relevant(b),
        )
        .slice(0, 9) // show up to 9 places (3 full rows)
        .map(({ key, ...place }) => ({
          ...place,
          name: key === 'chosenUniversityMinutes' ? this.chosenUniversityName : key ? names[key] : undefined,
        }))
    );
  }

  /** The university a student chose in Velven Match, in the page language. */
  private get chosenUniversityName(): string {
    const profile = this.homeMatch.profile;
    const choice = UNIVERSITY_CHOICES.find((item) => item.id === profile.studentUniversityId);
    return universityName(choice, this.translation.language$.value);
  }

  /** The Velven Match student answered "Near my university", "Metro flexibility" or "Does not matter". */
  private get studentAnsweredUniversity(): boolean {
    if (!this.homeMatch.profile.propertyGoal) this.homeMatch.restoreFromSession();
    const profile = this.homeMatch.profile;
    return !!profile.lifestyles?.includes('Student') && !!profile.studentUniversityMode;
  }

  private chosenUniversityPlace(apartment: Apartment): Array<{ key: string; label: string; icon: string; minutes: number | undefined }> {
    if (!this.homeMatch.profile.propertyGoal) this.homeMatch.restoreFromSession();
    const profile = this.homeMatch.profile;
    if (!profile.lifestyles?.includes('Student') || profile.studentUniversityMode !== 'NearUniversity') return [];
    const minutes = chosenUniversityMinutes(apartment as never, profile);
    if (minutes === undefined || minutes > 60) return [];
    return [{ key: 'chosenUniversityMinutes', label: 'Your university', icon: 'fa-graduation-cap', minutes: Math.max(1, Math.round(minutes)) }];
  }

  viewSimilar(index: number): void {
    const apartment = this.apartment;
    this.apartmentService.getApartments().subscribe((apartments) => {
      const target = apartments.filter((item) => item.id !== apartment?.id)[index];
      if (target) void this.router.navigate(['/apartments', target.id]);
    });
  }

  get agentName(): string {
    return (
      this.apartment?.agentName?.trim() ||
      (this.selectedAgent
        ? this.selectedAgent.fullName ||
          this.selectedAgent.name ||
          this.selectedAgent.userName ||
          this.selectedAgent.email ||
          'Agent'
        : // Homes owners list themselves have no agent yet: show Velven, never the owner's
          // own name or email (those stay private).
          this.getListingMetadata('Contact') || 'Velven')
    );
  }

  get agentProfileId(): string {
    return String(
      this.selectedAgent?.id ||
        this.selectedAgent?.userId ||
        this.apartment?.uploadedByUserId ||
        this.apartment?.uploaderUserId ||
        this.apartment?.uploadedById ||
        this.apartment?.agentUserId ||
        this.apartment?.agentId ||
        '',
    );
  }

  get agentRole(): string {
    return this.selectedAgent ? 'Real estate professional' : 'Property uploader';
  }

  get agentLocation(): string {
    return this.selectedAgent?.location || this.apartment?.address || '';
  }

  get agentImage(): string {
    return this.agentImageCandidates[this.agentImageIndex] || '';
  }

  private get agentImageCandidates(): string[] {
    const candidates = [
      this.selectedAgent?.profilePictureUrl,
      this.selectedAgent?.profilePicture,
      this.selectedAgent?.avatarUrl,
      this.apartment?.agentProfilePictureUrl,
      this.apartment?.agentProfilePicture,
      this.apartment?.uploaderProfilePictureUrl,
      this.apartment?.uploaderProfilePicture,
      this.apartment?.uploadedByProfilePictureUrl,
      this.apartment?.uploadedByProfilePicture,
      this.apartment?.profilePictureUrl,
      this.apartment?.profilePicture,
      this.currentUploaderProfilePicture,
    ]
      .map((value) => toMediaUrl(value))
      .filter((value): value is string => !!value);
    return [...new Set(candidates)];
  }

  private get currentUploaderProfilePicture(): string | undefined {
    const user = this.authService.currentUser;
    if (!user || !this.apartment) return undefined;
    const userId = String(user.id || '').toLowerCase();
    const uploaderIds = [
      this.apartment.userId,
      this.apartment.ownerId,
      this.apartment.createdById,
      this.apartment.applicationUserId,
      this.apartment.agentId,
      this.apartment.agentUserId,
      this.apartment.uploadedById,
      this.apartment.uploadedByUserId,
      this.apartment.uploaderUserId,
    ].map((value) => String(value || '').toLowerCase());
    const uploaderEmails = [
      this.apartment.userEmail,
      this.apartment.createdByEmail,
      this.apartment.agentEmail,
      this.apartment.uploadedByEmail,
    ].map((value) => String(value || '').toLowerCase());
    const isUploader =
      (!!userId && uploaderIds.includes(userId)) ||
      uploaderEmails.includes(user.email.toLowerCase());
    return isUploader ? user.profilePictureUrl || user.profilePicture : undefined;
  }

  get agentInitials(): string {
    const parts = this.agentName.trim().split(/\s+/).filter(Boolean);
    const initials =
      parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : parts[0]?.slice(0, 2) || 'U';
    return initials.toUpperCase();
  }

  handleAgentImageError(): void {
    this.agentImageIndex += 1;
    this.cdr.detectChanges();
  }

  get agentRating(): string {
    const rating = this.selectedAgent?.averageRating ?? this.selectedAgent?.rating;
    return rating !== undefined && rating !== null ? rating.toFixed(2) : 'Not rated yet';
  }

  get agentRatingCount(): string {
    const count = this.selectedAgent?.ratingCount;
    return count ? `(${count} review${count === 1 ? '' : 's'})` : '';
  }

  get agentBio(): string {
    return this.selectedAgent?.bio?.trim() || 'No bio has been provided yet.';
  }

  get agentEmail(): string {
    return (
      this.selectedAgent?.email?.trim() ||
      this.apartment?.agentEmail ||
      this.apartment?.uploadedByEmail ||
      this.apartment?.createdByEmail ||
      this.apartment?.userEmail ||
      this.getListingMetadata('Email') ||
      this.getListingMetadata('Owner Email')
    );
  }

  get agentExperience(): string {
    const deals = this.selectedAgent?.closedDeals;
    return deals
      ? `${this.agentName} has closed ${deals} deal${deals === 1 ? '' : 's'} on the platform.`
      : 'Agent experience details will appear here when the API returns them.';
  }

  private applyApartment(apartment: Apartment): void {
    this.apartment = apartment;
    this.mortgagePrice = Math.max(0, apartment.price || 0);
    this.mortgageDownPayment = Math.round(this.mortgagePrice * 0.2);
    this.phoneRevealed = false;
    this.agentImageIndex = 0;
    this.galleryImages = this.getApartmentImages(apartment);
  }

  private emptyInquiryForm(): ViewingInquiryForm {
    const date = new Date(Date.now() + 24 * 60 * 60 * 1000);
    date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
    const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
    return {
      name: '',
      email: '',
      phone: '',
      requestedViewingAt: localDate,
      message: '',
      consentToContact: false,
      website: '',
    };
  }

  private toIsoDate(value: string): string | undefined {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }

  private yesNo(value?: boolean): string {
    return value ? 'Yes' : 'No';
  }

  /** "VELVEN VERIFIED" only when the uploading agent explicitly ticked "Verified listing". */
  get isVerifiedListing(): boolean {
    return /(?:^|[|\r\n])\s*Verified listing:\s*Yes\b/i.test(this.apartment?.description || '');
  }

  /** "Sep 20, 2026" (or Georgian month names) — when staff last confirmed the listing. */
  get lastConfirmedLabel(): string {
    const value =
      this.apartment?.lastConfirmedAt ||
      (this.apartment?.isApproved !== false ? this.apartment?.createdAt : null);
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const locale =
      document.documentElement.lang === 'ka'
        ? 'ka-GE'
        : document.documentElement.lang === 'ru'
          ? 'ru-RU'
          : 'en-US';
    return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  get isForSale(): boolean {
    const deal = this.getListingMetadata('Deal') || this.getListingMetadata('Listing type');
    if (deal) return /sale|buy|იყიდება|продаж/i.test(deal);

    const title = this.apartment?.title || '';
    return /for\s+sale|buy|იყიდება|продаж/i.test(title);
  }

  private safeMortgageNumber(value: number): number {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  private localizedPropertyType(language: 'en' | 'ru'): string {
    const type =
      `${this.getListingMetadata('Type')} ${this.apartment?.apartmentStyle || ''}`.toLowerCase();
    // Commercial listings ("Type: Commercial area", "კომერციული ფართი") are not apartments (VELVEN-011).
    const commercial = /commercial|office|shop|კომერციულ|საოფისე|коммерч/i.test(
      `${type} ${this.apartment?.title || ''}`,
    );
    if (commercial) return language === 'ru' ? 'Коммерческое помещение' : 'Commercial space';
    const house = type.includes('house') || type.includes('villa') || type.includes('cottage');
    return language === 'ru' ? (house ? 'Дом' : 'Квартира') : house ? 'House' : 'Apartment';
  }

  private localizedPlace(language: AppLanguage, fallback?: string): string {
    const source =
      fallback || this.apartment?.district?.trim() || this.apartment?.address?.trim() || 'Tbilisi';
    const places: Record<string, { en: string; ka: string; ru: string }> = {
      tbilisi: { en: 'Tbilisi', ka: 'თბილისი', ru: 'Тбилиси' },
      vake: { en: 'Vake', ka: 'ვაკე', ru: 'Ваке' },
      saburtalo: { en: 'Saburtalo', ka: 'საბურთალო', ru: 'Сабуртало' },
      vera: { en: 'Vera', ka: 'ვერა', ru: 'Вера' },
      mtatsminda: { en: 'Mtatsminda', ka: 'მთაწმინდა', ru: 'Мтацминда' },
    };
    return places[source.toLowerCase()]?.[language] || fallback || source;
  }

  private generatedDescription(language: 'en' | 'ru'): string {
    const place = this.localizedPlace(language);
    const propertyType = this.localizedPropertyType(language).toLowerCase();
    const bedroomCount = this.bedrooms;
    const bathroomCount = this.bathrooms;
    if (language === 'ru') {
      const facts = [
        bedroomCount ? `${bedroomCount} спальн.` : '',
        bathroomCount ? `${bathroomCount} ванн.` : '',
        this.area ? `${this.area} м²` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return `Проверенный объект (${propertyType}) в районе ${place}.${facts ? ` ${facts}.` : ''} Свяжитесь с VELVEN, чтобы уточнить доступность и договориться о просмотре.`;
    }
    const facts = [
      bedroomCount ? `${bedroomCount} bedroom${bedroomCount === 1 ? '' : 's'}` : '',
      bathroomCount ? `${bathroomCount} bathroom${bathroomCount === 1 ? '' : 's'}` : '',
      this.area ? `${this.area} m²` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return `Verified ${propertyType} in ${place}.${facts ? ` ${facts}.` : ''} Contact VELVEN to confirm availability and arrange a viewing.`;
  }

  private ordinalSuffix(value: number): string {
    const mod100 = value % 100;
    if (mod100 >= 11 && mod100 <= 13) return 'th';
    if (value % 10 === 1) return 'st';
    if (value % 10 === 2) return 'nd';
    if (value % 10 === 3) return 'rd';
    return 'th';
  }

  private loadApartmentAgent(apartment: Apartment): void {
    const ownerIds = [
      apartment.userId,
      apartment.ownerId,
      apartment.createdById,
      apartment.applicationUserId,
      apartment.agentId,
      apartment.agentUserId,
      apartment.uploadedById,
      apartment.uploadedByUserId,
      apartment.uploaderUserId,
      this.getListingMetadata('Owner ID'),
      this.getListingMetadata('Uploader ID'),
    ].filter((value): value is string => !!value);
    const ownerEmails = [
      apartment.userEmail,
      apartment.createdByEmail,
      apartment.agentEmail,
      apartment.uploadedByEmail,
      this.getListingMetadata('Owner Email'),
      this.getListingMetadata('Email'),
    ]
      .filter((value): value is string => !!value)
      .map((value) => value.toLowerCase());

    // Listings uploaded without a stored agent/uploader ID or email (common for older or
    // bulk-imported listings) still name the agent as text. Fall back to matching that name
    // against a real agent account, so the avatar shows their photo and links to their
    // profile instead of falling back to plain initials with no link.
    const ownerNames = [
      apartment.agentName,
      apartment.uploadedByName,
      this.getListingMetadata('Contact'),
    ]
      .map((value) => (value || '').trim().toLowerCase())
      .filter((value): value is string => !!value);

    if (!ownerIds.length && !ownerEmails.length && !ownerNames.length) {
      this.selectedAgent = null;
      return;
    }

    this.agentService.getAgents().subscribe({
      next: (agents) => {
        this.selectedAgent =
          agents.find((agent) => {
            const agentIds = [agent.id, agent.userId]
              .filter((value) => value !== undefined && value !== null)
              .map((value) => String(value).toLowerCase());
            const agentEmail = agent.email?.toLowerCase();

            return (
              ownerIds.some((ownerId) => agentIds.includes(ownerId.toLowerCase())) ||
              (!!agentEmail && ownerEmails.includes(agentEmail))
            );
          }) ||
          agents.find((agent) => {
            const agentNames = [agent.fullName, agent.name, agent.userName]
              .map((value) => (value || '').trim().toLowerCase())
              .filter(Boolean);
            return agentNames.some((agentName) => ownerNames.includes(agentName));
          }) ||
          null;
        this.agentImageIndex = 0;
        this.cdr.detectChanges();
      },
      error: () => {
        this.selectedAgent = null;
        this.cdr.detectChanges();
      },
    });
  }

  private toSimilarApartment(apartment: Apartment, index: number): SimilarApartment {
    return {
      title: this.getLocation(apartment),
      address: apartment.address || 'Address not provided',
      distance: `${index + 3}.${apartment.id % 10} kilometers away`,
      price: apartment.price,
      rating: Math.min(4.8 + (apartment.id % 5) * 0.04, 5).toFixed(2),
      imageUrl:
        toMediaUrl(apartment.imageUrls?.[0] || apartment.imageUrl) || '/property-placeholder.svg',
    };
  }

  private getLocation(apartment: Apartment): string {
    const address = apartment.address?.trim();
    if (!address) return apartment.title || 'Tbilisi, Georgia';
    return address.split(',')[0].trim() || address;
  }

  private getListingMetadata(label: string): string {
    const description = this.apartment?.description || '';
    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (
      description
        .match(new RegExp(`(?:^|[|\\r\\n])\\s*${escapedLabel}:\\s*([^|\\r\\n]+)`, 'i'))?.[1]
        ?.trim() || ''
    );
  }

  private getApartmentImages(apartment: Apartment): string[] {
    const images = [...(apartment.imageUrls || []), apartment.imageUrl]
      .map((image) => toMediaUrl(image))
      .filter((image): image is string => !!image);
    const uniqueImages = [...new Set(images)].slice(0, 15);

    this.realPhotoCount = uniqueImages.length;
    return uniqueImages;
  }
}
