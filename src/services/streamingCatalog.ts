import { resolveWatchRegionCode, resolveWatchRegionCodeSync } from './holidays.js';

export type StreamingProviderKey = 'netflix' | 'prime' | 'apple' | 'disney' | 'max';

export type StreamingTitleCard = {
  id: string;
  mediaType: 'movie';
  tmdbId: number;
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  providerKey: StreamingProviderKey;
  providerName: string;
  providerLogoUrl: string | null;
  isStreaming: true;
  rank: number;
};

export type StreamingProviderRail = {
  id: string;
  providerKey: StreamingProviderKey;
  providerName: string;
  providerLogoUrl: string | null;
  region: string;
  title: string;
  items: StreamingTitleCard[];
};

type TmdbProvider = {
  provider_id?: number;
  provider_name?: string;
  display_priority?: number;
  logo_path?: string | null;
};

type TmdbDiscoverMovie = {
  id: number;
  title?: string;
  overview?: string;
  release_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  popularity?: number;
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const TOP_N = 10;

/** Preferred living-room services — matched by TMDB provider name for the region. */
const PREFERRED_PROVIDERS: Array<{
  key: StreamingProviderKey;
  label: string;
  match: RegExp;
}> = [
  { key: 'netflix', label: 'Netflix', match: /^netflix$/i },
  { key: 'prime', label: 'Prime Video', match: /amazon\s*prime|prime\s*video/i },
  { key: 'disney', label: 'Disney+', match: /^disney\+/i },
  { key: 'apple', label: 'Apple TV+', match: /^apple\s*tv\+?$/i },
  { key: 'max', label: 'Max', match: /^(max|hbo\s*max)$/i },
];

let memCache: {
  region: string;
  fetchedAt: number;
  rails: StreamingProviderRail[];
} | null = null;
let inflight: Promise<StreamingProviderRail[]> | null = null;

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
  return path ? `https://image.tmdb.org/t/p/w342${path}` : null;
}

function backdropUrl(path: string | null | undefined): string | null {
  return path ? `https://image.tmdb.org/t/p/w780${path}` : null;
}

function logoUrl(path: string | null | undefined): string | null {
  return path ? `https://image.tmdb.org/t/p/w92${path}` : null;
}

function yearFromDate(date: string | null | undefined): number | null {
  const m = String(date || '').match(/^(\d{4})/);
  return m ? Number(m[1]) : null;
}

function pickProvidersForRegion(providers: TmdbProvider[]): Array<{
  key: StreamingProviderKey;
  label: string;
  providerId: number;
  logoUrl: string | null;
  providerName: string;
}> {
  const ranked = [...providers].sort(
    (a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999),
  );
  const picked: Array<{
    key: StreamingProviderKey;
    label: string;
    providerId: number;
    logoUrl: string | null;
    providerName: string;
  }> = [];
  const usedKeys = new Set<StreamingProviderKey>();

  for (const pref of PREFERRED_PROVIDERS) {
    if (usedKeys.has(pref.key)) continue;
    const hit = ranked.find((p) => pref.match.test(String(p.provider_name || '').trim()));
    const id = Number(hit?.provider_id);
    if (!hit || !Number.isFinite(id) || id <= 0) continue;
    usedKeys.add(pref.key);
    picked.push({
      key: pref.key,
      label: pref.label,
      providerId: id,
      logoUrl: logoUrl(hit.logo_path),
      providerName: String(hit.provider_name || pref.label),
    });
  }
  return picked.slice(0, 4);
}

async function discoverTopForProvider(
  region: string,
  provider: {
    key: StreamingProviderKey;
    label: string;
    providerId: number;
    logoUrl: string | null;
    providerName: string;
  },
): Promise<StreamingProviderRail | null> {
  const data = await tmdbFetch<{ results?: TmdbDiscoverMovie[] }>('/discover/movie', {
    watch_region: region,
    with_watch_providers: provider.providerId,
    with_watch_monetization_types: 'flatrate',
    sort_by: 'popularity.desc',
    include_adult: 'false',
    language: 'en-US',
    page: 1,
  });
  const results = Array.isArray(data?.results) ? data!.results : [];
  const items: StreamingTitleCard[] = [];
  for (const row of results) {
    if (items.length >= TOP_N) break;
    const title = String(row.title || '').trim();
    if (!title || !row.id) continue;
    items.push({
      id: `stream-${provider.key}-${row.id}`,
      mediaType: 'movie',
      tmdbId: row.id,
      title,
      year: yearFromDate(row.release_date),
      overview: row.overview?.trim() || null,
      posterUrl: posterUrl(row.poster_path),
      backdropUrl: backdropUrl(row.backdrop_path),
      providerKey: provider.key,
      providerName: provider.label,
      providerLogoUrl: provider.logoUrl,
      isStreaming: true,
      rank: items.length + 1,
    });
  }
  if (!items.length) return null;
  return {
    id: `streaming-${provider.key}`,
    providerKey: provider.key,
    providerName: provider.label,
    providerLogoUrl: provider.logoUrl,
    region,
    title: `${provider.label} Top 10 · ${region}`,
    items,
  };
}

async function loadStreamingRails(): Promise<StreamingProviderRail[]> {
  // Prefer sync home-country first so Fire TV never waits on reverse-geocode.
  let region = resolveWatchRegionCodeSync();
  try {
    region = await Promise.race([
      resolveWatchRegionCode(),
      new Promise<string>((resolve) => setTimeout(() => resolve(region), 1500)),
    ]);
  } catch {
    /* keep sync fallback */
  }
  if (memCache && memCache.region === region && Date.now() - memCache.fetchedAt < CACHE_TTL_MS) {
    return memCache.rails;
  }

  const providerList = await tmdbFetch<{ results?: TmdbProvider[] }>('/watch/providers/movie', {
    watch_region: region,
    language: 'en-US',
  });
  const providers = pickProvidersForRegion(providerList?.results || []);
  if (!providers.length) {
    memCache = { region, fetchedAt: Date.now(), rails: [] };
    return [];
  }

  const rails = (
    await Promise.all(providers.map((provider) => discoverTopForProvider(region, provider)))
  ).filter((rail): rail is StreamingProviderRail => Boolean(rail));

  memCache = { region, fetchedAt: Date.now(), rails };
  return rails;
}

/** Top titles per major streaming service for the user's weather/home country. */
export async function getStreamingProviderRails(): Promise<{
  region: string;
  rails: StreamingProviderRail[];
}> {
  if (inflight) {
    const rails = await inflight;
    return { region: memCache?.region || 'US', rails };
  }
  inflight = loadStreamingRails().finally(() => {
    inflight = null;
  });
  const rails = await inflight;
  return { region: memCache?.region || 'US', rails };
}
