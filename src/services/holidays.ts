import { getWeatherHomeCity } from './weatherRegions.js';

export type HolidayScope = 'National' | 'Local' | 'Regional' | 'Observance';

export type UpcomingHoliday = {
  date: string;
  name: string;
  localName: string;
  daysAway: number;
  scope: HolidayScope;
  /** Municipality label for Local scope (e.g. Lagos). */
  municipality?: string | null;
  /** Short region label for Regional scope (e.g. WA, Scotland). */
  regionLabel?: string | null;
};

export type HolidaysResponse = {
  countryCode: string;
  countryName: string | null;
  regionCode: string | null;
  holidays: UpcomingHoliday[];
};

type NagerHoliday = {
  date?: string;
  localName?: string;
  name?: string;
  global?: boolean;
  counties?: string[] | null;
};

type CacheEntry = {
  at: number;
  countryName: string | null;
  regionCode: string | null;
  holidays: UpcomingHoliday[];
};

type PtDateRule =
  | { kind: 'fixed'; month: number; day: number }
  | { kind: 'ascension' }
  | { kind: 'carnival' };

type PtHolidayDef = {
  cities: string[];
  localName: string;
  name: string;
  scope: Exclude<HolidayScope, 'National' | 'Regional'>;
  rule: PtDateRule;
  municipality?: string;
};

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_VERSION = 'holidays_v3';
const HOLIDAY_LIMIT = 12;
const NAGER_BASE = 'https://date.nager.at/api/v3';

const holidayCache = new Map<string, CacheEntry>();

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  portugal: 'PT',
  spain: 'ES',
  france: 'FR',
  germany: 'DE',
  italy: 'IT',
  'united kingdom': 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  ireland: 'IE',
  netherlands: 'NL',
  belgium: 'BE',
  austria: 'AT',
  switzerland: 'CH',
  poland: 'PL',
  sweden: 'SE',
  norway: 'NO',
  denmark: 'DK',
  finland: 'FI',
  greece: 'GR',
  'united states': 'US',
  'united states of america': 'US',
  usa: 'US',
  canada: 'CA',
  mexico: 'MX',
  brazil: 'BR',
  australia: 'AU',
  'new zealand': 'NZ',
  japan: 'JP',
  'south korea': 'KR',
  china: 'CN',
  india: 'IN',
  'south africa': 'ZA',
  turkey: 'TR',
  türkiye: 'TR',
  czechia: 'CZ',
  'czech republic': 'CZ',
};

const TZ_TO_COUNTRY: Record<string, string> = {
  'europe/lisbon': 'PT',
  'atlantic/azores': 'PT',
  'atlantic/madeira': 'PT',
  'europe/london': 'GB',
  'europe/dublin': 'IE',
  'america/new_york': 'US',
  'america/chicago': 'US',
  'america/denver': 'US',
  'america/los_angeles': 'US',
  'america/phoenix': 'US',
  'australia/sydney': 'AU',
  'australia/melbourne': 'AU',
  'australia/perth': 'AU',
  'australia/brisbane': 'AU',
  'australia/adelaide': 'AU',
  'australia/hobart': 'AU',
  'australia/darwin': 'AU',
  'pacific/auckland': 'NZ',
};

/** Timezone → ISO 3166-2 subdivision used by Nager.Date counties. */
const TZ_TO_SUBDIVISION: Record<string, string> = {
  'australia/perth': 'AU-WA',
  'australia/melbourne': 'AU-VIC',
  'australia/sydney': 'AU-NSW',
  'australia/brisbane': 'AU-QLD',
  'australia/adelaide': 'AU-SA',
  'australia/hobart': 'AU-TAS',
  'australia/darwin': 'AU-NT',
  'australia/lord_howe': 'AU-NSW',
  'australia/broken_hill': 'AU-NSW',
  'atlantic/madeira': 'PT-30',
  'atlantic/azores': 'PT-20',
  'europe/lisbon': 'PT', // mainland sentinel (not a Nager county)
  'europe/london': 'GB-ENG',
  'europe/belfast': 'GB-NIR',
  'europe/guernsey': 'GB-ENG',
  'europe/jersey': 'GB-ENG',
  'europe/isle_of_man': 'GB-ENG',
  'america/new_york': 'US-NY',
  'america/chicago': 'US-IL',
  'america/denver': 'US-CO',
  'america/los_angeles': 'US-CA',
  'america/phoenix': 'US-AZ',
  'america/anchorage': 'US-AK',
  'pacific/honolulu': 'US-HI',
};

/**
 * City / admin1 / region tokens → ISO subdivision.
 * Keys are accent-normalized lowercase.
 */
const PLACE_TO_SUBDIVISION: Array<{ match: RegExp; code: string }> = [
  // Australia
  { match: /\b(perth|western australia)\b/, code: 'AU-WA' },
  { match: /\b(melbourne|victoria)\b/, code: 'AU-VIC' },
  { match: /\b(sydney|new south wales)\b/, code: 'AU-NSW' },
  { match: /\b(brisbane|queensland)\b/, code: 'AU-QLD' },
  { match: /\b(adelaide|south australia)\b/, code: 'AU-SA' },
  { match: /\b(hobart|tasmania)\b/, code: 'AU-TAS' },
  { match: /\b(darwin|northern territory)\b/, code: 'AU-NT' },
  { match: /\b(canberra|australian capital)\b/, code: 'AU-ACT' },
  // UK nations
  { match: /\b(scotland|edinburgh|glasgow|aberdeen|dundee)\b/, code: 'GB-SCT' },
  { match: /\b(wales|cardiff|swansea|newport)\b/, code: 'GB-WLS' },
  { match: /\b(northern ireland|belfast|derry)\b/, code: 'GB-NIR' },
  { match: /\b(england|london|manchester|birmingham|liverpool|leeds)\b/, code: 'GB-ENG' },
  // Portugal islands vs mainland
  { match: /\b(madeira|funchal|porto santo)\b/, code: 'PT-30' },
  { match: /\b(azores|acores|ponta delgada|angra|horta)\b/, code: 'PT-20' },
  {
    match:
      /\b(lagos|faro|portimao|loule|silves|albufeira|tavira|olhao|lagoa|lisbon|lisboa|porto|algarve|coimbra|braga|aveiro|setubal|santarem)\b/,
    code: 'PT',
  },
  // US (common)
  { match: /\b(california|los angeles|san francisco|san diego)\b/, code: 'US-CA' },
  { match: /\b(new york|nyc|brooklyn)\b/, code: 'US-NY' },
  { match: /\b(texas|houston|dallas|austin)\b/, code: 'US-TX' },
  { match: /\b(florida|miami|orlando)\b/, code: 'US-FL' },
  { match: /\b(illinois|chicago)\b/, code: 'US-IL' },
  { match: /\b(seattle|washington state)\b/, code: 'US-WA' },
  { match: /\b(colorado|denver)\b/, code: 'US-CO' },
  { match: /\b(arizona|phoenix)\b/, code: 'US-AZ' },
  { match: /\b(massachusetts|boston)\b/, code: 'US-MA' },
  { match: /\b(georgia|atlanta)\b/, code: 'US-GA' },
  { match: /\b(pennsylvania|philadelphia|pittsburgh)\b/, code: 'US-PA' },
  { match: /\b(ohio|columbus|cleveland)\b/, code: 'US-OH' },
  { match: /\b(nevada|las vegas)\b/, code: 'US-NV' },
  { match: /\b(oregon|portland)\b/, code: 'US-OR' },
  { match: /\b(hawaii|honolulu)\b/, code: 'US-HI' },
  { match: /\b(alaska|anchorage)\b/, code: 'US-AK' },
];

/** Friendly short labels for subdivision codes. */
const SUBDIVISION_LABELS: Record<string, string> = {
  'AU-WA': 'WA',
  'AU-VIC': 'VIC',
  'AU-NSW': 'NSW',
  'AU-QLD': 'QLD',
  'AU-SA': 'SA',
  'AU-TAS': 'TAS',
  'AU-NT': 'NT',
  'AU-ACT': 'ACT',
  'GB-ENG': 'England',
  'GB-SCT': 'Scotland',
  'GB-WLS': 'Wales',
  'GB-NIR': 'N. Ireland',
  'PT-20': 'Azores',
  'PT-30': 'Madeira',
  'US-CA': 'CA',
  'US-NY': 'NY',
  'US-TX': 'TX',
  'US-FL': 'FL',
  'US-IL': 'IL',
  'US-WA': 'WA',
  'US-CO': 'CO',
  'US-AZ': 'AZ',
  'US-MA': 'MA',
  'US-GA': 'GA',
  'US-PA': 'PA',
  'US-OH': 'OH',
  'US-NV': 'NV',
  'US-OR': 'OR',
  'US-HI': 'HI',
  'US-AK': 'AK',
};

const PT_MUNICIPAL_HOLIDAYS: PtHolidayDef[] = [
  {
    cities: ['lagos'],
    municipality: 'Lagos',
    localName: 'Dia de São Gonçalo de Lagos',
    name: "St. Gonçalo of Lagos' Day",
    scope: 'Local',
    rule: { kind: 'fixed', month: 10, day: 27 },
  },
  {
    cities: ['portimao', 'portimão'],
    municipality: 'Portimão',
    localName: 'Dia de Portimão',
    name: 'Portimão Municipal Holiday',
    scope: 'Local',
    rule: { kind: 'fixed', month: 12, day: 11 },
  },
  {
    cities: ['faro'],
    municipality: 'Faro',
    localName: 'Dia do Município',
    name: 'Faro Municipal Holiday',
    scope: 'Local',
    rule: { kind: 'fixed', month: 9, day: 7 },
  },
  {
    cities: ['loule', 'loulé'],
    municipality: 'Loulé',
    localName: 'Quinta-feira da Espiga',
    name: 'Ascension Thursday',
    scope: 'Local',
    rule: { kind: 'ascension' },
  },
  {
    cities: ['silves'],
    municipality: 'Silves',
    localName: 'Dia do Município',
    name: 'Silves Municipal Holiday',
    scope: 'Local',
    rule: { kind: 'fixed', month: 9, day: 3 },
  },
  {
    cities: ['albufeira'],
    municipality: 'Albufeira',
    localName: 'Dia do Município',
    name: 'Albufeira Municipal Holiday',
    scope: 'Local',
    rule: { kind: 'fixed', month: 8, day: 20 },
  },
  {
    cities: ['tavira'],
    municipality: 'Tavira',
    localName: 'Dia de São João',
    name: "St. John's Day",
    scope: 'Local',
    rule: { kind: 'fixed', month: 6, day: 24 },
  },
  {
    cities: ['olhao', 'olhão'],
    municipality: 'Olhão',
    localName: 'Dia do Município',
    name: 'Olhão Municipal Holiday',
    scope: 'Local',
    rule: { kind: 'fixed', month: 6, day: 16 },
  },
  {
    cities: ['vila real de santo antonio', 'vila real de santo antónio', 'vrsa'],
    municipality: 'Vila Real de Santo António',
    localName: 'Dia do Município',
    name: 'VRSA Municipal Holiday',
    scope: 'Local',
    rule: { kind: 'fixed', month: 5, day: 13 },
  },
  {
    cities: ['lagoa'],
    municipality: 'Lagoa',
    localName: 'Nossa Senhora da Luz',
    name: 'Our Lady of Light',
    scope: 'Local',
    rule: { kind: 'fixed', month: 9, day: 8 },
  },
  {
    cities: ['lisbon', 'lisboa'],
    municipality: 'Lisbon',
    localName: 'Santo António',
    name: "St. Anthony's Day",
    scope: 'Local',
    rule: { kind: 'fixed', month: 6, day: 13 },
  },
  {
    cities: ['porto', 'oporto'],
    municipality: 'Porto',
    localName: 'São João',
    name: "St. John's Day",
    scope: 'Local',
    rule: { kind: 'fixed', month: 6, day: 24 },
  },
  {
    cities: ['*'],
    localName: 'Terça-feira de Carnaval',
    name: 'Carnival',
    scope: 'Observance',
    rule: { kind: 'carnival' },
  },
];

function normalizeCountryCode(raw: string | null | undefined): string | null {
  const value = String(raw || '')
    .trim()
    .toUpperCase();
  if (/^[A-Z]{2}$/.test(value)) return value;
  return null;
}

function countryCodeFromName(name: string | null | undefined): string | null {
  const key = String(name || '')
    .trim()
    .toLowerCase();
  if (!key) return null;
  return COUNTRY_NAME_TO_CODE[key] || normalizeCountryCode(key);
}

function countryCodeFromTimezone(tz: string | null | undefined): string | null {
  const key = String(tz || '')
    .trim()
    .toLowerCase();
  if (!key) return null;
  if (TZ_TO_COUNTRY[key]) return TZ_TO_COUNTRY[key];
  if (key.startsWith('europe/')) return 'GB';
  if (key.startsWith('america/')) return 'US';
  if (key.startsWith('australia/')) return 'AU';
  return null;
}

function countryCodeFromLocale(locale: string | null | undefined): string | null {
  const raw = String(locale || '').trim();
  if (!raw) return null;
  const match = raw.match(/[-_]([A-Za-z]{2})$/);
  return match ? normalizeCountryCode(match[1]) : null;
}

export function normalizeCityKey(value: string | null | undefined): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function serverTimezone(): string {
  return (
    process.env.TZ ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    ''
  );
}

function subdivisionFromPlaceText(...parts: Array<string | null | undefined>): string | null {
  const hay = normalizeCityKey(parts.filter(Boolean).join(' '));
  if (!hay) return null;
  for (const row of PLACE_TO_SUBDIVISION) {
    if (row.match.test(hay)) return row.code;
  }
  return null;
}

function subdivisionFromTimezone(tz: string | null | undefined): string | null {
  const key = String(tz || '')
    .trim()
    .toLowerCase();
  if (!key) return null;
  return TZ_TO_SUBDIVISION[key] || null;
}

function subdivisionLabel(code: string | null | undefined): string | null {
  if (!code || code === 'PT') return null;
  if (SUBDIVISION_LABELS[code]) return SUBDIVISION_LABELS[code];
  const short = code.includes('-') ? code.split('-').pop() : code;
  return short || null;
}

async function reverseGeocode(
  lat: number,
  lon: number,
): Promise<{ countryCode: string | null; admin1: string | null; name: string | null }> {
  try {
    const url =
      `https://geocoding-api.open-meteo.com/v1/reverse?latitude=${encodeURIComponent(String(lat))}` +
      `&longitude=${encodeURIComponent(String(lon))}&language=en&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) return { countryCode: null, admin1: null, name: null };
    const data = (await res.json()) as {
      results?: Array<{ country_code?: string; country?: string; admin1?: string; name?: string }>;
    };
    const row = Array.isArray(data.results) ? data.results[0] : null;
    if (!row) return { countryCode: null, admin1: null, name: null };
    return {
      countryCode: normalizeCountryCode(row.country_code) || countryCodeFromName(row.country),
      admin1: row.admin1 ? String(row.admin1) : null,
      name: row.name ? String(row.name) : null,
    };
  } catch {
    return { countryCode: null, admin1: null, name: null };
  }
}

type LocationContext = {
  countryCode: string;
  regionCode: string | null;
  cityName: string | null;
  admin1: string | null;
};

async function resolveLocationContext(): Promise<LocationContext> {
  const home = getWeatherHomeCity();
  let countryCode: string | null = null;
  let regionCode: string | null = null;
  let cityName = home?.name || null;
  let admin1 = home?.admin1 || null;

  if (home?.country) {
    countryCode = normalizeCountryCode(home.country) || countryCodeFromName(home.country);
  }

  regionCode =
    subdivisionFromPlaceText(home?.name, home?.admin1, home?.country) ||
    subdivisionFromTimezone(serverTimezone());

  if (home && Number.isFinite(home.lat) && Number.isFinite(home.lon)) {
    if (!countryCode || !regionCode || regionCode === 'PT') {
      const geo = await reverseGeocode(home.lat, home.lon);
      if (!countryCode && geo.countryCode) countryCode = geo.countryCode;
      if (!admin1 && geo.admin1) admin1 = geo.admin1;
      if (!cityName && geo.name) cityName = geo.name;
      const fromGeo = subdivisionFromPlaceText(geo.name, geo.admin1);
      if (fromGeo) regionCode = fromGeo;
    }
  }

  if (!countryCode) {
    countryCode =
      countryCodeFromTimezone(serverTimezone()) ||
      countryCodeFromLocale(
        process.env.LANG ||
          process.env.LC_ALL ||
          Intl.DateTimeFormat().resolvedOptions().locale ||
          '',
      ) ||
      'US';
  }

  // Mainland Portugal sentinel — not a Nager county list entry.
  if (countryCode === 'PT' && !regionCode) {
    regionCode = 'PT';
  }

  // Drop mismatched subdivision (e.g. AU-WA while country resolved to PT).
  if (regionCode && regionCode !== 'PT' && !regionCode.startsWith(`${countryCode}-`)) {
    if (!(countryCode === 'PT' && (regionCode === 'PT-20' || regionCode === 'PT-30'))) {
      regionCode = countryCode === 'PT' ? 'PT' : null;
    }
  }

  return { countryCode, regionCode, cityName, admin1 };
}

/** Fast country code for streaming rails — avoids reverse-geocode network waits. */
export function resolveWatchRegionCodeSync(): string {
  const home = getWeatherHomeCity();
  if (home?.country) {
    const fromHome = normalizeCountryCode(home.country) || countryCodeFromName(home.country);
    if (fromHome) return fromHome;
  }
  return (
    countryCodeFromTimezone(serverTimezone()) ||
    countryCodeFromLocale(
      process.env.LANG ||
        process.env.LC_ALL ||
        Intl.DateTimeFormat().resolvedOptions().locale ||
        '',
    ) ||
    'US'
  );
}

/** ISO country used for TMDB watch-region / streaming rails (e.g. PT, AU, US). */
export async function resolveWatchRegionCode(): Promise<string> {
  // Prefer the configured weather home country immediately when present.
  const home = getWeatherHomeCity();
  if (home?.country) {
    const fromHome = normalizeCountryCode(home.country) || countryCodeFromName(home.country);
    if (fromHome) return fromHome;
  }
  try {
    const loc = await resolveLocationContext();
    return loc.countryCode || resolveWatchRegionCodeSync();
  } catch {
    return resolveWatchRegionCodeSync();
  }
}

function startOfLocalDay(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysAwayFromIso(isoDate: string): number {
  const parts = String(isoDate || '').split('-').map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  const [y, m, day] = parts;
  const target = new Date(y, m - 1, day);
  const today = startOfLocalDay();
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function resolvePtRuleDate(rule: PtDateRule, year: number): Date {
  if (rule.kind === 'fixed') return new Date(year, rule.month - 1, rule.day);
  const easter = easterSunday(year);
  if (rule.kind === 'ascension') return addDays(easter, 39);
  return addDays(easter, -47);
}

function cityMatchesDef(cityKey: string, def: PtHolidayDef): boolean {
  if (def.cities.includes('*')) return true;
  if (!cityKey) return false;
  return def.cities.some((alias) => {
    const key = normalizeCityKey(alias);
    if (!key || key === '*') return false;
    return cityKey === key || cityKey.includes(key) || key.includes(cityKey);
  });
}

function buildPtExtraHolidays(cityName: string | null | undefined): UpcomingHoliday[] {
  const cityKey = normalizeCityKey(cityName);
  const year = new Date().getFullYear();
  const years = [year, year + 1];
  const out: UpcomingHoliday[] = [];

  for (const def of PT_MUNICIPAL_HOLIDAYS) {
    if (!cityMatchesDef(cityKey, def)) continue;
    for (const y of years) {
      const date = toIsoDate(resolvePtRuleDate(def.rule, y));
      const daysAway = daysAwayFromIso(date);
      if (daysAway < 0) continue;
      out.push({
        date,
        name: def.name,
        localName: def.localName,
        daysAway,
        scope: def.scope,
        municipality: def.scope === 'Local' ? def.municipality || def.cities[0] : null,
        regionLabel: null,
      });
    }
  }

  return out;
}

function isMainlandPortugal(regionCode: string | null): boolean {
  return regionCode !== 'PT-20' && regionCode !== 'PT-30';
}

/**
 * Keep global holidays, plus county-scoped ones that match the local subdivision.
 * Mainland PT strictly excludes any entry whose counties include PT-20 or PT-30.
 */
function nagerAppliesLocally(
  row: NagerHoliday,
  countryCode: string,
  regionCode: string | null,
): boolean {
  const counties = Array.isArray(row.counties)
    ? row.counties.map((c) => String(c).toUpperCase())
    : [];
  const isGlobal = row.global === true || (row.global !== false && counties.length === 0);

  if (countryCode === 'PT' && isMainlandPortugal(regionCode)) {
    // Strict: drop Madeira / Azores-only rows (e.g. Primeira Oitava · PT-30).
    if (counties.includes('PT-20') || counties.includes('PT-30')) return false;
    if (counties.length > 0) return false;
    return isGlobal || counties.length === 0;
  }

  if (isGlobal && counties.length === 0) return true;
  if (!counties.length) return false;

  if (countryCode === 'PT') {
    if (regionCode === 'PT-30') return counties.includes('PT-30');
    if (regionCode === 'PT-20') return counties.includes('PT-20');
    return false;
  }

  if (!regionCode) return false;
  return counties.includes(regionCode.toUpperCase());
}

function mapNagerHolidays(
  rows: NagerHoliday[],
  countryCode: string,
  regionCode: string | null,
): UpcomingHoliday[] {
  const out: UpcomingHoliday[] = [];
  const label = subdivisionLabel(regionCode);

  for (const row of rows) {
    const date = String(row.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const daysAway = daysAwayFromIso(date);
    if (daysAway < 0) continue;
    if (!nagerAppliesLocally(row, countryCode, regionCode)) continue;

    const counties = Array.isArray(row.counties) ? row.counties : [];
    const isRegional = row.global === false || counties.length > 0;
    const matchedCounty = counties
      .map((c) => String(c).toUpperCase())
      .find((c) => c === String(regionCode || '').toUpperCase());
    out.push({
      date,
      name: String(row.name || row.localName || 'Holiday').trim(),
      localName: String(row.localName || row.name || 'Holiday').trim(),
      daysAway,
      scope: isRegional ? 'Regional' : 'National',
      municipality: null,
      regionLabel: isRegional
        ? subdivisionLabel(matchedCounty || regionCode) || label
        : null,
    });
  }

  return out;
}

const SCOPE_RANK: Record<HolidayScope, number> = {
  National: 0,
  Local: 1,
  Regional: 2,
  Observance: 3,
};

function mergeHolidays(
  national: UpcomingHoliday[],
  extras: UpcomingHoliday[],
): UpcomingHoliday[] {
  const byDate = new Map<string, UpcomingHoliday>();
  for (const row of [...national, ...extras]) {
    const existing = byDate.get(row.date);
    if (!existing || SCOPE_RANK[row.scope] < SCOPE_RANK[existing.scope]) {
      byDate.set(row.date, row);
    }
  }
  const sorted = [...byDate.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.daysAway - b.daysAway,
  );

  // Keep the next N, but always retain Local municipal days within ~13 months
  // so e.g. Lagos 27 Oct is not pushed out by denser spring nationals.
  let list = sorted.slice(0, HOLIDAY_LIMIT);
  const locals = sorted.filter(
    (h) => h.scope === 'Local' && h.daysAway >= 0 && h.daysAway <= 400,
  );
  for (const local of locals) {
    if (list.some((h) => h.date === local.date)) continue;
    list = [...list, local].sort((a, b) => a.date.localeCompare(b.date));
    while (list.length > HOLIDAY_LIMIT) {
      const dropAt = [...list]
        .map((h, i) => ({ h, i }))
        .reverse()
        .find((row) => row.h.scope !== 'Local' && row.h.date > local.date);
      if (dropAt) list.splice(dropAt.i, 1);
      else list.pop();
    }
  }
  return list;
}

async function fetchNagerHolidays(
  countryCode: string,
  regionCode: string | null,
): Promise<{ holidays: UpcomingHoliday[]; countryName: string | null }> {
  const url = `${NAGER_BASE}/NextPublicHolidays/${encodeURIComponent(countryCode)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Holiday lookup failed (${res.status}) for ${countryCode}`);
  }
  const payload = (await res.json()) as NagerHoliday[];
  const holidays = mapNagerHolidays(Array.isArray(payload) ? payload : [], countryCode, regionCode);

  let countryName: string | null = null;
  try {
    const countriesRes = await fetch(`${NAGER_BASE}/AvailableCountries`);
    if (countriesRes.ok) {
      const countries = (await countriesRes.json()) as Array<{ countryCode?: string; name?: string }>;
      const match = Array.isArray(countries)
        ? countries.find((c) => String(c.countryCode || '').toUpperCase() === countryCode)
        : null;
      if (match?.name) countryName = String(match.name);
    }
  } catch {
    /* optional */
  }

  return { holidays, countryName };
}

export async function getUpcomingHolidays(): Promise<HolidaysResponse> {
  const loc = await resolveLocationContext();
  const { countryCode, regionCode, cityName } = loc;
  const cacheKey = `${CACHE_VERSION}_${countryCode}:${regionCode || 'none'}:${normalizeCityKey(cityName) || 'none'}`;

  const cached = holidayCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return {
      countryCode,
      countryName: cached.countryName,
      regionCode: cached.regionCode,
      holidays: cached.holidays,
    };
  }

  // Drop any pre-v2 entries so stale mainland/island mixes cannot linger.
  for (const key of [...holidayCache.keys()]) {
    if (!key.startsWith(`${CACHE_VERSION}_`)) holidayCache.delete(key);
  }

  const { holidays: filtered, countryName } = await fetchNagerHolidays(countryCode, regionCode);
  const extras = countryCode === 'PT' ? buildPtExtraHolidays(cityName) : [];
  const holidays = mergeHolidays(filtered, extras);

  holidayCache.set(cacheKey, {
    at: Date.now(),
    countryName,
    regionCode,
    holidays,
  });

  return { countryCode, countryName, regionCode, holidays };
}
