import { getSetting, setSetting } from '../db/database.js';

export const SPORTS_TICKER_SPORTS = [
  'f1',
  'motogp',
  'premier-league',
  'ucl',
  'nba',
  'nfl',
  'ical',
  'none',
] as const;

export type SportsTickerSport = (typeof SPORTS_TICKER_SPORTS)[number];

export type SportsTickerSettings = {
  enabled: boolean;
  sport: SportsTickerSport;
  favorite: string;
  spoilerProtection: boolean;
  icalUrl: string;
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
};

export type SportsTickerStanding = {
  id: string;
  rank: number;
  name: string;
  detail?: string | null;
  points?: string | null;
  highlighted?: boolean;
  iconUrl?: string | null;
};

export type SportsTickerPayload = {
  settings: SportsTickerSettings;
  available: Array<{ id: SportsTickerSport; label: string }>;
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

const SPORT_LABELS: Record<SportsTickerSport, string> = {
  f1: 'Formula 1',
  motogp: 'MotoGP',
  'premier-league': 'Premier League',
  ucl: 'UEFA Champions League',
  nba: 'NBA',
  nfl: 'NFL',
  ical: 'Custom Calendar',
  none: 'None',
};

const SPORTSDB_LEAGUES: Partial<Record<SportsTickerSport, string>> = {
  motogp: '4407',
  'premier-league': '4328',
  ucl: '4480',
  nba: '4387',
  nfl: '4391',
};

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
  // Ferrari uses a crisp SVG shield; other constructors stay on transparent PNGs.
  if (slug === 'ferrari') return `/f1-teams/ferrari.svg?v=20261216a`;
  return `/f1-teams/${slug}.png?v=20261216c`;
}

function sportBrandLogoUrl(sport: SportsTickerSport): string | null {
  if (sport === 'f1') return '/f1-logo.svg?v=20261216a';
  return null;
}

function resolveFavoriteLogoUrl(
  sport: SportsTickerSport,
  favorite: string,
  driverStandings: SportsTickerStanding[] = [],
  constructorStandings: SportsTickerStanding[] = [],
): string | null {
  if (sport !== 'f1' || !favorite.trim()) return null;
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
  spoilerProtection: false,
  icalUrl: '',
};

let cache: CacheEntry | null = null;

export function listSportsTickerOptions(): Array<{ id: SportsTickerSport; label: string }> {
  return (SPORTS_TICKER_SPORTS as readonly SportsTickerSport[])
    .filter((id) => id !== 'none')
    .map((id) => ({ id, label: SPORT_LABELS[id] }));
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
    return {
      enabled: parsed.enabled !== false,
      sport: normalizeSport(parsed.sport),
      favorite: String(parsed.favorite || '').trim(),
      spoilerProtection: Boolean(parsed.spoilerProtection),
      icalUrl: String(parsed.icalUrl || '').trim(),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function setSportsTickerSettings(
  patch: Partial<SportsTickerSettings>,
): SportsTickerSettings {
  const current = getSportsTickerSettings();
  const next: SportsTickerSettings = {
    enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
    sport: patch.sport === undefined ? current.sport : normalizeSport(patch.sport),
    favorite:
      patch.favorite === undefined ? current.favorite : String(patch.favorite || '').trim(),
    spoilerProtection:
      patch.spoilerProtection === undefined
        ? current.spoilerProtection
        : Boolean(patch.spoilerProtection),
    icalUrl: patch.icalUrl === undefined ? current.icalUrl : String(patch.icalUrl || '').trim(),
  };
  if (next.sport === 'none') next.enabled = false;
  setSetting(SETTING_KEY, JSON.stringify(next));
  cache = null;
  return next;
}

function sportLabel(sport: SportsTickerSport): string {
  return SPORT_LABELS[sport] || 'Sports';
}

function shortSportLabel(sport: SportsTickerSport): string {
  if (sport === 'f1') return 'F1';
  if (sport === 'premier-league') return 'EPL';
  if (sport === 'ucl') return 'UCL';
  if (sport === 'ical') return 'Cal';
  return sportLabel(sport);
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
          label: `${shortSportLabel(settings.sport)} • Unavailable`,
          state: 'idle',
          live: false,
          raceWeek: false,
          sportLabel: sportLabel(settings.sport),
        }
      : null,
    details: visible
      ? {
          sport: settings.sport,
          sportLabel: sportLabel(settings.sport),
          brandLogoUrl: sportBrandLogoUrl(settings.sport),
          favorite: settings.favorite || null,
          upcoming: [],
          recent: [],
          standings: [],
          standingsTitle: 'Standings',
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
  const short = shortSportLabel(settings.sport);
  const now = Date.now();
  const next = feed.upcoming[0] || null;
  const liveEvent = feed.upcoming.find((event) => event.live) || feed.recent.find((event) => event.live);

  if (liveEvent || feed.liveLabel) {
    const detail = liveEvent
      ? `${liveEvent.title}${liveEvent.subtitle ? ` • ${liveEvent.subtitle}` : ''}`
      : String(feed.liveLabel);
    return {
      label: `● LIVE • ${short} • ${detail}`,
      state: 'live',
      live: true,
      raceWeek: true,
      sportLabel: sportLabel(settings.sport),
    };
  }

  if (feed.offSeasonLabel) {
    return {
      label: `${short} • Off-Season • ${feed.offSeasonLabel}`,
      state: 'off-season',
      live: false,
      raceWeek: false,
      sportLabel: sportLabel(settings.sport),
    };
  }

  if (feed.raceWeek && next) {
    return {
      label: `● RACE WEEK • ${next.title}`,
      state: 'race-week',
      live: false,
      raceWeek: true,
      sportLabel: sportLabel(settings.sport),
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
        sportLabel: sportLabel(settings.sport),
      };
    }
    return {
      label: `${short} • Next: ${next.title} • ${formatCompactWhen(next.startsAt)}`,
      state: 'upcoming',
      live: false,
      raceWeek: false,
      sportLabel: sportLabel(settings.sport),
    };
  }

  return {
    label: `${short} • No upcoming events`,
    state: 'idle',
    live: false,
    raceWeek: false,
    sportLabel: sportLabel(settings.sport),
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

async function loadSportsDbFeed(settings: SportsTickerSettings): Promise<BuiltFeed> {
  const leagueId = SPORTSDB_LEAGUES[settings.sport];
  if (!leagueId) throw new Error('Unsupported league');

  const [nextRaw, pastRaw, tableRaw] = await Promise.all([
    fetchJson(`https://www.thesportsdb.com/api/v1/json/3/eventsnextleague.php?id=${leagueId}`),
    fetchJson(`https://www.thesportsdb.com/api/v1/json/3/eventspastleague.php?id=${leagueId}`),
    fetchJson(`https://www.thesportsdb.com/api/v1/json/3/lookuptable.php?l=${leagueId}`).catch(
      () => null,
    ),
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
      subtitle: event.strLeague || null,
      startsAt: toIso(starts),
      status: event.strStatus || event.strProgress || 'Scheduled',
      live,
    };
  });

  const recent: SportsTickerEvent[] = pastEvents.slice(0, 8).map((event, index) => {
    const starts = parseMaybeDate(event.dateEvent, event.strTime);
    const title =
      event.strEvent ||
      `${event.strHomeTeam || 'Home'} vs ${event.strAwayTeam || 'Away'}`;
    const home = event.intHomeScore;
    const away = event.intAwayScore;
    const result =
      home != null && away != null ? `${home}–${away}` : event.strResult || null;
    return {
      id: String(event.idEvent || `past-${index}`),
      title: String(title),
      subtitle: event.strLeague || null,
      startsAt: toIso(starts),
      endsAt: toIso(starts),
      result: result ? String(result) : null,
      status: 'Final',
    };
  });

  const standings: SportsTickerStanding[] = table.slice(0, 12).map((row, index) => {
    const name = String(row.strTeam || row.name || `Team ${index + 1}`);
    return {
      id: String(row.idTeam || `table-${index}`),
      rank: Number(row.intRank) || index + 1,
      name,
      detail: row.strForm ? `Form ${row.strForm}` : null,
      points: row.intPoints != null ? String(row.intPoints) : null,
      highlighted: matchesFavorite(name, settings.favorite),
    };
  });
  standings.sort((a, b) => Number(b.highlighted) - Number(a.highlighted) || a.rank - b.rank);

  const liveEvent = upcoming.find((event) => event.live);
  return {
    upcoming,
    recent,
    standings,
    standingsTitle: 'League table',
    liveLabel: liveEvent ? liveEvent.title : null,
    raceWeek: false,
    offSeasonLabel: upcoming.length ? null : 'Season break',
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
  if (settings.sport === 'f1') return loadF1Feed(settings);
  if (settings.sport === 'ical') return loadIcalFeed(settings);
  if (SPORTSDB_LEAGUES[settings.sport]) return loadSportsDbFeed(settings);
  return {
    upcoming: [],
    recent: [],
    standings: [],
    standingsTitle: 'Standings',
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
      matchesFavorite(event.subtitle, favorite) ||
      matchesFavorite(event.result, favorite)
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
  if (!force && cache && cache.payload.settings.sport === settings.sport) {
    const age = now - cache.at;
    if (age < cache.ttlMs) return cache.payload;
  }

  try {
    const feed = await loadFeed(settings);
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

    const built: BuiltFeed = {
      ...feed,
      upcoming,
      recent,
      standings: feed.standings,
    };

    const payload: SportsTickerPayload = {
      settings,
      available: listSportsTickerOptions(),
      visible: true,
      pill: buildPill(settings, built),
      details: {
        sport: settings.sport,
        sportLabel: sportLabel(settings.sport),
        brandLogoUrl: sportBrandLogoUrl(settings.sport),
        favoriteLogoUrl: resolveFavoriteLogoUrl(
          settings.sport,
          settings.favorite,
          built.driverStandings || [],
          built.constructorStandings || [],
        ),
        favorite: settings.favorite || null,
        upcoming,
        recent,
        standings: built.standings,
        standingsTitle: built.standingsTitle,
        driverStandings: built.driverStandings || [],
        constructorStandings: built.constructorStandings || [],
        championshipSeason: built.championshipSeason ?? null,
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
