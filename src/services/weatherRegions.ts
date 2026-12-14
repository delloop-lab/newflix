import { getSetting, setSetting } from '../db/database.js';

export type WeatherCityAnchor = 'left' | 'right' | 'top' | 'bottom' | 'center';

export type WeatherCity = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Optional badge placement relative to the lat/lon pin. */
  anchor?: WeatherCityAnchor;
};

export type WeatherRegion = {
  id: string;
  label: string;
  center: [number, number];
  zoom: number;
  cities: WeatherCity[];
  /** Client builds cities/center at runtime (geolocation / home city). */
  dynamic?: boolean;
};

const SETTING_KEY = 'weather_enabled_regions';
const HOME_CITY_KEY = 'weather_home_city';

/** Old Admin/TV IDs → current catalog IDs (one-time remap on read). */
const LEGACY_REGION_IDS: Record<string, string> = {
  usa: 'north-america',
  oceania: 'australia-nz',
};

export type WeatherHomeCity = {
  name: string;
  lat: number;
  lon: number;
  country?: string;
  admin1?: string;
};

/** Full catalog — Admin chooses which appear on the TV Live Weather screen. */
export const WEATHER_REGION_CATALOG: WeatherRegion[] = [
  {
    id: 'local-area',
    label: 'Local Area',
    center: [51.5, -0.12],
    zoom: 7.5,
    cities: [],
    dynamic: true,
  },
  {
    id: 'uk-ireland',
    label: 'UK & Ireland',
    center: [54.5, -4.0],
    zoom: 5.5,
    cities: [
      { id: 'london', name: 'London', lat: 51.51, lon: -0.13, anchor: 'right' },
      { id: 'dublin', name: 'Dublin', lat: 53.35, lon: -6.26, anchor: 'left' },
      { id: 'edinburgh', name: 'Edinburgh', lat: 55.95, lon: -3.19, anchor: 'right' },
      { id: 'manchester', name: 'Manchester', lat: 53.48, lon: -2.24, anchor: 'right' },
      { id: 'belfast', name: 'Belfast', lat: 54.6, lon: -5.93, anchor: 'left' },
      { id: 'cardiff', name: 'Cardiff', lat: 51.48, lon: -3.18, anchor: 'left' },
      { id: 'glasgow', name: 'Glasgow', lat: 55.86, lon: -4.25, anchor: 'left' },
      { id: 'cork', name: 'Cork', lat: 51.9, lon: -8.47, anchor: 'left' },
    ],
  },
  {
    id: 'europe',
    label: 'Europe',
    center: [50.0, 9.0],
    zoom: 4.0,
    cities: [
      { id: 'lisbon', name: 'Lisbon', lat: 38.7223, lon: -9.1393, anchor: 'left' },
      { id: 'madrid', name: 'Madrid', lat: 40.4168, lon: -3.7038, anchor: 'right' },
      { id: 'paris', name: 'Paris', lat: 48.8566, lon: 2.3522 },
      { id: 'london', name: 'London', lat: 51.5074, lon: -0.1278, anchor: 'left' },
      { id: 'amsterdam', name: 'Amsterdam', lat: 52.3676, lon: 4.9041, anchor: 'top' },
      { id: 'berlin', name: 'Berlin', lat: 52.52, lon: 13.405, anchor: 'right' },
      { id: 'vienna', name: 'Vienna', lat: 48.2082, lon: 16.3738 },
      { id: 'rome', name: 'Rome', lat: 41.9028, lon: 12.4964 },
      { id: 'stockholm', name: 'Stockholm', lat: 59.3293, lon: 18.0686 },
      { id: 'athens', name: 'Athens', lat: 37.9838, lon: 23.7275 },
    ],
  },
  {
    id: 'mediterranean',
    label: 'Mediterranean',
    center: [39.5, 13.0],
    zoom: 4.75,
    cities: [
      { id: 'faro', name: 'Faro', lat: 37.02, lon: -7.93, anchor: 'left' },
      { id: 'malaga', name: 'Malaga', lat: 36.72, lon: -4.42, anchor: 'bottom' },
      { id: 'barcelona', name: 'Barcelona', lat: 41.39, lon: 2.17, anchor: 'top' },
      { id: 'nice', name: 'Nice', lat: 43.71, lon: 7.26, anchor: 'right' },
      { id: 'rome', name: 'Rome', lat: 41.9, lon: 12.5 },
      { id: 'palermo', name: 'Palermo', lat: 38.12, lon: 13.36, anchor: 'bottom' },
      { id: 'dubrovnik', name: 'Dubrovnik', lat: 42.65, lon: 18.09, anchor: 'right' },
      { id: 'athens', name: 'Athens', lat: 37.98, lon: 23.73, anchor: 'right' },
      { id: 'antalya', name: 'Antalya', lat: 36.9, lon: 30.71, anchor: 'right' },
      { id: 'tunis', name: 'Tunis', lat: 36.81, lon: 10.18, anchor: 'left' },
    ],
  },
  {
    id: 'north-america',
    label: 'North America',
    center: [39.0, -97.0],
    zoom: 3.75,
    cities: [
      { id: 'vancouver', name: 'Vancouver', lat: 49.28, lon: -123.12, anchor: 'left' },
      { id: 'seattle', name: 'Seattle', lat: 47.61, lon: -122.33, anchor: 'right' },
      { id: 'los-angeles', name: 'Los Angeles', lat: 34.05, lon: -118.24, anchor: 'left' },
      { id: 'phoenix', name: 'Phoenix', lat: 33.45, lon: -112.07, anchor: 'right' },
      { id: 'denver', name: 'Denver', lat: 39.74, lon: -104.99 },
      { id: 'dallas', name: 'Dallas', lat: 32.78, lon: -96.8, anchor: 'bottom' },
      { id: 'chicago', name: 'Chicago', lat: 41.88, lon: -87.63, anchor: 'top' },
      { id: 'toronto', name: 'Toronto', lat: 43.65, lon: -79.38, anchor: 'right' },
      { id: 'new-york', name: 'New York', lat: 40.71, lon: -74.01, anchor: 'right' },
      { id: 'miami', name: 'Miami', lat: 25.76, lon: -80.19, anchor: 'right' },
      { id: 'mexico-city', name: 'Mexico City', lat: 19.43, lon: -99.13, anchor: 'bottom' },
    ],
  },
  {
    id: 'south-america',
    label: 'South America',
    center: [-18.0, -60.0],
    zoom: 3.5,
    cities: [
      { id: 'bogota', name: 'Bogota', lat: 4.71, lon: -74.07, anchor: 'left' },
      { id: 'lima', name: 'Lima', lat: -12.05, lon: -77.04, anchor: 'left' },
      { id: 'la-paz', name: 'La Paz', lat: -16.5, lon: -68.15, anchor: 'right' },
      { id: 'santiago', name: 'Santiago', lat: -33.45, lon: -70.67, anchor: 'left' },
      { id: 'buenos-aires', name: 'Buenos Aires', lat: -34.6, lon: -58.38, anchor: 'right' },
      { id: 'sao-paulo', name: 'Sao Paulo', lat: -23.55, lon: -46.63, anchor: 'left' },
      { id: 'rio', name: 'Rio de Janeiro', lat: -22.91, lon: -43.17, anchor: 'right' },
      { id: 'brasilia', name: 'Brasilia', lat: -15.79, lon: -47.88, anchor: 'top' },
    ],
  },
  {
    id: 'middle-east',
    label: 'Middle East',
    center: [28.5, 44.0],
    zoom: 4.5,
    cities: [
      { id: 'cairo', name: 'Cairo', lat: 30.04, lon: 31.24, anchor: 'left' },
      { id: 'tel-aviv', name: 'Tel Aviv', lat: 32.09, lon: 34.78, anchor: 'left' },
      { id: 'amman', name: 'Amman', lat: 31.95, lon: 35.93, anchor: 'right' },
      { id: 'beirut', name: 'Beirut', lat: 33.89, lon: 35.5, anchor: 'top' },
      { id: 'baghdad', name: 'Baghdad', lat: 33.31, lon: 44.37 },
      { id: 'tehran', name: 'Tehran', lat: 35.69, lon: 51.39, anchor: 'right' },
      { id: 'riyadh', name: 'Riyadh', lat: 24.71, lon: 46.68, anchor: 'bottom' },
      { id: 'dubai', name: 'Dubai', lat: 25.2, lon: 55.27, anchor: 'right' },
      { id: 'muscat', name: 'Muscat', lat: 23.59, lon: 58.41, anchor: 'right' },
    ],
  },
  {
    id: 'africa',
    label: 'Africa',
    center: [2.0, 20.0],
    zoom: 3.5,
    cities: [
      { id: 'casablanca', name: 'Casablanca', lat: 33.57, lon: -7.59, anchor: 'left' },
      { id: 'cairo', name: 'Cairo', lat: 30.04, lon: 31.24, anchor: 'right' },
      { id: 'dakar', name: 'Dakar', lat: 14.72, lon: -17.47, anchor: 'left' },
      { id: 'lagos', name: 'Lagos', lat: 6.52, lon: 3.38 },
      { id: 'nairobi', name: 'Nairobi', lat: -1.29, lon: 36.82, anchor: 'right' },
      { id: 'kinshasa', name: 'Kinshasa', lat: -4.44, lon: 15.27, anchor: 'left' },
      { id: 'johannesburg', name: 'Johannesburg', lat: -26.2, lon: 28.05, anchor: 'right' },
      { id: 'cape-town', name: 'Cape Town', lat: -33.92, lon: 18.42, anchor: 'left' },
    ],
  },
  {
    id: 'asia',
    label: 'Asia',
    center: [26.0, 105.0],
    zoom: 3.5,
    cities: [
      { id: 'mumbai', name: 'Mumbai', lat: 19.08, lon: 72.88, anchor: 'left' },
      { id: 'new-delhi', name: 'New Delhi', lat: 28.61, lon: 77.21, anchor: 'top' },
      { id: 'bangkok', name: 'Bangkok', lat: 13.76, lon: 100.5 },
      { id: 'singapore', name: 'Singapore', lat: 1.35, lon: 103.82, anchor: 'bottom' },
      { id: 'hong-kong', name: 'Hong Kong', lat: 22.32, lon: 114.17, anchor: 'left' },
      { id: 'taipei', name: 'Taipei', lat: 25.03, lon: 121.57, anchor: 'right' },
      { id: 'shanghai', name: 'Shanghai', lat: 31.23, lon: 121.47, anchor: 'top' },
      { id: 'beijing', name: 'Beijing', lat: 39.9, lon: 116.41, anchor: 'left' },
      { id: 'seoul', name: 'Seoul', lat: 37.57, lon: 126.98, anchor: 'left' },
      { id: 'tokyo', name: 'Tokyo', lat: 35.68, lon: 139.65, anchor: 'right' },
    ],
  },
  {
    id: 'australia-nz',
    label: 'Australia & NZ',
    center: [-28.0, 145.0],
    zoom: 3.75,
    cities: [
      { id: 'perth', name: 'Perth', lat: -31.95, lon: 115.86, anchor: 'left' },
      { id: 'adelaide', name: 'Adelaide', lat: -34.93, lon: 138.6, anchor: 'left' },
      { id: 'melbourne', name: 'Melbourne', lat: -37.81, lon: 144.96, anchor: 'bottom' },
      { id: 'sydney', name: 'Sydney', lat: -33.87, lon: 151.21, anchor: 'right' },
      { id: 'brisbane', name: 'Brisbane', lat: -27.47, lon: 153.03, anchor: 'top' },
      { id: 'auckland', name: 'Auckland', lat: -36.85, lon: 174.76, anchor: 'left' },
      { id: 'wellington', name: 'Wellington', lat: -41.29, lon: 174.78, anchor: 'right' },
      { id: 'christchurch', name: 'Christchurch', lat: -43.53, lon: 172.64, anchor: 'bottom' },
    ],
  },
];

const DEFAULT_ENABLED = ['local-area', 'europe', 'north-america'];

function knownIds(): Set<string> {
  return new Set(WEATHER_REGION_CATALOG.map((r) => r.id));
}

function migrateRegionId(id: string): string {
  const key = String(id || '').trim();
  return LEGACY_REGION_IDS[key] || key;
}

export function listWeatherRegionOptions(): Array<{ id: string; label: string; dynamic?: boolean }> {
  return WEATHER_REGION_CATALOG.map((r) => ({
    id: r.id,
    label: r.label,
    dynamic: Boolean(r.dynamic),
  }));
}

export function getEnabledWeatherRegionIds(): string[] {
  const known = knownIds();
  const raw = getSetting(SETTING_KEY);
  if (!raw) return DEFAULT_ENABLED.filter((id) => known.has(id));
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_ENABLED.filter((id) => known.has(id));
    const cleaned = [
      ...new Set(
        parsed
          .map((id) => migrateRegionId(String(id || '')))
          .filter((id) => known.has(id)),
      ),
    ];
    return cleaned.length ? cleaned : DEFAULT_ENABLED.filter((id) => known.has(id));
  } catch {
    return DEFAULT_ENABLED.filter((id) => known.has(id));
  }
}

export function setEnabledWeatherRegionIds(ids: string[]): string[] {
  const known = knownIds();
  const cleaned = [
    ...new Set(
      ids
        .map((id) => migrateRegionId(String(id || '').trim()))
        .filter((id) => known.has(id)),
    ),
  ];
  if (!cleaned.length) {
    throw new Error('Select at least one weather map.');
  }
  setSetting(SETTING_KEY, JSON.stringify(cleaned));
  return cleaned;
}

export function getEnabledWeatherRegions(): WeatherRegion[] {
  const enabled = new Set(getEnabledWeatherRegionIds());
  return WEATHER_REGION_CATALOG.filter((r) => enabled.has(r.id));
}

export function getWeatherHomeCity(): WeatherHomeCity | null {
  const raw = getSetting(HOME_CITY_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WeatherHomeCity>;
    const name = String(parsed?.name || '').trim();
    const lat = Number(parsed?.lat);
    const lon = Number(parsed?.lon);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return {
      name,
      lat,
      lon,
      country: parsed.country ? String(parsed.country) : undefined,
      admin1: parsed.admin1 ? String(parsed.admin1) : undefined,
    };
  } catch {
    return null;
  }
}

export function setWeatherHomeCity(city: WeatherHomeCity | null): WeatherHomeCity | null {
  if (!city) {
    setSetting(HOME_CITY_KEY, '');
    return null;
  }
  const name = String(city.name || '').trim();
  const lat = Number(city.lat);
  const lon = Number(city.lon);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    setSetting(HOME_CITY_KEY, '');
    return null;
  }
  const next: WeatherHomeCity = {
    name,
    lat,
    lon,
    country: city.country ? String(city.country) : undefined,
    admin1: city.admin1 ? String(city.admin1) : undefined,
  };
  setSetting(HOME_CITY_KEY, JSON.stringify(next));
  return next;
}
