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
};

const SETTING_KEY = 'weather_enabled_regions';

/** Full catalog — Admin chooses which appear on the TV Live Weather screen. */
export const WEATHER_REGION_CATALOG: WeatherRegion[] = [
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
      { id: 'berlin', name: 'Berlin', lat: 52.52, lon: 13.405, anchor: 'right' },
      { id: 'rome', name: 'Rome', lat: 41.9028, lon: 12.4964 },
      { id: 'amsterdam', name: 'Amsterdam', lat: 52.3676, lon: 4.9041, anchor: 'top' },
      { id: 'vienna', name: 'Vienna', lat: 48.2082, lon: 16.3738 },
      { id: 'stockholm', name: 'Stockholm', lat: 59.3293, lon: 18.0686 },
      { id: 'athens', name: 'Athens', lat: 37.9838, lon: 23.7275 },
    ],
  },
  {
    id: 'usa',
    label: 'USA',
    center: [39.5, -98.35],
    zoom: 4,
    cities: [
      { id: 'new-york', name: 'New York', lat: 40.7128, lon: -74.006 },
      { id: 'miami', name: 'Miami', lat: 25.7617, lon: -80.1918 },
      { id: 'chicago', name: 'Chicago', lat: 41.8781, lon: -87.6298 },
      { id: 'dallas', name: 'Dallas', lat: 32.7767, lon: -96.797 },
      { id: 'denver', name: 'Denver', lat: 39.7392, lon: -104.9903 },
      { id: 'phoenix', name: 'Phoenix', lat: 33.4484, lon: -112.074 },
      { id: 'seattle', name: 'Seattle', lat: 47.6062, lon: -122.3321 },
      { id: 'los-angeles', name: 'Los Angeles', lat: 34.0522, lon: -118.2437 },
    ],
  },
  {
    id: 'asia',
    label: 'Asia',
    center: [26.0, 106.0],
    zoom: 3,
    cities: [
      { id: 'tokyo', name: 'Tokyo', lat: 35.6762, lon: 139.6503 },
      { id: 'seoul', name: 'Seoul', lat: 37.5665, lon: 126.978 },
      { id: 'beijing', name: 'Beijing', lat: 39.9042, lon: 116.4074 },
      { id: 'shanghai', name: 'Shanghai', lat: 31.2304, lon: 121.4737 },
      { id: 'taipei', name: 'Taipei', lat: 25.033, lon: 121.5654 },
      { id: 'bangkok', name: 'Bangkok', lat: 13.7563, lon: 100.5018 },
      { id: 'singapore', name: 'Singapore', lat: 1.3521, lon: 103.8198 },
      { id: 'mumbai', name: 'Mumbai', lat: 19.076, lon: 72.8777 },
    ],
  },
  {
    id: 'africa',
    label: 'Africa',
    center: [2.0, 20.0],
    zoom: 3,
    cities: [
      { id: 'cairo', name: 'Cairo', lat: 30.0444, lon: 31.2357 },
      { id: 'lagos', name: 'Lagos', lat: 6.5244, lon: 3.3792 },
      { id: 'nairobi', name: 'Nairobi', lat: -1.2921, lon: 36.8219 },
      { id: 'johannesburg', name: 'Johannesburg', lat: -26.2041, lon: 28.0473 },
      { id: 'casablanca', name: 'Casablanca', lat: 33.5731, lon: -7.5898 },
      { id: 'addis-ababa', name: 'Addis Ababa', lat: 9.032, lon: 38.7469 },
    ],
  },
  {
    id: 'oceania',
    label: 'Oceania',
    center: [-25.0, 135.0],
    zoom: 3,
    cities: [
      { id: 'sydney', name: 'Sydney', lat: -33.8688, lon: 151.2093 },
      { id: 'melbourne', name: 'Melbourne', lat: -37.8136, lon: 144.9631 },
      { id: 'auckland', name: 'Auckland', lat: -36.8509, lon: 174.7645 },
      { id: 'perth', name: 'Perth', lat: -31.9505, lon: 115.8605 },
      { id: 'brisbane', name: 'Brisbane', lat: -27.4698, lon: 153.0251 },
    ],
  },
  {
    id: 'south-america',
    label: 'South America',
    center: [-15.0, -60.0],
    zoom: 3,
    cities: [
      { id: 'sao-paulo', name: 'São Paulo', lat: -23.5505, lon: -46.6333 },
      { id: 'rio', name: 'Rio de Janeiro', lat: -22.9068, lon: -43.1729 },
      { id: 'buenos-aires', name: 'Buenos Aires', lat: -34.6037, lon: -58.3816 },
      { id: 'santiago', name: 'Santiago', lat: -33.4489, lon: -70.6693 },
      { id: 'lima', name: 'Lima', lat: -12.0464, lon: -77.0428 },
      { id: 'bogota', name: 'Bogotá', lat: 4.711, lon: -74.0721 },
    ],
  },
  {
    id: 'middle-east',
    label: 'Middle East',
    center: [26.0, 45.0],
    zoom: 4,
    cities: [
      { id: 'dubai', name: 'Dubai', lat: 25.2048, lon: 55.2708 },
      { id: 'riyadh', name: 'Riyadh', lat: 24.7136, lon: 46.6753 },
      { id: 'tel-aviv', name: 'Tel Aviv', lat: 32.0853, lon: 34.7818 },
      { id: 'istanbul', name: 'Istanbul', lat: 41.0082, lon: 28.9784 },
      { id: 'doha', name: 'Doha', lat: 25.2854, lon: 51.531 },
    ],
  },
];

const DEFAULT_ENABLED = ['europe', 'usa', 'asia'];

function knownIds(): Set<string> {
  return new Set(WEATHER_REGION_CATALOG.map((r) => r.id));
}

export function listWeatherRegionOptions(): Array<{ id: string; label: string }> {
  return WEATHER_REGION_CATALOG.map((r) => ({ id: r.id, label: r.label }));
}

export function getEnabledWeatherRegionIds(): string[] {
  const known = knownIds();
  const raw = getSetting(SETTING_KEY);
  if (!raw) return DEFAULT_ENABLED.filter((id) => known.has(id));
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_ENABLED.filter((id) => known.has(id));
    const cleaned = parsed
      .map((id) => String(id || '').trim())
      .filter((id) => known.has(id));
    return cleaned.length ? cleaned : DEFAULT_ENABLED.filter((id) => known.has(id));
  } catch {
    return DEFAULT_ENABLED.filter((id) => known.has(id));
  }
}

export function setEnabledWeatherRegionIds(ids: string[]): string[] {
  const known = knownIds();
  const cleaned = [
    ...new Set(ids.map((id) => String(id || '').trim()).filter((id) => known.has(id))),
  ];
  const next = cleaned.length ? cleaned : DEFAULT_ENABLED.filter((id) => known.has(id));
  setSetting(SETTING_KEY, JSON.stringify(next));
  return next;
}

export function getEnabledWeatherRegions(): WeatherRegion[] {
  const enabled = new Set(getEnabledWeatherRegionIds());
  return WEATHER_REGION_CATALOG.filter((r) => enabled.has(r.id));
}
