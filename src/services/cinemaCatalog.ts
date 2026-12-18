import { getTitleLogoUrl, getTopCast } from './tmdb.js';

export type CinemaRailKey = 'now' | 'soon';

export type CinemaTitleCard = {
  id: string;
  mediaType: 'movie';
  tmdbId: number;
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  releaseDate: string | null;
  railKey: CinemaRailKey;
  railName: string;
  isCinema: true;
  rank: number;
};

export type CinemaRail = {
  id: string;
  railKey: CinemaRailKey;
  railName: string;
  region: string;
  title: string;
  items: CinemaTitleCard[];
};

export type CinemaWatchProviders = {
  region: string;
  stream: string[];
  rent: string[];
  buy: string[];
};

type TmdbListMovie = {
  id: number;
  title?: string;
  overview?: string;
  release_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  popularity?: number;
};

type TmdbWatchProvider = {
  provider_name?: string;
  display_priority?: number;
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const RAIL_LIMIT = 30;
const PROVIDER_NAME_LIMIT = 4;
const CINEMA_REGIONS = ['US', 'GB'] as const;
const CINEMA_REGION_KEY = 'US+GB';

let memCache: {
  region: string;
  fetchedAt: number;
  rails: CinemaRail[];
} | null = null;
let inflight: Promise<CinemaRail[]> | null = null;
const providerCache = new Map<string, { fetchedAt: number; value: CinemaWatchProviders }>();

function getTmdbKey(): string | null {
  const key = (process.env.TMDB_API_KEY ?? '').trim();
  return key || null;
}

async function tmdbFetch<T>(
  endpoint: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T | null> {
  const apiKey = getTmdbKey();
  if (!apiKey) return null;
  const url = new URL(`https://api.themoviedb.org/3${endpoint}`);
  url.searchParams.set('api_key', apiKey);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function posterUrl(path: string | null | undefined): string | null {
  return path ? `https://image.tmdb.org/t/p/w500${path}` : null;
}

function backdropUrl(path: string | null | undefined): string | null {
  return path ? `https://image.tmdb.org/t/p/w780${path}` : null;
}

function yearFromDate(date: string | null | undefined): number | null {
  const m = String(date || '').match(/^(\d{4})/);
  return m ? Number(m[1]) : null;
}

function localIsoDate(offsetDays = 0): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function fetchMovieList(
  endpoint: '/movie/now_playing' | '/movie/upcoming',
  region: string,
  page: number,
): Promise<TmdbListMovie[]> {
  const data = await tmdbFetch<{ results?: TmdbListMovie[] }>(endpoint, {
    region,
    language: 'en-US',
    page,
  });
  return Array.isArray(data?.results) ? data.results : [];
}

async function discoverTheatrical(
  region: string,
  fromDate: string,
  toDate: string,
): Promise<TmdbListMovie[]> {
  const data = await tmdbFetch<{ results?: TmdbListMovie[] }>('/discover/movie', {
    region,
    with_release_type: '2|3',
    'primary_release_date.gte': fromDate,
    'primary_release_date.lte': toDate,
    sort_by: 'popularity.desc',
    include_adult: 'false',
    language: 'en-US',
    page: 1,
  });
  return Array.isArray(data?.results) ? data.results : [];
}

function movieDedupeKey(row: TmdbListMovie): string {
  const title = String(row.title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const year = yearFromDate(row.release_date);
  return `${title}|${year || ''}`;
}

function collectMovies(
  lists: TmdbListMovie[][],
  blockedIds: Set<number>,
  blockedTitles: Set<string> = new Set(),
): TmdbListMovie[] {
  const seenIds = new Set<number>();
  const seenTitles = new Set<string>(blockedTitles);
  const out: TmdbListMovie[] = [];
  for (const list of lists) {
    for (const row of list) {
      if (!row?.id || seenIds.has(row.id) || blockedIds.has(row.id)) continue;
      if (!String(row.title || '').trim()) continue;
      if (!row.poster_path && !row.backdrop_path) continue;
      const titleKey = movieDedupeKey(row);
      if (titleKey !== '|' && seenTitles.has(titleKey)) continue;
      seenIds.add(row.id);
      if (titleKey !== '|') seenTitles.add(titleKey);
      out.push(row);
    }
  }
  return out.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
}

async function fetchRegionPages(
  endpoint: '/movie/now_playing' | '/movie/upcoming',
): Promise<TmdbListMovie[][]> {
  const pages = await Promise.all(
    CINEMA_REGIONS.flatMap((region) => [
      fetchMovieList(endpoint, region, 1),
      fetchMovieList(endpoint, region, 2),
    ]),
  );
  return pages;
}

function mapRail(
  region: string,
  railKey: CinemaRailKey,
  movies: TmdbListMovie[],
): CinemaRail | null {
  const railName = railKey === 'now' ? 'Now in Cinemas' : 'Coming Soon';
  const items: CinemaTitleCard[] = [];
  for (const row of movies) {
    if (items.length >= RAIL_LIMIT) break;
    const title = String(row.title || '').trim();
    if (!title || !row.id) continue;
    items.push({
      id: `cinema-${railKey}-${row.id}`,
      mediaType: 'movie',
      tmdbId: row.id,
      title,
      year: yearFromDate(row.release_date),
      overview: row.overview?.trim() || null,
      posterUrl: posterUrl(row.poster_path),
      backdropUrl: backdropUrl(row.backdrop_path),
      releaseDate: row.release_date || null,
      railKey,
      railName,
      isCinema: true,
      rank: items.length + 1,
    });
  }
  if (!items.length) return null;
  return {
    id: `cinema-${railKey}`,
    railKey,
    railName,
    region,
    title: `${railName} · ${region}`,
    items,
  };
}

async function loadCinemaRails(): Promise<CinemaRail[]> {
  const region = CINEMA_REGION_KEY;
  if (memCache && memCache.region === region && Date.now() - memCache.fetchedAt < CACHE_TTL_MS) {
    return memCache.rails;
  }

  const [nowPages, soonPages] = await Promise.all([
    fetchRegionPages('/movie/now_playing'),
    fetchRegionPages('/movie/upcoming'),
  ]);

  let nowMovies = collectMovies(nowPages, new Set());
  if (nowMovies.length < 8) {
    const fallback = (
      await Promise.all(
        CINEMA_REGIONS.map((code) => discoverTheatrical(code, localIsoDate(-45), localIsoDate(0))),
      )
    ).flat();
    nowMovies = collectMovies([nowMovies, fallback], new Set());
  }

  const nowIds = new Set(nowMovies.map((row) => row.id));
  const nowTitles = new Set(nowMovies.map((row) => movieDedupeKey(row)));
  let soonMovies = collectMovies(soonPages, nowIds, nowTitles);
  if (soonMovies.length < 8) {
    const fallback = (
      await Promise.all(
        CINEMA_REGIONS.map((code) => discoverTheatrical(code, localIsoDate(1), localIsoDate(60))),
      )
    ).flat();
    soonMovies = collectMovies([soonMovies, fallback], nowIds, nowTitles);
  }

  const rails = [mapRail(region, 'now', nowMovies), mapRail(region, 'soon', soonMovies)].filter(
    (rail): rail is CinemaRail => Boolean(rail),
  );

  memCache = { region, fetchedAt: Date.now(), rails };
  return rails;
}

/** Theatrical now-playing and upcoming movies for the USA and UK, deduped. */
export async function getCinemaRails(): Promise<{ region: string; rails: CinemaRail[] }> {
  if (inflight) {
    const rails = await inflight;
    return { region: memCache?.region || CINEMA_REGION_KEY, rails };
  }
  inflight = loadCinemaRails().finally(() => {
    inflight = null;
  });
  const rails = await inflight;
  return { region: memCache?.region || CINEMA_REGION_KEY, rails };
}

function providerNames(lists: Array<TmdbWatchProvider[] | undefined>): string[] {
  return lists
    .flatMap((list) => [...(list || [])])
    .sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999))
    .map((row) => String(row.provider_name || '').trim())
    .filter(Boolean)
    .filter((name, index, all) => all.indexOf(name) === index)
    .slice(0, PROVIDER_NAME_LIMIT);
}

/** Title logo + top cast for a TMDB cinema movie (not a library id). */
export async function getCinemaBranding(tmdbId: number): Promise<{
  logoUrl: string | null;
  cast: Array<{ name: string; character: string }>;
}> {
  const [logoUrl, cast] = await Promise.all([
    getTitleLogoUrl('movie', tmdbId).catch(() => null),
    getTopCast('movie', tmdbId, 3).catch(() => []),
  ]);
  return {
    logoUrl,
    cast: cast.map((member) => ({
      name: member.name,
      character: member.character || '',
    })),
  };
}

/** Stream / rent / buy availability for one cinema title in the USA and UK. */
export async function getCinemaWatchProviders(tmdbId: number): Promise<CinemaWatchProviders> {
  const region = CINEMA_REGION_KEY;
  const cacheKey = `${region}:${tmdbId}`;
  const cached = providerCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached.value;

  const data = await tmdbFetch<{
    results?: Record<
      string,
      { flatrate?: TmdbWatchProvider[]; rent?: TmdbWatchProvider[]; buy?: TmdbWatchProvider[] }
    >;
  }>(`/movie/${tmdbId}/watch/providers`);

  const buckets = CINEMA_REGIONS.map((code) => data?.results?.[code] || {});
  const value: CinemaWatchProviders = {
    region,
    stream: providerNames(buckets.map((bucket) => bucket.flatrate)),
    rent: providerNames(buckets.map((bucket) => bucket.rent)),
    buy: providerNames(buckets.map((bucket) => bucket.buy)),
  };
  providerCache.set(cacheKey, { fetchedAt: Date.now(), value });
  return value;
}
