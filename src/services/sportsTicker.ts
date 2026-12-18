import { getSetting, setSetting } from '../db/database.js';

export const SPORTS_TICKER_SPORTS = [
  'f1',
  'motogp',
  'premier-league',
  'ucl',
  'la-liga',
  'liga-portugal',
  'nba',
  'nfl',
  'nhl',
  'mlb',
  'espn-custom',
  'ical',
  'none',
] as const;

export type SportsTickerSport = (typeof SPORTS_TICKER_SPORTS)[number];

export type SportsTickerSettings = {
  enabled: boolean;
  sport: SportsTickerSport;
  /** Favorite for the active sport (mirrors `favorites[sport]`). */
  favorite: string;
  /** Favorites remembered per sport so switching feeds never loses them. */
  favorites: Partial<Record<SportsTickerSport, string>>;
  spoilerProtection: boolean;
  icalUrl: string;
  /** ESPN league path for "Other league", e.g. `basketball/wnba` or `soccer/ita.1`. */
  customLeague: string;
  customLabel: string;
};

export type SportsTickerTeam = {
  name: string;
  short?: string | null;
  logoUrl?: string | null;
  score?: string | null;
  record?: string | null;
  winner?: boolean;
};

export type SportsTickerDisplay = {
  /** race = sessions per weekend (F1), matchup = team vs team, schedule = plain event list. */
  layout: 'race' | 'matchup' | 'schedule';
  accent: string;
  upcomingTitle: string;
  recentTitle: string;
};

export type SportsTickerStandingGroup = {
  id: string;
  label: string;
  title: string;
  rows: SportsTickerStanding[];
};

export type SportsTickerSession = {
  label: string;
  startsAt: string | null;
  day?: string | null;
};

export type SportsTickerEvent = {
  id: string;
  title: string;
  subtitle?: string | null;
  startsAt: string | null;
  endsAt?: string | null;
  status?: string | null;
  result?: string | null;
  live?: boolean;
  iconUrl?: string | null;
  sessions?: SportsTickerSession[];
  /** Compact title for the pill, e.g. `NYK @ WAS`. */
  shortTitle?: string | null;
  home?: SportsTickerTeam | null;
  away?: SportsTickerTeam | null;
  broadcast?: string | null;
};

export type SportsTickerStanding = {
  id: string;
  rank: number;
  name: string;
  detail?: string | null;
  points?: string | null;
  /** Right-hand value when it is not points, e.g. a `12-5` win/loss record. */
  sideText?: string | null;
  highlighted?: boolean;
  iconUrl?: string | null;
};

export type SportsTickerOption = {
  id: SportsTickerSport;
  label: string;
  hint: string;
  favoriteHint: string;
};

export type SportsTickerPayload = {
  settings: SportsTickerSettings;
  available: SportsTickerOption[];
  visible: boolean;
  pill: {
    label: string;
    state: 'upcoming' | 'live' | 'race-week' | 'off-season' | 'idle';
    live: boolean;
    raceWeek: boolean;
    sportLabel: string;
  } | null;
  details: {
    sport: SportsTickerSport;
    sportLabel: string;
    brandLogoUrl?: string | null;
    favoriteLogoUrl?: string | null;
    favorite: string | null;
    upcoming: SportsTickerEvent[];
    recent: SportsTickerEvent[];
    standings: SportsTickerStanding[];
    standingsTitle: string;
    driverStandings?: SportsTickerStanding[];
    constructorStandings?: SportsTickerStanding[];
    championshipSeason?: number | null;
    display: SportsTickerDisplay;
    standingGroups: SportsTickerStandingGroup[];
    note?: string | null;
  } | null;
};

type CacheEntry = {
  at: number;
  ttlMs: number;
  live: boolean;
  payload: SportsTickerPayload;
};

const SETTING_KEY = 'sports_ticker';
const USER_AGENT = 'PicseeApp/1.0';
const CACHE_TTL_MS = 20 * 60 * 1000;
const LIVE_CACHE_TTL_MS = 2 * 60 * 1000;
const SPOILER_WINDOW_MS = 48 * 60 * 60 * 1000;

const ESPN_BASE = 'https://site.api.espn.com';
/** The old free key `3` is permanently disabled; `123` is TheSportsDB's public test key. */
const SPORTSDB_BASE = 'https://www.thesportsdb.com/api/v1/json/123';

type SportProfile = {
  label: string;
  short: string;
  source: 'f1' | 'espn' | 'sportsdb' | 'ical' | 'none';
  espnPath?: string;
  sportsDbLeague?: string;
  accent: string;
  favoriteHint: string;
  hint: string;
  layout: SportsTickerDisplay['layout'];
  upcomingTitle: string;
  recentTitle: string;
  /** Days of scoreboard fetched either side of today (ESPN has no date-range query). */
  lookBackDays?: number;
  lookAheadDays?: number;
};

const ESPN_HINT =
  'Live fixtures, scores, team badges and standings from ESPN. Prefer your own schedule? Choose Custom iCal.';

/**
 * One entry per sport. Adding a sport = adding an entry here (and to SPORTS_TICKER_SPORTS);
 * the TV modal renders any profile from the `display` + `standingGroups` it receives.
 */
const SPORT_PROFILES: Record<SportsTickerSport, SportProfile> = {
  f1: {
    label: 'Formula 1',
    short: 'F1',
    source: 'f1',
    accent: '#e10600',
    favoriteHint: 'e.g. Ferrari, Verstappen',
    hint: 'Formula 1 includes a built-in session calendar (NextRaceF1) for FP / quali / sprint / race times. Prefer your own schedule? Choose Custom iCal and paste a public .ics URL.',
    layout: 'race',
    upcomingTitle: 'Next sessions',
    recentTitle: 'Recent results',
  },
  motogp: {
    label: 'MotoGP',
    short: 'MotoGP',
    source: 'sportsdb',
    sportsDbLeague: '4407',
    accent: '#ff6a00',
    favoriteHint: 'e.g. Ducati, Bagnaia',
    hint: 'MotoGP uses TheSportsDB for race weekends and results. For a custom calendar instead, choose Custom iCal.',
    layout: 'schedule',
    upcomingTitle: 'Next races',
    recentTitle: 'Recent results',
  },
  'premier-league': {
    label: 'Premier League',
    short: 'EPL',
    source: 'espn',
    espnPath: 'soccer/eng.1',
    accent: '#7b2cbf',
    favoriteHint: 'e.g. Arsenal, Liverpool',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming fixtures',
    recentTitle: 'Recent results',
    lookBackDays: 4,
    lookAheadDays: 10,
  },
  ucl: {
    label: 'UEFA Champions League',
    short: 'UCL',
    source: 'espn',
    espnPath: 'soccer/uefa.champions',
    accent: '#1e3a8a',
    favoriteHint: 'e.g. Real Madrid, Benfica',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming fixtures',
    recentTitle: 'Recent results',
    lookBackDays: 7,
    lookAheadDays: 14,
  },
  'la-liga': {
    label: 'LaLiga',
    short: 'LaLiga',
    source: 'espn',
    espnPath: 'soccer/esp.1',
    accent: '#ff4b44',
    favoriteHint: 'e.g. Barcelona, Real Madrid',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming fixtures',
    recentTitle: 'Recent results',
    lookBackDays: 4,
    lookAheadDays: 10,
  },
  'liga-portugal': {
    label: 'Liga Portugal',
    short: 'Liga PT',
    source: 'espn',
    espnPath: 'soccer/por.1',
    accent: '#00a651',
    favoriteHint: 'e.g. Benfica, Porto, Sporting',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming fixtures',
    recentTitle: 'Recent results',
    lookBackDays: 4,
    lookAheadDays: 10,
  },
  nba: {
    label: 'NBA',
    short: 'NBA',
    source: 'espn',
    espnPath: 'basketball/nba',
    accent: '#1d428a',
    favoriteHint: 'e.g. Lakers, Celtics',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming games',
    recentTitle: 'Recent scores',
    lookBackDays: 2,
    lookAheadDays: 4,
  },
  nfl: {
    label: 'NFL',
    short: 'NFL',
    source: 'espn',
    espnPath: 'football/nfl',
    accent: '#013369',
    favoriteHint: 'e.g. Chiefs, Eagles',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming games',
    recentTitle: 'Recent scores',
    lookBackDays: 4,
    lookAheadDays: 7,
  },
  nhl: {
    label: 'NHL',
    short: 'NHL',
    source: 'espn',
    espnPath: 'hockey/nhl',
    accent: '#0b5cad',
    favoriteHint: 'e.g. Maple Leafs, Bruins',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming games',
    recentTitle: 'Recent scores',
    lookBackDays: 2,
    lookAheadDays: 4,
  },
  mlb: {
    label: 'MLB',
    short: 'MLB',
    source: 'espn',
    espnPath: 'baseball/mlb',
    accent: '#bf0d3e',
    favoriteHint: 'e.g. Yankees, Dodgers',
    hint: ESPN_HINT,
    layout: 'matchup',
    upcomingTitle: 'Upcoming games',
    recentTitle: 'Recent scores',
    lookBackDays: 2,
    lookAheadDays: 4,
  },
  'espn-custom': {
    label: 'Other league (ESPN)',
    short: 'Sports',
    source: 'espn',
    accent: '#2563eb',
    favoriteHint: 'Any team in that league',
    hint: 'Any league ESPN covers. Enter its path, e.g. basketball/wnba, soccer/ita.1 (Serie A), soccer/ger.1 (Bundesliga), soccer/usa.1 (MLS), football/college-football.',
    layout: 'matchup',
    upcomingTitle: 'Upcoming',
    recentTitle: 'Recent results',
    lookBackDays: 3,
    lookAheadDays: 7,
  },
  ical: {
    label: 'Custom iCal (.ics) Feed',
    short: 'Cal',
    source: 'ical',
    accent: '#64748b',
    favoriteHint: 'Any word in the event titles',
    hint: 'Paste any public .ics calendar URL below — team schedules, race calendars, or your own export. PicSee will show upcoming events from that feed.',
    layout: 'schedule',
    upcomingTitle: 'Upcoming',
    recentTitle: 'Recent',
  },
  none: {
    label: 'None',
    short: 'Sports',
    source: 'none',
    accent: '#64748b',
    favoriteHint: '',
    hint: 'Sports pill stays hidden on Home.',
    layout: 'schedule',
    upcomingTitle: 'Upcoming',
    recentTitle: 'Recent',
  },
};

function sportProfile(settings: Pick<SportsTickerSettings, 'sport' | 'customLabel' | 'customLeague'>): SportProfile {
  const base = SPORT_PROFILES[settings.sport] || SPORT_PROFILES.none;
  if (settings.sport !== 'espn-custom') return base;
  const label = settings.customLabel.trim() || settings.customLeague.trim() || base.label;
  return { ...base, label, short: label.length <= 10 ? label : base.short, espnPath: settings.customLeague.trim() };
}

function displayFor(profile: SportProfile): SportsTickerDisplay {
  return {
    layout: profile.layout,
    accent: profile.accent,
    upcomingTitle: profile.upcomingTitle,
    recentTitle: profile.recentTitle,
  };
}

/** Local constructor marks with white badge fills stripped (transparent PNGs). */
const F1_TEAM_LOGO_BY_ID: Record<string, string> = {
  ferrari: 'ferrari',
  mercedes: 'mercedes',
  mclaren: 'mclaren',
  red_bull: 'red-bull-racing',
  alpine: 'alpine',
  aston_martin: 'aston-martin',
  williams: 'williams',
  haas: 'haas',
  rb: 'racing-bulls',
  alphatauri: 'racing-bulls',
  sauber: 'kick-sauber',
  kick_sauber: 'kick-sauber',
  audi: 'audi',
};

function f1TeamLogoUrl(constructorId?: string | null, constructorName?: string | null): string | null {
  const id = String(constructorId || '')
    .trim()
    .toLowerCase();
  const name = String(constructorName || '')
    .trim()
    .toLowerCase();
  let slug = F1_TEAM_LOGO_BY_ID[id] || '';
  if (!slug && name) {
    if (name.includes('red bull')) slug = 'red-bull-racing';
    else if (name.includes('aston')) slug = 'aston-martin';
    else if (name.includes('audi')) slug = 'audi';
    else if (name.includes('kick') || name.includes('sauber')) slug = 'kick-sauber';
    else if (name.includes('racing bull') || name.includes('visa cash')) slug = 'racing-bulls';
    else if (name.includes('ferrari')) slug = 'ferrari';
    else if (name.includes('mercedes')) slug = 'mercedes';
    else if (name.includes('mclaren')) slug = 'mclaren';
    else if (name.includes('alpine')) slug = 'alpine';
    else if (name.includes('williams')) slug = 'williams';
    else if (name.includes('haas')) slug = 'haas';
  }
  if (!slug) return null;
  return `/f1-teams/${slug}.png?v=20261218a`;
}

function sportBrandLogoUrl(sport: SportsTickerSport, feed?: BuiltFeed): string | null {
  if (sport === 'f1') return '/f1-logo.svg?v=20261216a';
  return feed?.brandLogoUrl || null;
}

function resolveFavoriteLogoUrl(
  sport: SportsTickerSport,
  favorite: string,
  driverStandings: SportsTickerStanding[] = [],
  constructorStandings: SportsTickerStanding[] = [],
  feed?: BuiltFeed,
): string | null {
  if (!favorite.trim()) return null;
  if (sport !== 'f1') {
    for (const group of feed?.standingGroups || []) {
      const row = group.rows.find((item) => item.iconUrl && matchesFavorite(item.name, favorite));
      if (row?.iconUrl) return row.iconUrl;
    }
    for (const event of [...(feed?.upcoming || []), ...(feed?.recent || [])]) {
      for (const team of [event.home, event.away]) {
        if (team?.logoUrl && matchesFavorite(team.name, favorite)) return team.logoUrl;
      }
    }
    return null;
  }
  const direct = f1TeamLogoUrl(null, favorite);
  if (direct) return direct;
  const driver = driverStandings.find((row) => matchesFavorite(row.name, favorite));
  if (driver?.iconUrl) return driver.iconUrl;
  const constructor = constructorStandings.find((row) => matchesFavorite(row.name, favorite));
  if (constructor?.iconUrl) return constructor.iconUrl;
  // Driver surname → team name via standings detail (team string).
  const byTeamDetail = driverStandings.find((row) => matchesFavorite(row.detail, favorite));
  if (byTeamDetail?.iconUrl) return byTeamDetail.iconUrl;
  return f1TeamLogoUrl(null, favorite);
}

const DEFAULT_SETTINGS: SportsTickerSettings = {
  enabled: true,
  sport: 'f1',
  favorite: '',
  favorites: {},
  spoilerProtection: false,
  icalUrl: '',
  customLeague: '',
  customLabel: '',
};

let cache: CacheEntry | null = null;

export function listSportsTickerOptions(): SportsTickerOption[] {
  return (SPORTS_TICKER_SPORTS as readonly SportsTickerSport[])
    .filter((id) => id !== 'none')
    .map((id) => ({
      id,
      label: SPORT_PROFILES[id].label,
      hint: SPORT_PROFILES[id].hint,
      favoriteHint: SPORT_PROFILES[id].favoriteHint,
    }));
}

function sanitizeFavorites(value: unknown): Partial<Record<SportsTickerSport, string>> {
  const out: Partial<Record<SportsTickerSport, string>> = {};
  if (!value || typeof value !== 'object') return out;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!(SPORTS_TICKER_SPORTS as readonly string[]).includes(key)) continue;
    const text = String(raw ?? '').trim().slice(0, 64);
    out[key as SportsTickerSport] = text;
  }
  return out;
}

function sanitizeLeaguePath(value: unknown): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '');
  return /^[a-z-]+\/[a-z0-9.-]+$/.test(raw) ? raw : '';
}

function normalizeSport(value: unknown): SportsTickerSport {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  return (SPORTS_TICKER_SPORTS as readonly string[]).includes(raw)
    ? (raw as SportsTickerSport)
    : DEFAULT_SETTINGS.sport;
}

export function getSportsTickerSettings(): SportsTickerSettings {
  try {
    const raw = getSetting(SETTING_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<SportsTickerSettings>;
    const sport = normalizeSport(parsed.sport);
    const favorites = sanitizeFavorites(parsed.favorites);
    // Settings saved before per-sport favorites kept a single value for the active sport.
    const legacy = String(parsed.favorite || '').trim();
    if (legacy && favorites[sport] === undefined) favorites[sport] = legacy;
    return {
      enabled: parsed.enabled !== false,
      sport,
      favorite: favorites[sport] || '',
      favorites,
      spoilerProtection: Boolean(parsed.spoilerProtection),
      icalUrl: String(parsed.icalUrl || '').trim(),
      customLeague: sanitizeLeaguePath(parsed.customLeague),
      customLabel: String(parsed.customLabel || '').trim().slice(0, 40),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function setSportsTickerSettings(
  patch: Partial<SportsTickerSettings>,
): SportsTickerSettings {
  const current = getSportsTickerSettings();
  const sport = patch.sport === undefined ? current.sport : normalizeSport(patch.sport);
  const favorites = { ...current.favorites, ...sanitizeFavorites(patch.favorites) };
  if (patch.favorite !== undefined) {
    favorites[sport] = String(patch.favorite || '').trim().slice(0, 64);
  }
  const next: SportsTickerSettings = {
    enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
    sport,
    favorite: favorites[sport] || '',
    favorites,
    spoilerProtection:
      patch.spoilerProtection === undefined
        ? current.spoilerProtection
        : Boolean(patch.spoilerProtection),
    icalUrl: patch.icalUrl === undefined ? current.icalUrl : String(patch.icalUrl || '').trim(),
    customLeague:
      patch.customLeague === undefined ? current.customLeague : sanitizeLeaguePath(patch.customLeague),
    customLabel:
      patch.customLabel === undefined
        ? current.customLabel
        : String(patch.customLabel || '').trim().slice(0, 40),
  };
  if (next.sport === 'none') next.enabled = false;
  setSetting(SETTING_KEY, JSON.stringify(next));
  cache = null;
  return next;
}

function sportLabel(settings: SportsTickerSettings): string {
  return sportProfile(settings).label || 'Sports';
}

function shortSportLabel(settings: SportsTickerSettings): string {
  return sportProfile(settings).short || 'Sports';
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw new Error(`Sports feed failed (${response.status})`);
  }
  return response.json();
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      Accept: 'text/calendar, text/plain, */*',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw new Error(`Calendar feed failed (${response.status})`);
  }
  return response.text();
}

function parseMaybeDate(...parts: Array<string | null | undefined>): Date | null {
  const cleaned = parts
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join('T');
  if (!cleaned) return null;
  // Ergast often returns date + time like 2026-03-15 / 04:00:00Z
  const candidate = cleaned.includes('T')
    ? cleaned.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(cleaned)
      ? cleaned
      : `${cleaned}Z`
    : cleaned;
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toIso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

function matchesFavorite(value: string | null | undefined, favorite: string): boolean {
  const fav = favorite.trim().toLowerCase();
  if (!fav) return false;
  return String(value || '')
    .toLowerCase()
    .includes(fav);
}

function hideResult(
  endsAt: string | null | undefined,
  result: string | null | undefined,
  spoilerProtection: boolean,
): string | null {
  if (!result) return null;
  if (!spoilerProtection || !endsAt) return result;
  const ended = new Date(endsAt).getTime();
  if (!Number.isFinite(ended)) return result;
  if (Date.now() - ended < SPOILER_WINDOW_MS) return null;
  return result;
}

function formatLocalWhen(iso: string | null): string {
  if (!iso) return 'TBD';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'TBD';
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatCompactWhen(iso: string | null): string {
  if (!iso) return 'TBD';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'TBD';
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function emptyPayload(
  settings: SportsTickerSettings,
  note?: string,
): SportsTickerPayload {
  const visible = settings.enabled && settings.sport !== 'none';
  return {
    settings,
    available: listSportsTickerOptions(),
    visible,
    pill: visible
      ? {
          label: `${shortSportLabel(settings)} • Unavailable`,
          state: 'idle',
          live: false,
          raceWeek: false,
          sportLabel: sportLabel(settings),
        }
      : null,
    details: visible
      ? {
          sport: settings.sport,
          sportLabel: sportLabel(settings),
          brandLogoUrl: sportBrandLogoUrl(settings.sport),
          favorite: settings.favorite || null,
          upcoming: [],
          recent: [],
          standings: [],
          standingsTitle: 'Standings',
          display: displayFor(sportProfile(settings)),
          standingGroups: [],
          note: note || 'No sports data available right now.',
        }
      : null,
  };
}

type BuiltFeed = {
  upcoming: SportsTickerEvent[];
  recent: SportsTickerEvent[];
  standings: SportsTickerStanding[];
  standingsTitle: string;
  standingGroups?: SportsTickerStandingGroup[];
  brandLogoUrl?: string | null;
  driverStandings?: SportsTickerStanding[];
  constructorStandings?: SportsTickerStanding[];
  championshipSeason?: number | null;
  liveLabel?: string | null;
  raceWeek?: boolean;
  offSeasonLabel?: string | null;
  note?: string | null;
};

function decorateEvents(
  events: SportsTickerEvent[],
  settings: SportsTickerSettings,
): SportsTickerEvent[] {
  return events.map((event) => {
    const result = hideResult(event.endsAt || event.startsAt, event.result, settings.spoilerProtection);
    return {
      ...event,
      result:
        settings.spoilerProtection && event.result && result === null
          ? null
          : result,
      subtitle:
        settings.spoilerProtection && event.result && result === null
          ? 'Results hidden (Spoiler Protection)'
          : event.subtitle || null,
    };
  });
}

function buildPill(settings: SportsTickerSettings, feed: BuiltFeed): SportsTickerPayload['pill'] {
  const short = shortSportLabel(settings);
  const now = Date.now();
  const next = feed.upcoming[0] || null;
  const liveEvent = feed.upcoming.find((event) => event.live) || feed.recent.find((event) => event.live);

  if (liveEvent || feed.liveLabel) {
    const detail = liveEvent
      ? `${liveEvent.shortTitle || liveEvent.title}${
          liveEvent.subtitle && !liveEvent.shortTitle ? ` • ${liveEvent.subtitle}` : ''
        }`
      : String(feed.liveLabel);
    return {
      label: `● LIVE • ${short} • ${detail}`,
      state: 'live',
      live: true,
      raceWeek: true,
      sportLabel: sportLabel(settings),
    };
  }

  if (feed.offSeasonLabel) {
    return {
      label: `${short} • Off-Season • ${feed.offSeasonLabel}`,
      state: 'off-season',
      live: false,
      raceWeek: false,
      sportLabel: sportLabel(settings),
    };
  }

  if (feed.raceWeek && next) {
    return {
      label: `● RACE WEEK • ${next.title}`,
      state: 'race-week',
      live: false,
      raceWeek: true,
      sportLabel: sportLabel(settings),
    };
  }

  if (next?.startsAt) {
    const starts = new Date(next.startsAt).getTime();
    if (Number.isFinite(starts) && starts - now <= 3 * 24 * 60 * 60 * 1000 && settings.sport === 'f1') {
      return {
        label: `● RACE WEEK • ${next.title}`,
        state: 'race-week',
        live: false,
        raceWeek: true,
        sportLabel: sportLabel(settings),
      };
    }
    return {
      label: `${short} • Next: ${next.shortTitle || next.title} • ${formatCompactWhen(next.startsAt)}`,
      state: 'upcoming',
      live: false,
      raceWeek: false,
      sportLabel: sportLabel(settings),
    };
  }

  return {
    label: `${short} • No upcoming events`,
    state: 'idle',
    live: false,
    raceWeek: false,
    sportLabel: sportLabel(settings),
  };
}

/** Confirmed 2027 Aramco pre-season testing (Bahrain, 24–27 Feb). */
const F1_PRESEASON_TESTING = {
  id: 'f1-testing-2027',
  title: 'Pre-Season Testing',
  subtitle: 'Bahrain International Circuit, Sakhir',
  startsAt: '2027-02-24T07:00:00.000Z',
  endsAt: '2027-02-27T15:00:00.000Z',
};

function formatCountdownLabel(targetIso: string, nowMs = Date.now()): string {
  const target = new Date(targetIso).getTime();
  if (!Number.isFinite(target)) return 'TBD';
  const diff = target - nowMs;
  if (diff <= 0) return 'Underway';
  const totalHours = Math.floor(diff / (60 * 60 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days >= 2) return `${days} days`;
  if (days === 1) return hours ? `1 day ${hours}h` : '1 day';
  if (totalHours >= 1) return `${totalHours}h`;
  const mins = Math.max(1, Math.floor(diff / (60 * 1000)));
  return `${mins}m`;
}

const F1_SESSION_LABELS: Record<string, string> = {
  'practice 1': 'FP1',
  'practice 2': 'FP2',
  'practice 3': 'FP3',
  fp1: 'FP1',
  fp2: 'FP2',
  fp3: 'FP3',
  'sprint qualifying': 'Sprint Quali',
  'sprint quali': 'Sprint Quali',
  sprint: 'Sprint',
  qualifying: 'Qualifying',
  race: 'Race',
};

function sessionDayLabel(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function normalizeF1SessionLabel(raw: string): string {
  const key = String(raw || '')
    .trim()
    .toLowerCase();
  return F1_SESSION_LABELS[key] || String(raw || '').trim() || 'Session';
}

function parseIcsUtcDate(value: string): Date | null {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseF1WeekendIcs(text: string, nowMs = Date.now()): SportsTickerEvent[] {
  const blocks = String(text || '').split('BEGIN:VEVENT').slice(1);
  type SessionRow = { race: string; label: string; at: Date; location: string | null };
  const rows: SessionRow[] = [];

  for (const block of blocks) {
    const summary = block.match(/SUMMARY(?:;[^:\r\n]+)?:([^\r\n]+)/i)?.[1]?.trim() || '';
    const location = block.match(/LOCATION(?:;[^:\r\n]+)?:([^\r\n]+)/i)?.[1]?.trim() || null;
    const startRaw =
      block.match(/DTSTART(?:;[^:\r\n]+)?:([^\r\n]+)/i)?.[1]?.trim() ||
      block.match(/DTSTART:([^\r\n]+)/i)?.[1]?.trim() ||
      '';
    const at = parseIcsUtcDate(startRaw);
    if (!summary || !at) continue;
    const parts = summary.split('·').map((part) => part.trim());
    if (parts.length < 2) continue;
    const race = parts[0];
    const label = normalizeF1SessionLabel(parts.slice(1).join(' · '));
    rows.push({
      race,
      label,
      at,
      location: location ? location.replace(/\\,/g, ',') : null,
    });
  }

  const byRace = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const list = byRace.get(row.race) || [];
    list.push(row);
    byRace.set(row.race, list);
  }

  const events: SportsTickerEvent[] = [];
  for (const [race, list] of byRace) {
    list.sort((a, b) => a.at.getTime() - b.at.getTime());
    // Split same GP name across seasons into weekend clusters (≈6-day gaps).
    const clusters: SessionRow[][] = [];
    let current: SessionRow[] = [];
    for (const row of list) {
      const prev = current[current.length - 1];
      if (prev && row.at.getTime() - prev.at.getTime() > 6 * 24 * 60 * 60 * 1000) {
        clusters.push(current);
        current = [row];
      } else {
        current.push(row);
      }
    }
    if (current.length) clusters.push(current);

    for (const weekend of clusters) {
      const last = weekend[weekend.length - 1];
      if (!last || last.at.getTime() + 4 * 60 * 60 * 1000 < nowMs) continue;
      const first = weekend[0];
      const raceSession = weekend.find((row) => row.label === 'Race') || last;
      const inWeekend =
        nowMs >= first.at.getTime() - 6 * 60 * 60 * 1000 &&
        nowMs <= last.at.getTime() + 4 * 60 * 60 * 1000;
      events.push({
        id: `f1-ics-${race.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${first.at
          .toISOString()
          .slice(0, 10)}`,
        title: race,
        subtitle: first.location,
        startsAt: toIso(raceSession.at),
        endsAt: toIso(last.at),
        status: inWeekend ? 'Race week' : 'Scheduled',
        live: false,
        sessions: weekend.map((row) => ({
          label: row.label,
          startsAt: toIso(row.at),
          day: sessionDayLabel(toIso(row.at)),
        })),
      });
    }
  }

  events.sort((a, b) => String(a.startsAt || '').localeCompare(String(b.startsAt || '')));
  return events;
}

async function loadF1WeekendScheduleFromIcs(): Promise<SportsTickerEvent[]> {
  const text = await fetchText('https://www.nextracef1.com/calendar/season-weekends.ics');
  return parseF1WeekendIcs(text);
}

function synthesizeF1TestingCountdown(now = new Date()): {
  upcoming: SportsTickerEvent[];
  offSeasonLabel: string;
  note: string;
  liveLabel: string | null;
} {
  const nowMs = now.getTime();
  const startMs = new Date(F1_PRESEASON_TESTING.startsAt).getTime();
  const endMs = new Date(F1_PRESEASON_TESTING.endsAt).getTime();
  const during = nowMs >= startMs && nowMs <= endMs;
  const countdown = formatCountdownLabel(F1_PRESEASON_TESTING.startsAt, nowMs);
  // Bahrain testing runs morning + afternoon each day (track local UTC+3).
  // 2027 clock times are still TBC officially; these are the usual AM/PM slots.
  const dayStarts = ['2027-02-24', '2027-02-25', '2027-02-26', '2027-02-27'];
  const sessions: SportsTickerSession[] = dayStarts.flatMap((day, index) => {
    const morning = `${day}T05:00:00.000Z`; // 08:00 Bahrain
    const afternoon = `${day}T10:00:00.000Z`; // 13:00 Bahrain
    return [
      {
        label: `Day ${index + 1} · Morning (AM)`,
        startsAt: morning,
        day: sessionDayLabel(morning),
      },
      {
        label: `Day ${index + 1} · Afternoon (PM)`,
        startsAt: afternoon,
        day: sessionDayLabel(afternoon),
      },
    ];
  });
  return {
    upcoming: [
      {
        id: F1_PRESEASON_TESTING.id,
        title: F1_PRESEASON_TESTING.title,
        subtitle: F1_PRESEASON_TESTING.subtitle,
        startsAt: F1_PRESEASON_TESTING.startsAt,
        endsAt: F1_PRESEASON_TESTING.endsAt,
        status: during ? 'Live testing' : `Countdown · ${countdown}`,
        live: during,
        sessions,
      },
    ],
    offSeasonLabel: during ? 'Testing underway' : `Testing in ${countdown}`,
    note:
      'Off-season · Bahrain testing runs morning + afternoon each day (AM/PM slots provisional until FIA publishes exact times)',
    liveLabel: during ? 'Pre-Season Testing • Bahrain' : null,
  };
}

async function loadF1Feed(settings: SportsTickerSettings): Promise<BuiltFeed> {
  const [scheduleRaw, resultsRaw, driversRaw, constructorsRaw] = await Promise.all([
    fetchJson('https://api.jolpi.ca/ergast/f1/current.json'),
    fetchJson('https://api.jolpi.ca/ergast/f1/current/last/results.json').catch(() => null),
    fetchJson('https://api.jolpi.ca/ergast/f1/current/driverStandings.json').catch(() => null),
    fetchJson('https://api.jolpi.ca/ergast/f1/current/constructorStandings.json').catch(() => null),
  ]);

  const races =
    ((scheduleRaw as any)?.MRData?.RaceTable?.Races as Array<Record<string, any>>) || [];
  const now = Date.now();

  const upcoming: SportsTickerEvent[] = [];
  let liveLabel: string | null = null;
  let raceWeek = false;

  for (const race of races) {
    const sessions: Array<{ key: string; label: string }> = [
      { key: 'FirstPractice', label: 'FP1' },
      { key: 'SecondPractice', label: 'FP2' },
      { key: 'ThirdPractice', label: 'FP3' },
      { key: 'SprintQualifying', label: 'Sprint Quali' },
      { key: 'Sprint', label: 'Sprint' },
      { key: 'Qualifying', label: 'Qualifying' },
      { key: 'date', label: 'Race' },
    ];

    const sessionTimes: Array<{ label: string; at: Date }> = [];
    for (const session of sessions) {
      if (session.key === 'date') {
        const at = parseMaybeDate(race.date, race.time);
        if (at) sessionTimes.push({ label: session.label, at });
        continue;
      }
      const block = race[session.key];
      if (!block) continue;
      const at = parseMaybeDate(block.date, block.time);
      if (at) sessionTimes.push({ label: session.label, at });
    }

    const raceStart = parseMaybeDate(race.date, race.time);
    const first = sessionTimes[0]?.at || raceStart;
    const last = sessionTimes[sessionTimes.length - 1]?.at || raceStart;
    if (!raceStart || !first || !last) continue;

    const weekendStart = first.getTime() - 6 * 60 * 60 * 1000;
    const weekendEnd = last.getTime() + 4 * 60 * 60 * 1000;
    const inWeekend = now >= weekendStart && now <= weekendEnd;
    if (inWeekend) raceWeek = true;

    const active = sessionTimes.find((session) => {
      const start = session.at.getTime();
      return now >= start - 15 * 60 * 1000 && now <= start + 3 * 60 * 60 * 1000;
    });
    if (active) {
      liveLabel = `${active.label} • ${race.raceName || race.Circuit?.circuitName || 'Grand Prix'}`;
    }

    if (weekendEnd < now) continue;

    upcoming.push({
      id: `f1-${race.season}-${race.round}`,
      title: String(race.raceName || `Round ${race.round}`),
      subtitle: race.Circuit?.Location
        ? `${race.Circuit.Location.locality || ''}${
            race.Circuit.Location.country ? `, ${race.Circuit.Location.country}` : ''
          }`.replace(/^,\s*/, '')
        : null,
      startsAt: toIso(raceStart),
      endsAt: toIso(last),
      status: inWeekend ? 'Race week' : 'Scheduled',
      live: Boolean(active),
      sessions: sessionTimes.map((session) => ({
        label: session.label,
        startsAt: toIso(session.at),
        day: sessionDayLabel(toIso(session.at)),
      })),
    });
  }

  upcoming.sort((a, b) => String(a.startsAt || '').localeCompare(String(b.startsAt || '')));

  const resultRace = (resultsRaw as any)?.MRData?.RaceTable?.Races?.[0] || null;
  const recent: SportsTickerEvent[] = [];
  if (resultRace) {
    const winner = resultRace.Results?.[0];
    const ended = parseMaybeDate(resultRace.date, resultRace.time);
    const winnerName = winner
      ? `${winner.Driver?.givenName || ''} ${winner.Driver?.familyName || ''}`.trim()
      : null;
    const teamName = winner?.Constructor?.name || null;
    recent.push({
      id: `f1-result-${resultRace.season}-${resultRace.round}`,
      title: String(resultRace.raceName || 'Last race'),
      subtitle: winnerName,
      startsAt: toIso(ended),
      endsAt: toIso(ended),
      result: winner
        ? `P1 ${winner.Driver?.code || winner.Driver?.familyName || ''}`.trim()
        : null,
      status: 'Final',
      iconUrl: f1TeamLogoUrl(winner?.Constructor?.constructorId, teamName),
    });
  }

  const driversList =
    ((driversRaw as any)?.MRData?.StandingsTable?.StandingsLists?.[0] as Record<string, any>) || null;
  const constructorsList =
    ((constructorsRaw as any)?.MRData?.StandingsTable?.StandingsLists?.[0] as Record<string, any>) ||
    null;
  const driverRows = (driversList?.DriverStandings as Array<Record<string, any>>) || [];
  const constructorRows = (constructorsList?.ConstructorStandings as Array<Record<string, any>>) || [];
  const championshipSeason = Number(driversList?.season || constructorsList?.season || 0) || null;

  const driverStandings: SportsTickerStanding[] = driverRows.slice(0, 20).map((row, index) => {
    const name = `${row.Driver?.givenName || ''} ${row.Driver?.familyName || ''}`.trim();
    const teamName = row.Constructors?.[0]?.name || null;
    const teamId = row.Constructors?.[0]?.constructorId || null;
    return {
      id: `driver-${row.Driver?.driverId || index}`,
      rank: Number(row.position) || index + 1,
      name,
      detail: teamName,
      points: row.points != null ? String(row.points) : null,
      highlighted: matchesFavorite(name, settings.favorite) || matchesFavorite(teamName, settings.favorite),
      iconUrl: f1TeamLogoUrl(teamId, teamName),
    };
  });
  const constructorStandings: SportsTickerStanding[] = constructorRows
    .slice(0, 12)
    .map((row, index) => {
      const name = String(row.Constructor?.name || `Team ${index + 1}`);
      const teamId = row.Constructor?.constructorId || null;
      return {
        id: `constructor-${teamId || index}`,
        rank: Number(row.position) || index + 1,
        name,
        detail: 'Constructor',
        points: row.points != null ? String(row.points) : null,
        highlighted: matchesFavorite(name, settings.favorite),
        iconUrl: f1TeamLogoUrl(teamId, name),
      };
    });

  driverStandings.sort((a, b) => Number(b.highlighted) - Number(a.highlighted) || a.rank - b.rank);
  constructorStandings.sort(
    (a, b) => Number(b.highlighted) - Number(a.highlighted) || a.rank - b.rank,
  );
  const standings = [...driverStandings.slice(0, 10), ...constructorStandings.slice(0, 10)];

  if (upcoming.length === 0) {
    const testing = synthesizeF1TestingCountdown();
    let icsWeekends: SportsTickerEvent[] = [];
    try {
      icsWeekends = await loadF1WeekendScheduleFromIcs();
    } catch {
      icsWeekends = [];
    }
    // Testing first, then the next three race weekends with full session grids.
    const merged = [...testing.upcoming, ...icsWeekends.slice(0, 3)];
    return {
      upcoming: merged,
      recent,
      standings,
      standingsTitle: championshipSeason
        ? `${championshipSeason} Championships`
        : 'Championships',
      driverStandings,
      constructorStandings,
      championshipSeason,
      liveLabel: testing.liveLabel,
      raceWeek: false,
      offSeasonLabel: testing.offSeasonLabel,
      note: `${testing.note} · session times shown in your local timezone`,
    };
  }

  return {
    upcoming: upcoming.slice(0, 3),
    recent,
    standings,
    standingsTitle: championshipSeason
      ? `${championshipSeason} Championships`
      : 'Championships',
    driverStandings,
    constructorStandings,
    championshipSeason,
    liveLabel,
    raceWeek,
    offSeasonLabel: null,
    note: 'Session times shown in your local timezone',
  };
}

function espnDayKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function espnStat(
  stats: Array<{ name?: string; displayValue?: string; value?: number | string }> | undefined,
  ...names: string[]
): string | null {
  if (!Array.isArray(stats)) return null;
  for (const name of names) {
    const row = stats.find((item) => String(item?.name || '').toLowerCase() === name.toLowerCase());
    if (!row) continue;
    if (row.displayValue != null && String(row.displayValue).trim()) return String(row.displayValue);
    if (row.value != null && String(row.value).trim()) return String(row.value);
  }
  return null;
}

function mapEspnCompetitor(raw: any): SportsTickerTeam {
  const team = raw?.team || {};
  return {
    name: String(team.displayName || team.name || 'Team'),
    short: String(team.abbreviation || team.shortDisplayName || '').trim() || null,
    logoUrl: team.logo || team.logos?.[0]?.href || null,
    score: raw?.score != null && String(raw.score) !== '' ? String(raw.score) : null,
    record: Array.isArray(raw?.records) && raw.records[0]?.summary ? String(raw.records[0].summary) : null,
    winner: Boolean(raw?.winner),
  };
}

function mapEspnEvent(raw: any, index: number): SportsTickerEvent | null {
  const competition = Array.isArray(raw?.competitions) ? raw.competitions[0] : null;
  if (!competition) return null;
  const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
  const homeRaw = competitors.find((row: any) => row?.homeAway === 'home') || competitors[0];
  const awayRaw = competitors.find((row: any) => row?.homeAway === 'away') || competitors[1];
  const home = homeRaw ? mapEspnCompetitor(homeRaw) : null;
  const away = awayRaw ? mapEspnCompetitor(awayRaw) : null;
  const statusType = raw?.status?.type || {};
  const state = String(statusType.state || '').toLowerCase();
  const status = String(statusType.shortDetail || statusType.description || statusType.name || '').trim();
  const live = state === 'in' || /live|in progress|halftime|q\d|period/i.test(status);
  const finished =
    state === 'post' ||
    /^(final|ft|aet|pen|full time)/i.test(status) ||
    /\bfinal\b/i.test(status);
  const startsAt = toIso(raw?.date ? new Date(raw.date) : null);
  const broadcasts = Array.isArray(competition.broadcasts)
    ? competition.broadcasts
        .flatMap((row: any) => (Array.isArray(row?.names) ? row.names : []))
        .filter(Boolean)
    : [];
  const venue = competition.venue?.fullName || competition.venue?.address?.city || null;
  const shortAway = away?.short || away?.name || 'Away';
  const shortHome = home?.short || home?.name || 'Home';
  const title =
    home && away
      ? `${away.name} @ ${home.name}`
      : String(raw?.name || raw?.shortName || `Event ${index + 1}`);
  const shortTitle = home && away ? `${shortAway} @ ${shortHome}` : title;
  const result =
    finished && home?.score != null && away?.score != null ? `${away.score}–${home.score}` : null;
  return {
    id: String(raw?.id || competition?.id || `espn-${index}`),
    title,
    shortTitle,
    subtitle: venue ? String(venue) : null,
    startsAt,
    endsAt: finished ? startsAt : null,
    status: status || (live ? 'Live' : finished ? 'Final' : 'Scheduled'),
    result,
    live,
    iconUrl: home?.logoUrl || away?.logoUrl || null,
    home,
    away,
    broadcast: broadcasts.length ? broadcasts.join(' · ') : null,
  };
}

async function loadEspnScoreboardDays(
  path: string,
  lookBackDays: number,
  lookAheadDays: number,
): Promise<{ events: SportsTickerEvent[]; brandLogoUrl: string | null }> {
  const days: string[] = [];
  const today = new Date();
  for (let offset = -lookBackDays; offset <= lookAheadDays; offset += 1) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset));
    days.push(espnDayKey(day));
  }
  const results = await Promise.all(
    days.map(async (day) => {
      try {
        return await fetchJson(`${ESPN_BASE}/apis/site/v2/sports/${path}/scoreboard?dates=${day}`);
      } catch {
        return null;
      }
    }),
  );

  const byId = new Map<string, SportsTickerEvent>();
  let brandLogoUrl: string | null = null;
  for (const raw of results) {
    if (!raw || typeof raw !== 'object') continue;
    const league = Array.isArray((raw as any).leagues) ? (raw as any).leagues[0] : null;
    if (!brandLogoUrl && league?.logos?.[0]?.href) brandLogoUrl = String(league.logos[0].href);
    const events = Array.isArray((raw as any).events) ? ((raw as any).events as any[]) : [];
    events.forEach((event, index) => {
      const mapped = mapEspnEvent(event, index);
      if (mapped) byId.set(mapped.id, mapped);
    });
  }
  return { events: [...byId.values()], brandLogoUrl };
}

function mapEspnStandingEntry(entry: any, index: number, favorite: string): SportsTickerStanding {
  const team = entry?.team || {};
  const stats = Array.isArray(entry?.stats) ? entry.stats : [];
  const name = String(team.displayName || team.name || `Team ${index + 1}`);
  const overall = espnStat(stats, 'overall', 'record');
  const streak = espnStat(stats, 'streak');
  const points = espnStat(stats, 'points');
  const wins = espnStat(stats, 'wins');
  const losses = espnStat(stats, 'losses');
  const ties = espnStat(stats, 'ties');
  const otLosses = espnStat(stats, 'otLosses', 'overtimeLosses');
  const gamesBehind = espnStat(stats, 'gamesBehind');
  const detailParts = [
    streak ? `Streak ${streak}` : null,
    gamesBehind && gamesBehind !== '-' ? `${gamesBehind} GB` : null,
  ].filter(Boolean);
  let sideText: string | null = null;
  let pointsOut: string | null = null;
  if (points != null && (ties != null || otLosses != null)) {
    pointsOut = points;
    sideText = null;
  } else if (overall) {
    sideText = overall;
  } else if (wins != null && losses != null) {
    sideText = ties != null ? `${wins}-${ties}-${losses}` : `${wins}-${losses}`;
  } else if (points != null) {
    pointsOut = points;
  }
  return {
    id: String(team.id || `standing-${index}`),
    rank: Number(espnStat(stats, 'rank', 'playoffSeed')) || index + 1,
    name,
    detail: detailParts.join(' · ') || null,
    points: pointsOut,
    sideText,
    highlighted: matchesFavorite(name, favorite),
    iconUrl: team.logos?.[0]?.href || team.logo || null,
  };
}

async function loadEspnStandings(
  path: string,
  favorite: string,
): Promise<{ groups: SportsTickerStandingGroup[]; flat: SportsTickerStanding[]; brandLogoUrl: string | null }> {
  try {
    const raw = await fetchJson(`${ESPN_BASE}/apis/v2/sports/${path}/standings`);
    const children = Array.isArray((raw as any)?.children) ? ((raw as any).children as any[]) : [];
    const groupsSource = children.length
      ? children
      : [
          {
            id: 'league',
            name: (raw as any)?.name || 'Standings',
            standings: (raw as any)?.standings,
          },
        ];
    const groups: SportsTickerStandingGroup[] = [];
    for (const group of groupsSource) {
      const entries = Array.isArray(group?.standings?.entries) ? group.standings.entries : [];
      if (!entries.length) continue;
      const rows = entries
        .map((entry: any, index: number) => mapEspnStandingEntry(entry, index, favorite))
        .sort((a: SportsTickerStanding, b: SportsTickerStanding) => a.rank - b.rank || a.name.localeCompare(b.name));
      const label = String(group?.name || group?.abbreviation || 'Standings');
      groups.push({
        id: String(group?.id || group?.uid || label.toLowerCase().replace(/\s+/g, '-')),
        label: label.replace(/ Conference$/i, '').replace(/ League$/i, '') || label,
        title: label,
        rows,
      });
    }
    return {
      groups,
      flat: groups.flatMap((group) => group.rows),
      brandLogoUrl: null,
    };
  } catch {
    return { groups: [], flat: [], brandLogoUrl: null };
  }
}

async function loadEspnFeed(settings: SportsTickerSettings): Promise<BuiltFeed> {
  const profile = sportProfile(settings);
  const path = profile.espnPath;
  if (!path) throw new Error('Choose an ESPN league path in Admin Settings.');

  const lookBack = profile.lookBackDays ?? 2;
  const lookAhead = profile.lookAheadDays ?? 5;
  const [scoreboard, standings] = await Promise.all([
    loadEspnScoreboardDays(path, lookBack, lookAhead),
    loadEspnStandings(path, settings.favorite),
  ]);

  const now = Date.now();
  const sorted = [...scoreboard.events].sort((a, b) =>
    String(a.startsAt || '').localeCompare(String(b.startsAt || '')),
  );
  const upcoming = sorted
    .filter((event) => {
      if (event.live) return true;
      const start = event.startsAt ? new Date(event.startsAt).getTime() : NaN;
      return Number.isFinite(start) && start >= now - 15 * 60 * 1000 && !event.endsAt;
    })
    .slice(0, 8);
  const recent = sorted
    .filter((event) => event.endsAt || (event.startsAt && new Date(event.startsAt).getTime() < now && !event.live))
    .filter((event) => !upcoming.some((row) => row.id === event.id))
    .sort((a, b) => String(b.startsAt).localeCompare(String(a.startsAt)))
    .slice(0, 8);

  const liveEvent = upcoming.find((event) => event.live) || recent.find((event) => event.live);
  return {
    upcoming,
    recent,
    standings: standings.flat.slice(0, 30),
    standingsTitle: standings.groups.length > 1 ? 'Standings' : standings.groups[0]?.title || 'Standings',
    standingGroups: standings.groups,
    brandLogoUrl: scoreboard.brandLogoUrl,
    liveLabel: liveEvent ? liveEvent.shortTitle || liveEvent.title : null,
    raceWeek: false,
    offSeasonLabel: upcoming.length || recent.length ? null : 'Season break',
    note: `${profile.label} · live scores & standings`,
  };
}

/**
 * TheSportsDB motorsport events often dump the full classification into `strResult`
 * as slash-delimited lines. Never show that raw blob in the TV UI.
 */
function parseSportsDbClassification(raw: string | null | undefined): {
  podium: string | null;
  standings: SportsTickerStanding[];
} {
  const text = String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\r/g, '')
    .trim();
  if (!text) return { podium: null, standings: [] };

  const lines = text
    .split('\n')
    .map((line) => line.replace(/\t+/g, '/').replace(/\s*\/\s*/g, '/').replace(/\/+/g, '/').trim())
    .filter(Boolean);

  const raceRows: Array<{ rank: number; name: string; team?: string; gap?: string }> = [];
  const champRows: SportsTickerStanding[] = [];
  let inChampionship = false;

  for (const line of lines) {
    if (/championship standings|final championship/i.test(line)) {
      inChampionship = true;
      continue;
    }
    if (/^pos\b|^---+/.test(line.toLowerCase())) continue;
    const parts = line.split('/').map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    const rank = Number(String(parts[0]).replace(/\D/g, ''));
    if (!Number.isFinite(rank) || rank <= 0) continue;
    const name = parts[1];
    if (!name || /^(rider|driver|team|points)$/i.test(name)) continue;
    if (inChampionship) {
      const points = parts.find((part, index) => index >= 2 && /\d/.test(part)) || null;
      champRows.push({
        id: `motorsport-champ-${rank}`,
        rank,
        name,
        detail: parts[2] && !/^\d/.test(parts[2]) ? parts[2] : null,
        points: points ? String(points).replace(/[^\d.]/g, '') || null : null,
        sideText: points ? String(points).replace(/\s*\(.*?\)\s*/g, '').trim() : null,
      });
      continue;
    }
    raceRows.push({
      rank,
      name,
      team: parts[2] && !/^[+\d]/.test(parts[2]) ? parts[2] : undefined,
      gap:
        parts.find(
          (part) => part.startsWith('+') || (/^\d/.test(part) && part.includes(':')),
        ) || undefined,
    });
  }

  const top = raceRows.filter((row) => row.rank <= 3).sort((a, b) => a.rank - b.rank);
  const podium = top.length
    ? top.map((row) => `P${row.rank} ${row.name}`).join(' · ')
    : null;

  return {
    podium,
    standings: champRows
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 15)
      .map((row) => ({
        ...row,
        points: row.points,
        sideText: row.sideText || (row.points != null ? `${row.points} pts` : null),
      })),
  };
}

function sanitizeSportsDbResult(
  homeScore: unknown,
  awayScore: unknown,
  rawResult: unknown,
): { result: string | null; standings: SportsTickerStanding[] } {
  if (homeScore != null && awayScore != null) {
    return { result: `${awayScore}–${homeScore}`, standings: [] };
  }
  const raw = String(rawResult || '').trim();
  if (!raw) return { result: null, standings: [] };
  // Short score-like strings can pass through.
  if (raw.length <= 24 && !raw.includes('/')) {
    return { result: raw, standings: [] };
  }
  const parsed = parseSportsDbClassification(raw);
  return { result: parsed.podium, standings: parsed.standings };
}

async function loadSportsDbFeed(settings: SportsTickerSettings): Promise<BuiltFeed> {
  const profile = sportProfile(settings);
  const leagueId = profile.sportsDbLeague;
  if (!leagueId) throw new Error('Unsupported league');

  const [nextRaw, pastRaw, tableRaw] = await Promise.all([
    fetchJson(`${SPORTSDB_BASE}/eventsnextleague.php?id=${leagueId}`),
    fetchJson(`${SPORTSDB_BASE}/eventspastleague.php?id=${leagueId}`),
    fetchJson(`${SPORTSDB_BASE}/lookuptable.php?l=${leagueId}`).catch(() => null),
  ]);

  const nextEvents = Array.isArray((nextRaw as any)?.events) ? ((nextRaw as any).events as any[]) : [];
  const pastEvents = Array.isArray((pastRaw as any)?.events) ? ((pastRaw as any).events as any[]) : [];
  const table = Array.isArray((tableRaw as any)?.table) ? ((tableRaw as any).table as any[]) : [];

  const upcoming: SportsTickerEvent[] = nextEvents.slice(0, 8).map((event, index) => {
    const starts = parseMaybeDate(event.dateEvent, event.strTime);
    const title =
      event.strEvent ||
      `${event.strHomeTeam || 'Home'} vs ${event.strAwayTeam || 'Away'}`;
    const status = String(event.strStatus || event.strProgress || '').toLowerCase();
    const live = /live|in progress|1st|2nd|ht|q\d|period/i.test(status);
    return {
      id: String(event.idEvent || `next-${index}`),
      title: String(title),
      subtitle: event.strVenue || event.strLeague || null,
      startsAt: toIso(starts),
      status: event.strStatus || event.strProgress || 'Scheduled',
      live,
      iconUrl: event.strHomeTeamBadge || event.strAwayTeamBadge || null,
      home: event.strHomeTeam
        ? {
            name: String(event.strHomeTeam),
            logoUrl: event.strHomeTeamBadge || null,
          }
        : null,
      away: event.strAwayTeam
        ? {
            name: String(event.strAwayTeam),
            logoUrl: event.strAwayTeamBadge || null,
          }
        : null,
    };
  });

  let parsedChampStandings: SportsTickerStanding[] = [];
  const recent: SportsTickerEvent[] = pastEvents.slice(0, 8).map((event, index) => {
    const starts = parseMaybeDate(event.dateEvent, event.strTime);
    const title =
      event.strEvent ||
      `${event.strHomeTeam || 'Home'} vs ${event.strAwayTeam || 'Away'}`;
    const home = event.intHomeScore;
    const away = event.intAwayScore;
    const sanitized = sanitizeSportsDbResult(home, away, event.strResult);
    if (!parsedChampStandings.length && sanitized.standings.length) {
      parsedChampStandings = sanitized.standings.map((row) => ({
        ...row,
        highlighted: matchesFavorite(row.name, settings.favorite),
      }));
    }
    return {
      id: String(event.idEvent || `past-${index}`),
      title: String(title),
      subtitle: event.strVenue || event.strLeague || null,
      startsAt: toIso(starts),
      endsAt: toIso(starts),
      result: sanitized.result,
      status: 'Final',
      iconUrl: event.strHomeTeamBadge || event.strAwayTeamBadge || null,
      home: event.strHomeTeam
        ? {
            name: String(event.strHomeTeam),
            logoUrl: event.strHomeTeamBadge || null,
            score: home != null ? String(home) : null,
          }
        : null,
      away: event.strAwayTeam
        ? {
            name: String(event.strAwayTeam),
            logoUrl: event.strAwayTeamBadge || null,
            score: away != null ? String(away) : null,
          }
        : null,
    };
  });

  const standings: SportsTickerStanding[] = table.slice(0, 16).map((row, index) => {
    const name = String(row.strTeam || row.name || `Team ${index + 1}`);
    return {
      id: String(row.idTeam || `table-${index}`),
      rank: Number(row.intRank) || index + 1,
      name,
      detail: row.strForm ? `Form ${row.strForm}` : null,
      points: row.intPoints != null ? String(row.intPoints) : null,
      highlighted: matchesFavorite(name, settings.favorite),
      iconUrl: row.strBadge || row.strTeamBadge || null,
    };
  });
  standings.sort((a, b) => Number(b.highlighted) - Number(a.highlighted) || a.rank - b.rank);

  const effectiveStandings = standings.length ? standings : parsedChampStandings;
  const liveEvent = upcoming.find((event) => event.live);
  return {
    upcoming,
    recent,
    standings: effectiveStandings,
    standingsTitle: standings.length ? 'Standings' : 'Championship',
    standingGroups: effectiveStandings.length
      ? [
          {
            id: 'table',
            label: standings.length ? 'Table' : 'Riders',
            title: standings.length ? 'Standings' : 'Championship',
            rows: effectiveStandings,
          },
        ]
      : [],
    liveLabel: liveEvent ? liveEvent.title : null,
    raceWeek: false,
    offSeasonLabel: upcoming.length ? null : 'Season break',
    note: standings.length
      ? null
      : parsedChampStandings.length
        ? `${profile.label} · podium + championship from race reports`
        : `${profile.label} · limited standings on this feed`,
  };
}

function unfoldIcsLines(raw: string): string[] {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) {
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
  }
  return out;
}

function parseIcsDate(value: string): Date | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d{8}T\d{6}Z$/.test(raw)) {
    return new Date(
      `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(9, 11)}:${raw.slice(11, 13)}:${raw.slice(13, 15)}Z`,
    );
  }
  if (/^\d{8}T\d{6}$/.test(raw)) {
    return new Date(
      `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(9, 11)}:${raw.slice(11, 13)}:${raw.slice(13, 15)}`,
    );
  }
  if (/^\d{8}$/.test(raw)) {
    return new Date(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T12:00:00Z`);
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function loadIcalFeed(settings: SportsTickerSettings): Promise<BuiltFeed> {
  if (!settings.icalUrl) {
    return {
      upcoming: [],
      recent: [],
      standings: [],
      standingsTitle: 'Standings',
      note: 'Add a public .ics calendar URL in Admin Settings.',
      offSeasonLabel: 'No calendar configured',
    };
  }

  const text = await fetchText(settings.icalUrl);
  const lines = unfoldIcsLines(text);
  const events: SportsTickerEvent[] = [];
  let current: Record<string, string> | null = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current) {
        const starts = parseIcsDate(current.DTSTART || '');
        const ends = parseIcsDate(current.DTEND || current.DTSTART || '');
        events.push({
          id: current.UID || `ics-${events.length}`,
          title: current.SUMMARY || 'Event',
          subtitle: current.LOCATION || null,
          startsAt: toIso(starts),
          endsAt: toIso(ends),
          status: 'Scheduled',
        });
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const split = line.indexOf(':');
    if (split < 0) continue;
    const key = line.slice(0, split).split(';')[0].toUpperCase();
    current[key] = line.slice(split + 1);
  }

  const now = Date.now();
  const upcoming = events
    .filter((event) => {
      const start = event.startsAt ? new Date(event.startsAt).getTime() : NaN;
      return Number.isFinite(start) && start >= now - 2 * 60 * 60 * 1000;
    })
    .sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt)))
    .slice(0, 8);

  const recent = events
    .filter((event) => {
      const start = event.startsAt ? new Date(event.startsAt).getTime() : NaN;
      return Number.isFinite(start) && start < now - 2 * 60 * 60 * 1000;
    })
    .sort((a, b) => String(b.startsAt).localeCompare(String(a.startsAt)))
    .slice(0, 8);

  return {
    upcoming,
    recent,
    standings: [],
    standingsTitle: 'Standings',
    note: 'Custom calendars show schedule only.',
    offSeasonLabel: upcoming.length ? null : 'No upcoming events',
  };
}

async function loadFeed(settings: SportsTickerSettings): Promise<BuiltFeed> {
  const profile = sportProfile(settings);
  if (profile.source === 'f1') return loadF1Feed(settings);
  if (profile.source === 'ical') return loadIcalFeed(settings);
  if (profile.source === 'espn') return loadEspnFeed(settings);
  if (profile.source === 'sportsdb') return loadSportsDbFeed(settings);
  return {
    upcoming: [],
    recent: [],
    standings: [],
    standingsTitle: 'Standings',
    standingGroups: [],
    note: 'Choose a sport feed in Admin Settings.',
  };
}

function pinFavoriteUpcoming(
  events: SportsTickerEvent[],
  favorite: string,
): SportsTickerEvent[] {
  if (!favorite.trim()) return events;
  const matched: SportsTickerEvent[] = [];
  const rest: SportsTickerEvent[] = [];
  for (const event of events) {
    if (
      matchesFavorite(event.title, favorite) ||
      matchesFavorite(event.shortTitle, favorite) ||
      matchesFavorite(event.subtitle, favorite) ||
      matchesFavorite(event.result, favorite) ||
      matchesFavorite(event.home?.name, favorite) ||
      matchesFavorite(event.away?.name, favorite)
    ) {
      matched.push(event);
    } else {
      rest.push(event);
    }
  }
  return [...matched, ...rest];
}

export async function getSportsTickerPayload(force = false): Promise<SportsTickerPayload> {
  const settings = getSportsTickerSettings();
  if (!settings.enabled || settings.sport === 'none') {
    return emptyPayload(settings);
  }

  const now = Date.now();
  if (
    !force &&
    cache &&
    cache.payload.settings.sport === settings.sport &&
    cache.payload.settings.customLeague === settings.customLeague
  ) {
    const age = now - cache.at;
    if (age < cache.ttlMs) return cache.payload;
  }

  try {
    const feed = await loadFeed(settings);
    const profile = sportProfile(settings);
    const upcoming = decorateEvents(
      pinFavoriteUpcoming(feed.upcoming, settings.favorite).slice(0, 5),
      settings,
    );
    const recent = decorateEvents(feed.recent.slice(0, 5), settings).map((event) => {
      if (
        settings.spoilerProtection &&
        event.result == null &&
        event.endsAt &&
        Date.now() - new Date(event.endsAt).getTime() < SPOILER_WINDOW_MS
      ) {
        return {
          ...event,
          subtitle: 'Results hidden (Spoiler Protection)',
        };
      }
      return event;
    });

    const standingGroups = (feed.standingGroups || []).map((group) => ({
      ...group,
      rows: group.rows.map((row) => ({
        ...row,
        highlighted: matchesFavorite(row.name, settings.favorite),
      })),
    }));

    const built: BuiltFeed = {
      ...feed,
      upcoming,
      recent,
      standings: feed.standings,
      standingGroups,
    };

    const payload: SportsTickerPayload = {
      settings,
      available: listSportsTickerOptions(),
      visible: true,
      pill: buildPill(settings, built),
      details: {
        sport: settings.sport,
        sportLabel: sportLabel(settings),
        brandLogoUrl: sportBrandLogoUrl(settings.sport, built),
        favoriteLogoUrl: resolveFavoriteLogoUrl(
          settings.sport,
          settings.favorite,
          built.driverStandings || [],
          built.constructorStandings || [],
          built,
        ),
        favorite: settings.favorite || null,
        upcoming,
        recent,
        standings: built.standings,
        standingsTitle: built.standingsTitle,
        driverStandings: built.driverStandings || [],
        constructorStandings: built.constructorStandings || [],
        championshipSeason: built.championshipSeason ?? null,
        display: displayFor(profile),
        standingGroups,
        note: built.note || null,
      },
    };

    const live = Boolean(payload.pill?.live);
    cache = {
      at: now,
      ttlMs: live ? LIVE_CACHE_TTL_MS : CACHE_TTL_MS,
      live,
      payload,
    };
    return payload;
  } catch (error) {
    return emptyPayload(
      settings,
      error instanceof Error ? error.message : 'Sports feed unavailable',
    );
  }
}

export function formatSportsEventWhen(iso: string | null): string {
  return formatLocalWhen(iso);
}
