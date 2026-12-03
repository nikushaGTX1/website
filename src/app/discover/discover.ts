import { explainHomeMatch, type LifestyleInsight } from '../ai-home-match/services/match-explanations';
import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { clientRelativeTime } from '../utils/client-relative-time';
import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit } from '@angular/core';
import { claimEscape, escapeAlreadyHandled } from '../utils/escape-layer';
import { InterestedClients } from '../interested-clients/interested-clients';
import { NgFor, NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Subscription, catchError, forkJoin, of, timer } from 'rxjs';
import { Apartment } from '../models/apartment';
import { SavedSearch, SavedSearchMatchRecord } from '../models/client';
import { EMPTY_HOME_MATCH_PROFILE, HomeMatchProfile } from '../ai-home-match/models/home-match-profile';
import { HomeMatchResult } from '../ai-home-match/models/home-match-result';
import { HomeMatchService } from '../ai-home-match/services/home-match.service';
import { answerLabel, answerList, bedroomsLabel } from '../ai-home-match/services/answer-labels';
import { budgetRangeUsd, compareCheaperFits, compareMatchOrder, evaluateMandatoryRequirements, formatBudgetAmount, fromUsd, isCheaperFit, isNeighbourhoodFit, selectedPets } from '../ai-home-match/services/mandatory-requirements';
import { cheaperThanBudgetUsd, specifiedBudgetUsd } from '../ai-home-match/services/match-ranking';
import { hasPrivateParking, rankedPriorities } from '../ai-home-match/services/priority-scoring';
import type { HomeMatchApartment } from '../ai-home-match/models/home-match-result';
import { ApartmentService } from '../services/apartment.service';
import { AuthService } from '../services/auth.service';
import { ClientService } from '../services/client.service';
import { CurrencyService } from '../services/currency.service';
import { FavoriteService } from '../services/favorite.service';
import { TranslationService } from '../services/translation.service';
import { DiscoverCard } from './discover-card/discover-card';
import { VelvenLifestyleAvatarComponent } from '../ai-home-match/lifestyle-avatar/lifestyle-avatar.component';
import { ListingInterestService } from '../services/listing-interest.service';

type DiscoverTab = 'new' | 'all' | 'saved' | 'clients';
type SortOrder = 'best' | 'newest' | 'price-low' | 'price-high';

/** One home in a Discover list. */
interface DiscoverItem {
  apartment: Apartment;
  searchId: number;
  /** Lifestyle ranking from Velven Match (higher is better). */
  score: number;
  needsCheck: boolean;
  /** "18 December" when the home is not free by the client's move-in date. */
  availableFrom?: string;
  /** Position in the Velven Match results for this search (0 = first). */
  order: number;
  isNew: boolean;
  matchedAt?: string;
  /** Velven Match's reasons this home fits ("Why it fits" on the card). */
  reasons: LifestyleInsight[];
  /** Over the budget: "Matches 3 of your 5 priorities, but exceeds your budget by $120." */
  budgetNote?: string;
  /** "$400 below your specified budget" (4+ priorities matched, cheaper than the minimum budget). */
  savingBadge?: string;
}

/** What the page shows for each saved search. */
interface SearchView {
  search: SavedSearch;
  matches: DiscoverItem[];
  /** Velven Match could not be run for this search (network); counts are unknown. */
  failed: boolean;
}

/**
 * Velven Discover: the client's saved Velven Match searches, homes published since that match
 * them ("New for you"), every current match, and saved homes. Matches come from the same
 * pipeline as Velven Match itself (API ranking + mandatory requirements on the website).
 */
@Component({
  selector: 'app-discover',
  templateUrl: './discover.html',
  styleUrl: './discover.css',
  imports: [NgIf, NgFor, FormsModule, RouterLink, DiscoverCard, InterestedClients, VelvenLifestyleAvatarComponent],
})
export class Discover implements OnInit, OnDestroy {
  private readonly destroyRef = inject(DestroyRef);
  loading = true;
  matchesLoading = false;
  errorMessage = '';
  searches: SearchView[] = [];
  /** null = every saved search. */
  selectedSearchId: number | null = null;
  tab: DiscoverTab = 'new';
  sort: SortOrder = 'best';
  sortOpen = false;
  readonly sortOptions: Array<{ value: SortOrder; label: string; icon: string }> = [
    { value: 'best', label: 'Best match', icon: 'fa-solid fa-wand-magic-sparkles' },
    { value: 'newest', label: 'Newest', icon: 'fa-regular fa-clock' },
    { value: 'price-low', label: 'Price: low to high', icon: 'fa-solid fa-arrow-up-wide-short' },
    { value: 'price-high', label: 'Price: high to low', icon: 'fa-solid fa-arrow-down-wide-short' },
  ];

  get sortLabel(): string {
    return this.sortOptions.find((option) => option.value === this.sort)?.label ?? 'Best match';
  }

  chooseSort(value: SortOrder): void {
    this.sort = value;
    this.sortOpen = false;
  }

  @HostListener('document:click', ['$event'])
  closeSortOnOutsideClick(event: MouseEvent): void {
    if (this.savedSortOpen) {
      const saved = this.host?.nativeElement.querySelector('.saved-sort-menu');
      if (saved && !saved.contains(event.target as Node)) this.savedSortOpen = false;
    }
    if (!this.sortOpen) return;
    const menu = this.host?.nativeElement.querySelector('.sort-menu:not(.saved-sort-menu)');
    if (menu && !menu.contains(event.target as Node)) this.sortOpen = false;
  }

  @HostListener('document:keydown.escape', ['$event'])
  closeSortOnEscape(event: Event): void {
    if ((!this.sortOpen && !this.savedSortOpen) || escapeAlreadyHandled(event)) return;
    claimEscape(event);
    this.sortOpen = false;
    this.savedSortOpen = false;
  }
  /** Quick refinements on top of the saved criteria (the saved search itself never changes). */
  refine = { parking: false, petFriendly: false };
  highlightedApartmentId: number | null = null;
  justSaved = false;
  pendingSaveBusy = false;
  get hasPendingSearch(): boolean { return this.client.hasPendingSearch(); }
  retryPendingSearch(): void {
    if (this.pendingSaveBusy) return;
    this.pendingSaveBusy = true;
    this.subscriptions.add(this.client.savePendingSearch().pipe(takeUntilDestroyed(this.destroyRef)).subscribe((id) => {
      this.pendingSaveBusy = false;
      if (id) { this.selectedSearchId = id; this.load(); }
      else this.actionError = 'Could not save your search. Your answers are kept. Please try again.';
      this.cdr.markForCheck();
    }));
  }

  confirmDeleteId: number | null = null;
  busySearchId: number | null = null;
  actionError = '';

  private newRecords: SavedSearchMatchRecord[] = [];
  private catalogue = new Map<number, Apartment>();
  private favoriteIds = new Set<number>();
  private subscriptions = new Subscription();
  private loadSubscription?: Subscription;
  private matchSubscription?: Subscription;

  constructor(
    private client: ClientService,
    private homeMatch: HomeMatchService,
    private apartments: ApartmentService,
    private favorites: FavoriteService,
    private currency: CurrencyService,
    private auth: AuthService,
    private route: ActivatedRoute,
    private router: Router,
    private cdr: ChangeDetectorRef,
    readonly translation: TranslationService,
    // Optional so tests can build the page without a DOM element.
    private host?: ElementRef<HTMLElement>,
  ) {}

  ngOnInit(): void {
    this.subscriptions.add(this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((query) => {
    this.selectedSearchId = Number(query.get('search')) || null;
    this.highlightedApartmentId = Number(query.get('apartment')) || null;
    this.justSaved = query.get('saved') === '1';
    this.refine = { parking: query.get('parking') === '1', petFriendly: query.get('pets') === '1' };
    const tab = query.get('tab');
    if (tab === 'all' || tab === 'saved' || tab === 'new' || tab === 'clients') this.tab = tab;
    // A "client interested" notification links to one listing: open Clients for you.
    else if (query.get('interestApartment')) this.tab = 'clients';
    else this.tab = 'new';
    if (!this.loading && !this.matchesLoading) this.revealHighlightedApartment();
    }));

    this.subscriptions.add(
      this.favorites.favoriteIds$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((ids) => {
        this.favoriteIds = ids;
        this.cdr.markForCheck();
      }),
    );
    this.load();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.loadSubscription?.unsubscribe();
    this.matchSubscription?.unsubscribe();
  }

  get firstName(): string {
    return (this.auth.currentUser?.fullName || '').trim().split(/\s+/)[0] || '';
  }

  // ---------- Loading ----------

  load(): void {
    this.matchesLoading = false;
    this.loadSubscription?.unsubscribe();
    this.matchSubscription?.unsubscribe();
    this.loading = true;
    this.errorMessage = '';
    this.loadSubscription = forkJoin({
      searches: this.client.getSearches(),
      records: this.client.getMatches(),
      // Always fresh: an agent's edit (price, parking, pets...) must show at once.
      catalogue: this.apartments.getApartmentsFresh(),
      favorites: this.favorites.loadFavorites(true),
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ({ searches, records, catalogue }) => {
        this.catalogue = new Map(catalogue.map((apartment) => [apartment.id, apartment]));
        this.newRecords = records;
        this.searches = searches.map((search) => ({ search, matches: [], failed: false }));
        if (this.selectedSearchId && !searches.some((search) => search.id === this.selectedSearchId))
          this.selectedSearchId = null;
        // Searches are not mixed: Discover opens on the newest search unless the visitor
        // picked "every search" or arrived from a link to one listing.
        if (!this.selectedSearchId && !this.showEverySearch && !this.highlightedApartmentId && searches.length)
          this.selectedSearchId = this.newestSearchId(searches);
        this.loading = false;
        this.cdr.detectChanges();
        this.loadMatches();
      },
      error: () => {
        this.loading = false;
        this.errorMessage = 'We could not load Velven Discover right now. Please try again.';
        this.cdr.detectChanges();
      },
    });
  }

  /** Runs Velven Match for every saved search (the same results the client saw when searching). */
  private loadMatches(): void {
    if (!this.searches.length) return;
    this.matchesLoading = true;
    const views = [...this.searches];
    this.matchSubscription = forkJoin(
      views.map((view) =>
        this.homeMatch.findRankedMatches(view.search.profile).pipe(catchError(() => of(null))),
      ),
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe((results) => {
      results.forEach((result, index) => {
        if (this.searches.includes(views[index])) this.applyResults(views[index], result);
      });
      this.matchesLoading = false;
      this.cdr.detectChanges();
      this.revealHighlightedApartment();
    });
  }

  private applyResults(view: SearchView, results: HomeMatchResult[] | null): void {
    if (!results) {
      view.failed = true;
      view.matches = [];
      return;
    }
    const profile = view.search.profile;
    const newIds = new Map(
      this.newRecords
        .filter((record) => record.savedSearchId === view.search.id)
        .map((record) => [record.apartmentId, record]),
    );
    view.failed = false;
    view.matches = results
      .map((result) => ({
        result,
        ...((requirement) => ({
          status: requirement.status,
          confirmations: requirement.confirmations,
          // "Cheaper homes that fit your priorities", as on the Velven Match results page.
          cheaper: isCheaperFit(requirement, result.satisfiedPriorityCount, profile),
          nearby: isNeighbourhoodFit(requirement),
          petsUnconfirmed: requirement.confirmations.some((note) => note.startsWith("Pets:")),
          availableFrom: requirement.confirmations.find((note) => note.startsWith('Available from '))?.slice('Available from '.length),
        }))(
          evaluateMandatoryRequirements(result.apartment, profile, this.currency.rates),
        ),
      }))
      // The same homes as Velven Match shows: its matches, then the cheaper homes that fit the
      // priorities. Other alternatives stay out.
      .filter(({ status, cheaper, nearby }) => status !== 'alternative' || cheaper || nearby)
      // Same order as the Velven Match results page: matches, nearby neighbourhoods, cheaper homes.
      .sort((a, b) => (Number(a.cheaper) * 2 + Number(a.nearby)) - (Number(b.cheaper) * 2 + Number(b.nearby)) || (a.cheaper
        ? compareCheaperFits(a.result, b.result)
        : compareMatchOrder(
            { status: a.status, apartment: a.result.apartment, score: a.result.rankingScore ?? a.result.matchScore ?? 0, confirmations: a.confirmations },
            { status: b.status, apartment: b.result.apartment, score: b.result.rankingScore ?? b.result.matchScore ?? 0, confirmations: b.confirmations },
            profile,
          )))
      .map(({ result, petsUnconfirmed, availableFrom, cheaper, nearby }, order): DiscoverItem | null => {
        const apartment = this.catalogue.get(result.apartment.id) ?? (result.apartment as unknown as Apartment);
        if (!apartment) return null;
        const record = newIds.get(result.apartment.id);
        return {
          apartment,
          searchId: view.search.id,
          score: result.rankingScore ?? result.matchScore ?? 0,
          order,
          // Only pets are called out on the card; other open details stay on the property page.
          needsCheck: petsUnconfirmed,
          availableFrom,
          isNew: !!record && !record.seenAt,
          matchedAt: record?.matchedAt,
          // Same "Why it fits" as the property page: pets, then ranked priorities, then lifestyle.
          reasons: explainHomeMatch(result.apartment, profile).slice(0, 3),
          savingBadge: this.savingBadge(result, profile),
          budgetNote: nearby
            ? 'In a nearby neighbourhood; everything else fits.'
            : cheaper
            ? 'Cheaper than your minimum budget, and it fits your priorities.'
            : (result.budgetExcessUsd ?? 0) > 0
            ? `Matches ${result.satisfiedPriorityCount ?? 0} of your ${rankedPriorities(profile).length} priorities, but exceeds your budget by ${(result.budgetExcessUsd ?? 0).toLocaleString('en-US')}.`
            : '',
        };
      })
      .filter((item): item is DiscoverItem => !!item);
  }

  /** "$400 below your specified budget": 4+ ranked priorities matched and cheaper than the minimum budget. */
  private savingBadge(result: HomeMatchResult, profile: HomeMatchProfile): string {
    const budget = specifiedBudgetUsd(budgetRangeUsd(profile, this.currency.rates));
    const saving = cheaperThanBudgetUsd(Number(result.apartment.price), budget, result.matchedPriorityCount ?? 0, rankedPriorities(profile).length);
    if (!saving) return '';
    return formatBudgetAmount(fromUsd(saving, profile.currency, this.currency.rates), profile.currency) + ' below your specified budget';
  }

  // ---------- Lists ----------

  get selectedViews(): SearchView[] {
    return this.selectedSearchId
      ? this.searches.filter((view) => view.search.id === this.selectedSearchId)
      : this.searches;
  }

  get hasFailedSearch(): boolean { return this.selectedViews.some(view => view.failed); }

  get selectedSearch(): SavedSearch | null {
    return this.searches.find((view) => view.search.id === this.selectedSearchId)?.search ?? null;
  }

  /** New matches: published after the search was saved and still meeting every must-have. */
  get newItems(): DiscoverItem[] {
    const items = this.selectedViews.flatMap((view) =>
      view.matches.filter((item) => this.isRecordedMatch(item)),
    );
    return this.sorted(this.unique(items), true);
  }

  get allItems(): DiscoverItem[] {
    return this.sorted(this.unique(this.selectedViews.flatMap((view) => view.matches)).filter((item) => this.passesRefine(item)));
  }

  get savedApartments(): Apartment[] {
    return [...this.favoriteIds]
      .map((id) => this.catalogue.get(id))
      .filter((apartment): apartment is Apartment => !!apartment);
  }

  /** Saved page chips: every saved home, ones Velven Match found, or the rest. */
  savedFilter: 'all' | 'matched' | 'other' = 'all';
  savedSort: 'recent' | 'priceAsc' | 'priceDesc' = 'recent';
  savedSortOpen = false;
  readonly savedSortOptions = [
    { value: 'recent' as const, label: 'Recently saved', icon: 'fa-regular fa-clock' },
    { value: 'priceAsc' as const, label: 'Price: low to high', icon: 'fa-solid fa-arrow-up-short-wide' },
    { value: 'priceDesc' as const, label: 'Price: high to low', icon: 'fa-solid fa-arrow-down-wide-short' },
  ];
  get savedSortLabel(): string {
    return this.savedSortOptions.find((option) => option.value === this.savedSort)?.label ?? 'Recently saved';
  }

  /** Velven Match result for a saved home, when any saved search found it. */
  savedMatch(apartment: Apartment): DiscoverItem | undefined {
    for (const view of this.searches) {
      const item = view.matches.find((match) => match.apartment.id === apartment.id);
      if (item) return item;
    }
    return undefined;
  }

  get savedMatchedCount(): number {
    return this.savedApartments.filter((apartment) => this.savedMatch(apartment)).length;
  }

  get savedList(): Apartment[] {
    const list = this.savedApartments.filter((apartment) =>
      this.savedFilter === 'all' ? true : this.savedFilter === 'matched' ? !!this.savedMatch(apartment) : !this.savedMatch(apartment),
    );
    // favoriteIds keeps save order, so the newest save is last.
    if (this.savedSort === 'recent') return list.reverse();
    const direction = this.savedSort === 'priceAsc' ? 1 : -1;
    return list.sort((a, b) => ((a.price ?? 0) - (b.price ?? 0)) * direction);
  }

  get unseenCount(): number {
    return this.newItems.filter((item) => item.isNew).length;
  }

  get totalMatches(): number {
    return this.unique(this.searches.flatMap((view) => view.matches)).length;
  }

  matchCount(view: SearchView): number {
    return view.matches.length;
  }

  newCount(view: SearchView): number {
    return view.matches.filter((item) => item.isNew).length;
  }

  private isRecordedMatch(item: DiscoverItem): boolean {
    return this.newRecords.some(
      (record) => record.savedSearchId === item.searchId && record.apartmentId === item.apartment.id,
    );
  }

  /** The same home can match several searches: show it once (unseen wins). */
  /** Homes the client marked "Not for me", kept in this browser only. */
  notForMe = new Set<number>(Discover.readNotForMe());

  private static readNotForMe(): number[] {
    try {
      const ids = JSON.parse(localStorage.getItem("velven.discover.notForMe") || "[]");
      return Array.isArray(ids) ? ids.filter((id) => typeof id === "number") : [];
    } catch {
      return [];
    }
  }

  /** "Don't like" toggles: the home stays in the list but moves to the end of its search. */
  onNotForMe(apartment: Apartment): void {
    if (this.notForMe.has(apartment.id)) this.notForMe.delete(apartment.id);
    else { this.notForMe.add(apartment.id); this.liked.delete(apartment.id); this.saveLiked(); }
    try {
      localStorage.setItem("velven.discover.notForMe", JSON.stringify([...this.notForMe]));
    } catch {
      /* Storage blocked: kept for this visit only. */
    }
  }

  /** Homes the client liked (kept in this browser; the agent is notified once per home). */
  private readonly interest = inject(ListingInterestService);
  liked = new Set<number>(Discover.readIds("velven.discover.liked"));
  /** The card that just got a like, for its short lift animation. */
  likePopId: number | null = null;

  private static readIds(key: string): number[] {
    try {
      const ids = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(ids) ? ids.filter((id) => typeof id === "number") : [];
    } catch {
      return [];
    }
  }

  private saveLiked(): void {
    try { localStorage.setItem("velven.discover.liked", JSON.stringify([...this.liked])); } catch { /* blocked */ }
  }

  onLike(item: DiscoverItem): void {
    const id = item.apartment.id;
    if (this.liked.has(id)) { this.liked.delete(id); this.saveLiked(); return; }
    this.liked.add(id);
    this.notForMe.delete(id);
    this.saveLiked();
    try { localStorage.setItem("velven.discover.notForMe", JSON.stringify([...this.notForMe])); } catch { /* blocked */ }
    this.likePopId = id;
    this.subscriptions.add(timer(700).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.likePopId === id) this.likePopId = null;
      this.cdr.markForCheck();
    }));
    this.interest.like(id, item.searchId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ error: () => undefined });
  }

  private unique(items: DiscoverItem[]): DiscoverItem[] {
    const byId = new Map<number, DiscoverItem>();
    for (const item of items) {
      const current = byId.get(item.apartment.id);
      if (!current || (item.isNew && !current.isNew) || (item.isNew === current.isNew && item.score > current.score)) byId.set(item.apartment.id, item);
    }
    return [...byId.values()];
  }

  private passesRefine(item: DiscoverItem): boolean {
    const apartment = item.apartment;
    return (
      (!this.refine.parking || hasPrivateParking(apartment as unknown as HomeMatchApartment)) &&
      (!this.refine.petFriendly || !!apartment.isPetFriendly)
    );
  }

  private sorted(items: DiscoverItem[], newestFirst = false): DiscoverItem[] {
    const order = newestFirst && this.sort === 'best' ? 'newest' : this.sort;
    const time = (item: DiscoverItem) =>
      new Date(item.matchedAt || item.apartment.createdAt || 0).getTime();
    const disliked = (item: DiscoverItem) => (this.notForMe.has(item.apartment.id) ? 1 : 0);
    return [...items].sort((a, b) => {
      // "Don't like" moves a home to the end of the list instead of removing it.
      if (disliked(a) !== disliked(b)) return disliked(a) - disliked(b);
      // Liked homes rise to the top of their list.
      const liked = (item: DiscoverItem) => (this.liked.has(item.apartment.id) ? 0 : 1);
      if (liked(a) !== liked(b)) return liked(a) - liked(b);
      if (order === 'price-low') return a.apartment.price - b.apartment.price;
      if (order === 'price-high') return b.apartment.price - a.apartment.price;
      if (order === 'newest') return time(b) - time(a);
      if (!this.selectedSearchId && a.searchId !== b.searchId)
        return this.searchRecency(a.searchId) - this.searchRecency(b.searchId);
      return a.order - b.order || b.score - a.score;
    });
  }

  searchName(item: DiscoverItem): string {
    if (this.selectedSearchId || this.searches.length < 2) return '';
    return this.searches.find((view) => view.search.id === item.searchId)?.search.name ?? '';
  }

  trackItem = (_: number, item: DiscoverItem): number => item.apartment.id;
  trackApartment = (_: number, apartment: Apartment): number => apartment.id;
  trackSearch = (_: number, view: SearchView): number => view.search.id;

  // ---------- Selection and deep links ----------

  /** True when the visitor chose to see every search together. */
  private showEverySearch = false;

  private newestSearchId(searches: SavedSearch[]): number {
    const time = (search: SavedSearch) => new Date(search.updatedAt || search.createdAt || 0).getTime();
    return [...searches].sort((a, b) => time(b) - time(a) || b.id - a.id)[0].id;
  }

  /** Newest search first (0), older ones after: used to keep older searches' homes lower. */
  private searchRecency(searchId: number): number {
    const time = (search: SavedSearch) => new Date(search.updatedAt || search.createdAt || 0).getTime();
    const order = [...this.searches].map((view) => view.search).sort((a, b) => time(b) - time(a) || b.id - a.id);
    const index = order.findIndex((search) => search.id === searchId);
    return index < 0 ? order.length : index;
  }

  selectSearch(id: number | null): void {
    this.showEverySearch = id === null;
    this.selectedSearchId = id;
    this.highlightedApartmentId = null;
    this.syncUrl();
  }

  setTab(tab: DiscoverTab): void {
    // A tab the user picks wins over an alert link (?apartment=…), which would jump back to that home.
    this.highlightedApartmentId = null;
    this.tab = tab;
    this.syncUrl();
  }

  /** Keeps the selection in the address, so a refresh or a shared link opens the same view. */
  private syncUrl(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      replaceUrl: true,
      queryParams: {
        search: this.selectedSearchId ?? null,
        tab: this.tab === 'new' ? null : this.tab,
        apartment: this.highlightedApartmentId ?? null,
        parking: this.refine.parking ? 1 : null,
        pets: this.refine.petFriendly ? 1 : null,
        saved: null,
      },
    }).then(() => {
      // "Back to results" on a listing returns to this exact view (search, tab, filters).
      try { sessionStorage.setItem('velven.discover.lastUrl', this.router.url); } catch { /* storage blocked */ }
    });
  }

  toggleRefine(key: 'parking' | 'petFriendly'): void {
    this.refine = { ...this.refine, [key]: !this.refine[key] };
    this.syncUrl();
  }

  /** Alert deep link: open the tab that holds the home, scroll to it and mark it seen. */
  private revealHighlightedApartment(): void {
    const id = this.highlightedApartmentId;
    if (!id) return;
    const inNew = this.newItems.some((item) => item.apartment.id === id);
    const inAll = this.selectedViews.some((view) => view.matches.some((item) => item.apartment.id === id));
    if (!inNew && !inAll && this.selectedSearchId) {
      // Not in this search any more (e.g. its preferences changed): try every search.
      this.selectedSearchId = null;
    }
    this.tab = inNew ? 'new' : 'all';
    this.cdr.detectChanges();
    this.subscriptions.add(timer(120).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      document.getElementById(`match-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    this.markSeen([id]);
  }

  /** Opening a home clears its "New match" badge. */
  onOpened(apartment: Apartment): void {
    this.markSeen([apartment.id]);
  }

  markAllSeen(): void {
    this.markSeen(this.newItems.filter((item) => item.isNew).map((item) => item.apartment.id));
  }

  private markSeen(ids: number[]): void {
    const unseen = ids.filter((id) => this.newItems.some((item) => item.apartment.id === id && item.isNew));
    if (!unseen.length) return;
    const previous = this.newRecords.map(record => ({ ...record }));
    const now = new Date().toISOString();
    for (const record of this.newRecords)
      if (unseen.includes(record.apartmentId) && !record.seenAt) record.seenAt = now;
    for (const view of this.searches)
      for (const item of view.matches) if (unseen.includes(item.apartment.id)) item.isNew = false;
    this.subscriptions.add(this.client.markMatchesSeen(unseen).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ error: () => {
      this.newRecords = previous;
      for (const view of this.searches) for (const item of view.matches)
        item.isNew = previous.some(r => r.savedSearchId === item.searchId && r.apartmentId === item.apartment.id && !r.seenAt);
      this.client.refreshSummary();
      this.failAction('Could not save viewed status. Please try again.');
    } }));
  }

  // ---------- Saved search actions ----------

  toggleNotifications(search: SavedSearch): void {
    if (this.busySearchId) return;
    this.busySearchId = search.id;
    const enabled = !search.notificationsEnabled;
    search.notificationsEnabled = enabled;
    this.client.updateSearch(search.id, { notificationsEnabled: enabled }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => { this.busySearchId = null; this.cdr.markForCheck(); },
      error: () => {
        search.notificationsEnabled = !enabled;
        this.failAction('Could not change alerts for this search. Please try again.');
      },
    });
  }

  deleteSearch(search: SavedSearch): void {
    this.busySearchId = search.id;
    this.client.deleteSearch(search.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.searches = this.searches.filter((view) => view.search.id !== search.id);
        this.newRecords = this.newRecords.filter((record) => record.savedSearchId !== search.id);
        if (this.selectedSearchId === search.id) this.selectSearch(null);
        this.confirmDeleteId = null;
        this.busySearchId = null;
        this.cdr.detectChanges();
      },
      error: () => this.failAction('Could not delete the search. Please try again.'),
    });
  }

  /** Opens Velven Match with this search's answers; finishing it updates the saved search. */
  editPreferences(search: SavedSearch): void {
    this.homeMatch.saveToSession(search.profile);
    void this.router.navigate(['/ai-home-match'], { queryParams: { editSearch: search.id } });
  }

  private failAction(message: string): void {
    this.busySearchId = null;
    this.actionError = message;
    this.cdr.detectChanges();
  }

  // ---------- Search card text ----------

  /** The search summarised in the "Your search" bar: the selected one, else the first. */
  get summarySearch(): SavedSearch | null {
    return this.selectedSearch ?? this.searches[0]?.search ?? null;
  }

  summaryPets(profile: HomeMatchProfile): string {
    const pets = profile.propertyGoal === 'Rent' ? selectedPets(profile) : [];
    return pets.length ? answerList(pets) : '';
  }

  moveInText(profile: HomeMatchProfile): string {
    return profile.moveInDate || (profile.moveInTiming ? answerLabel(profile.moveInTiming) : '');
  }

  /** "My preferences" in the side menu: scroll to the saved searches. */
  scrollToSearches(): void {
    // The preferences list is not on the "Clients for you" page: open My homes first, then scroll.
    const target = () => document.getElementById('searches-title');
    if (!target()) this.setTab('all');
    setTimeout(() => target()?.scrollIntoView({ behavior: 'smooth', block: 'start' }), target() ? 0 : 120);
  }

  /** The same character on every saved-search card. */
  readonly searchCardCharacter: HomeMatchProfile = {
    ...EMPTY_HOME_MATCH_PROFILE,
    gender: 'Female',
    householdType: 'Couple',
    adults: 2,
    petTypes: [],
    petType: 'None',
    hasPet: false,
    lifestyles: [],
  };

  /**
   * Card title from the search's answers (areas, then Rent/Buy), each piece in its own
   * element so the site translation shows them all in the visitor's language. The stored
   * name was saved in whatever language was active then ("ვაკე · Rent" next to "Vake · Rent").
   */
  searchTitleParts(profile: HomeMatchProfile): string[] {
    const areas = (profile.districts || []).filter((d) => d !== 'SelectOnMap').map((d) => answerLabel(d));
    const where = areas.length ? areas : [profile.selectedMapArea ? 'Selected map area' : 'Flexible location'];
    return [...where, profile.propertyGoal === 'Buy' ? 'Buy' : 'Rent'];
  }

  goalLabel(profile: HomeMatchProfile): string {
    return profile.propertyGoal === 'Buy' ? 'Buy' : 'Rent';
  }

  locationText(profile: HomeMatchProfile): string {
    if (profile.locationFlexible) return 'Flexible';
    if (profile.districts?.length) return answerList(profile.districts.filter((district) => district !== 'SelectOnMap'));
    return profile.selectedMapArea ? 'Selected map area' : 'Tbilisi';
  }

  budgetText(profile: HomeMatchProfile): string {
    const symbol = profile.currency === 'GEL' ? '₾' : profile.currency === 'EUR' ? '€' : '$';
    const min = Number(profile.budgetMin) || 0;
    const max = Number(profile.budgetMax) || 0;
    if (!max) return min ? `${symbol}${min.toLocaleString('en-US')}+` : 'Any';
    return `${symbol}${min.toLocaleString('en-US')} – ${symbol}${max.toLocaleString('en-US')}`;
  }

  bedroomsText(profile: HomeMatchProfile): string {
    return bedroomsLabel(profile);
  }

  /** Character for a search card: the household the client chose, else the default couple. */
  characterFor(profile: HomeMatchProfile): HomeMatchProfile {
    return profile?.gender ? profile : this.searchCardCharacter;
  }

  /**
   * Every extra answer the client gave in Velven Match, each as one chip with an icon:
   * household, pets, lifestyle, transport, priorities, lease, move-in, style.
   * (Location, budget and bedrooms already have their own rows above.)
   */
  preferenceChips(profile: HomeMatchProfile): Array<{ icon: string; label: string }> {
    const chips: Array<{ icon: string; label: string }> = [];
    const add = (icon: string, label: string | undefined | null) => {
      if (label && !chips.some((chip) => chip.label === label)) chips.push({ icon, label });
    };
    if (profile.householdType) add('fa-user-group', answerLabel(profile.householdType));
    for (const pet of selectedPets(profile)) add(pet === 'Cat' ? 'fa-cat' : pet === 'Dog' ? 'fa-dog' : 'fa-paw', answerLabel(pet));
    for (const lifestyle of profile.lifestyles || []) add('fa-heart', answerLabel(lifestyle));
    for (const way of profile.transportation || []) add(way === 'Car' ? 'fa-car' : way === 'Metro' ? 'fa-train-subway' : 'fa-person-walking', answerLabel(way));
    if (profile.carFuelType === 'Electric') add('fa-charging-station', answerLabel('Electric'));
    for (const priority of profile.topPriorities || []) add('fa-star', answerLabel(priority));
    if (profile.propertyGoal === 'Rent' && profile.rentalDuration) add('fa-file-signature', answerLabel(profile.rentalDuration));
    const timing = profile.propertyGoal === 'Buy' ? profile.purchaseTiming : profile.moveInTiming;
    if (timing) add('fa-calendar', timing === 'SpecificDate' && profile.moveInDate ? profile.moveInDate : answerLabel(timing));
    if (profile.apartmentStyle && profile.apartmentStyle !== 'Other') add('fa-couch', profile.apartmentStyle);
    return chips;
  }

  /** "5 minutes ago" / "2 days ago" in the page language. */
  relativeTime(value: string): string {
    return clientRelativeTime(value, this.translation.language$.value);
  }
}
