import { Apartment } from '../models/apartment';

/**
 * The only universities shown as "Nearest university". Google's `university` type also
 * covers training centres and colleges (e.g. Educational Center "Queen"), so a place
 * counts only when its name matches one of these. Names come back from Google in
 * Georgian or English, so both spellings are listed. `acronyms` match whole words only.
 */
const UNIVERSITIES: Array<{ names: string[]; acronyms?: string[] }> = [
  // State universities
  { names: ['ჯავახიშვილის', 'javakhishvili', 'tbilisi state university', 'თბილისის სახელმწიფო უნივერსიტეტი'], acronyms: ['tsu', 'თსუ'] },
  { names: ['ილიას სახელმწიფო', 'ilia state', 'ilia university', 'ილიაუნი'], acronyms: ['iliauni'] },
  { names: ['ტექნიკური უნივერსიტეტი', 'technical university'], acronyms: ['gtu', 'სტუ'] },
  { names: ['სახელმწიფო სამედიცინო უნივერსიტეტი', 'state medical university'], acronyms: ['tsmu', 'თსსუ'] },
  { names: ['სოხუმის სახელმწიფო', 'sokhumi state'] },
  { names: ['თეატრისა და კინოს', 'theatre and film', 'theater and film'] },
  // Private universities
  { names: ['თავისუფალი უნივერსიტეტი', 'free university'], acronyms: ['freeuni'] },
  { names: ['აგრარული უნივერსიტეტი', 'agricultural university'], acronyms: ['agruni'] },
  { names: ['კავკასიის უნივერსიტეტი', 'caucasus university'] },
  { names: ['საქართველოს უნივერსიტეტი', 'university of georgia'] },
  { names: ['ბიზნესისა და ტექნოლოგიების', 'business and technology university'], acronyms: ['btu'] },
  { names: ['საქართველოს ეროვნული უნივერსიტეტი', 'georgian national university'], acronyms: ['seu'] },
  { names: ['შავი ზღვის საერთაშორისო', 'black sea university'], acronyms: ['ibsu'] },
  { names: ['საზოგადოებრივ საქმეთა', 'institute of public affairs'], acronyms: ['gipa'] },
  { names: ['ქართულ ამერიკული', 'georgian american university'], acronyms: ['gau'] },
  { names: ['კავკასიის საერთაშორისო', 'caucasus international university'], acronyms: ['ciu'] },
  { names: ['ალტე', 'alte university'] },
  { names: ['ევროპის უნივერსიტეტი', 'european university'] },
  { names: ['რობაქიძის', 'robakidze'] },
  { names: ['ტვილდიანის', 'tvildiani'] },
  { names: ['ნიუ ვიჟენ', 'new vision university'], acronyms: ['nvu'] },
  { names: ['აღმოსავლეთ ევროპის', 'east european university'], acronyms: ['eeu'] },
  { names: ['ორბელიანის', 'orbeliani'], acronyms: ['sabauni', 'საბაუნი'] },
  { names: ['საავიაციო უნივერსიტეტი', 'aviation university'] },
  { names: ['ანდრია პირველწოდებულის', 'st andrew the first called', 'saint andrew the first called'], acronyms: ['sangu'] },
  { names: ['დავით აღმაშენებლის სახელობის უნივერსიტეტი', 'david aghmashenebeli university'], acronyms: ['სდასუ'] },
  { names: ['გეომედი', 'geomedi'] },
  { names: ['ბრიტანული უნივერსიტეტი', 'british university'] },
  { names: ['ალტერბრიჯი', 'alterbridge'] },
  { names: ['საქართველოს საერთაშორისო უნივერსიტეტი', 'international university of georgia', 'georgian international university'], acronyms: ['ჯიუ', 'giu'] },
];

function normalize(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[-–—_'"`’‘“”„«».,()]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

const ENTRIES = UNIVERSITIES.map((entry) => ({
  names: entry.names.map(normalize),
  acronyms: new Set((entry.acronyms || []).map(normalize)),
}));

/** True when a Google place name is one of the listed Tbilisi universities. */
export function isListedUniversity(name: string | null | undefined): boolean {
  if (!name) return false;
  const text = normalize(name);
  const words = new Set(text.split(' '));
  return ENTRIES.some(
    (entry) =>
      entry.names.some((needle) => text.includes(needle)) ||
      [...entry.acronyms].some((acronym) => words.has(acronym)),
  );
}

/**
 * Walking minutes to the nearest university, only when the saved place is a listed one.
 * Listings measured before the list existed may hold a training centre; those are ignored.
 */
export function listedUniversityMinutes(
  apartment: Pick<Apartment, 'universityDistanceMinutes' | 'nearbyPlaceNames'>,
): number | undefined {
  if (apartment.universityDistanceMinutes == null) return undefined;
  try {
    const names = JSON.parse(apartment.nearbyPlaceNames || 'null');
    return isListedUniversity(names?.universityDistanceMinutes) ? apartment.universityDistanceMinutes : undefined;
  } catch {
    return undefined;
  }
}

/** Universities a student can pick in Velven Match (Tbilisi), in English and Georgian. */
export interface UniversityChoice {
  id: string;
  en: string;
  ka: string;
  ru: string;
  /** Main campus, checked on the map (Google Places), not geocoded from the name. */
  lat: number;
  lng: number;
}

export const UNIVERSITY_CHOICES: UniversityChoice[] = [
  { id: 'tsu', en: 'Ivane Javakhishvili Tbilisi State University (TSU)', ka: 'ივანე ჯავახიშვილის სახელობის თბილისის სახელმწიფო უნივერსიტეტი (თსუ)', ru: 'Тбилисский государственный университет им. Ив. Джавахишвили (ТГУ)', lat: 41.70998, lng: 44.778 },
  { id: 'iliauni', en: 'Ilia State University', ka: 'ილიას სახელმწიფო უნივერსიტეტი', ru: 'Государственный университет Ильи', lat: 41.71185, lng: 44.74863 },
  { id: 'gtu', en: 'Georgian Technical University (GTU)', ka: 'საქართველოს ტექნიკური უნივერსიტეტი (სტუ)', ru: 'Грузинский технический университет (ГТУ)', lat: 41.72397, lng: 44.77765 },
  { id: 'tsmu', en: 'Tbilisi State Medical University', ka: 'თბილისის სახელმწიფო სამედიცინო უნივერსიტეტი', ru: 'Тбилисский государственный медицинский университет', lat: 41.72675, lng: 44.75478 },
  { id: 'freeuni', en: 'Free University of Tbilisi', ka: 'თბილისის თავისუფალი უნივერსიტეტი', ru: 'Свободный университет Тбилиси', lat: 41.80572, lng: 44.76791 },
  { id: 'agruni', en: 'Agricultural University of Georgia', ka: 'საქართველოს აგრარული უნივერსიტეტი', ru: 'Аграрный университет Грузии', lat: 41.80627, lng: 44.76851 },
  { id: 'cu', en: 'Caucasus University', ka: 'კავკასიის უნივერსიტეტი', ru: 'Кавказский университет', lat: 41.70694, lng: 44.81107 },
  { id: 'ug', en: 'University of Georgia', ka: 'საქართველოს უნივერსიტეტი', ru: 'Университет Грузии', lat: 41.72297, lng: 44.77974 },
  { id: 'btu', en: 'Business and Technology University (BTU)', ka: 'ბიზნესისა და ტექნოლოგიების უნივერსიტეტი (BTU)', ru: 'Университет бизнеса и технологий (BTU)', lat: 41.70657, lng: 44.73867 },
  { id: 'ibsu', en: 'International Black Sea University', ka: 'შავი ზღვის საერთაშორისო უნივერსიტეტი', ru: 'Международный Черноморский университет', lat: 41.79822, lng: 44.77281 },
  { id: 'gipa', en: 'Georgian Institute of Public Affairs (GIPA)', ka: 'საქართველოს საზოგადოებრივ საქმეთა ინსტიტუტი (GIPA)', ru: 'Грузинский институт общественных дел (GIPA)', lat: 41.65472, lng: 44.90189 },
  { id: 'gau', en: 'Georgian American University', ka: 'ქართულ-ამერიკული უნივერსიტეტი', ru: 'Грузино-Американский университет', lat: 41.71779, lng: 44.78491 },
  { id: 'ciu', en: 'Caucasus International University', ka: 'კავკასიის საერთაშორისო უნივერსიტეტი', ru: 'Кавказский международный университет', lat: 41.76998, lng: 44.80172 },
  { id: 'seu', en: 'Georgian National University SEU', ka: 'საქართველოს ეროვნული უნივერსიტეტი სეუ', ru: 'Грузинский национальный университет SEU', lat: 41.69, lng: 44.82792 },
  { id: 'alte', en: 'Alte University', ka: 'ალტე უნივერსიტეტი', ru: 'Университет Альте', lat: 41.71912, lng: 44.74152 },
  { id: 'eu', en: 'European University', ka: 'ევროპის უნივერსიტეტი', ru: 'Европейский университет', lat: 41.79567, lng: 44.80163 },
  { id: 'robakidze', en: 'Grigol Robakidze University', ka: 'გრიგოლ რობაქიძის სახელობის უნივერსიტეტი', ru: 'Университет Григола Робакидзе', lat: 41.79364, lng: 44.77253 },
  { id: 'tvildiani', en: 'Tvildiani Medical University', ka: 'ტვილდიანის სამედიცინო უნივერსიტეტი', ru: 'Медицинский университет Твилдиани', lat: 41.77314, lng: 44.77632 },
  { id: 'nvu', en: 'New Vision University', ka: 'ნიუ ვიჟენ უნივერსიტეტი', ru: 'Университет Нью Вижн', lat: 41.78041, lng: 44.77757 },
  { id: 'eeu', en: 'East European University', ka: 'აღმოსავლეთ ევროპის უნივერსიტეტი', ru: 'Восточно-Европейский университет', lat: 41.77958, lng: 44.79923 },
  { id: 'sabauni', en: 'Sulkhan-Saba Orbeliani University', ka: 'სულხან-საბა ორბელიანის უნივერსიტეტი', ru: 'Университет Сулхан-Саба Орбелиани', lat: 41.72277, lng: 44.74343 },
  { id: 'sangu', en: 'St. Andrew the First-Called Georgian University', ka: 'წმიდა ანდრია პირველწოდებულის სახელობის ქართული უნივერსიტეტი', ru: 'Грузинский университет св. Андрея Первозванного', lat: 41.71092, lng: 44.74143 },
  { id: 'sokhumi', en: 'Sokhumi State University', ka: 'სოხუმის სახელმწიფო უნივერსიტეტი', ru: 'Сухумский государственный университет', lat: 41.72057, lng: 44.70883 },
  { id: 'tafu', en: 'Shota Rustaveli Theatre and Film University', ka: 'შოთა რუსთაველის თეატრისა და კინოს სახელმწიფო უნივერსიტეტი', ru: 'Университет театра и кино им. Шота Руставели', lat: 41.69994, lng: 44.797 },
  { id: 'arts', en: 'Tbilisi State Academy of Arts', ka: 'თბილისის სახელმწიფო სამხატვრო აკადემია', ru: 'Тбилисская государственная академия художеств', lat: 41.70144, lng: 44.79291 },
  { id: 'conservatoire', en: 'Tbilisi State Conservatoire', ka: 'თბილისის სახელმწიფო კონსერვატორია', ru: 'Тбилисская государственная консерватория', lat: 41.69952, lng: 44.79528 },
  { id: 'aviation', en: 'Georgian Aviation University', ka: 'საქართველოს საავიაციო უნივერსიტეტი', ru: 'Грузинский авиационный университет', lat: 41.69062, lng: 44.81848 },
  { id: 'geomedi', en: 'Geomedi University', ka: 'გეომედი', ru: 'Университет Геомеди', lat: 41.67667, lng: 44.82272 },
  { id: 'giu', en: 'International University of Georgia', ka: 'საქართველოს საერთაშორისო უნივერსიტეტი', ru: 'Международный университет Грузии', lat: 41.7326, lng: 44.82168 },
  { id: 'aghmashenebeli', en: 'David Aghmashenebeli University', ka: 'დავით აღმაშენებლის სახელობის უნივერსიტეტი', ru: 'Университет Давида Агмашенебели', lat: 41.71037, lng: 44.7671 },
];

/** The university's name in the page language. */
export function universityName(choice: UniversityChoice | undefined, language: string): string {
  if (!choice) return '';
  return language === 'ka' ? choice.ka : language === 'ru' ? choice.ru : choice.en;
}

/** Search in any of the three names (and short names such as "TSU", "GTU", "თსუ"). */
export function searchUniversities(query: string): UniversityChoice[] {
  const q = normalize(query);
  if (!q) return UNIVERSITY_CHOICES;
  return UNIVERSITY_CHOICES.filter((choice) =>
    [choice.en, choice.ka, choice.ru, choice.id].some((name) => normalize(name).includes(q)),
  );
}
